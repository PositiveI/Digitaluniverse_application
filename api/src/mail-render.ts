// Mail templates (AD-20): content/mail/<template>.<lang>.json with subject, text and html; placeholders
// in curly braces. Every value is HTML-escaped in the html part, except the pre-rendered blocks whose
// key ends in «Html» (built here from escaped values). A placeholder without value is an error.
import { formatLongDate, paymentDeadline, shippingDeadline } from '../../shared/src/dates.ts';
import { cancelReasonOf, type CancelReason } from '../../shared/src/order-status.ts';
import { formatAmount, formatChf, type Lang } from '../../shared/src/products.ts';
import type { OrderRecord, StatusMailName } from './orders.ts';

export interface MailTemplate {
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

/** Keyed by «<template>.<lang>», e.g. «ordered.de», «operator-new-order.de». */
export type MailTemplates = Readonly<Record<string, MailTemplate>>;

export const REQUIRED_TEMPLATES = [
  'ordered.de',
  'ordered.en',
  'paid.de',
  'paid.en',
  'production.de',
  'production.en',
  'shipped.de',
  'shipped.en',
  'cancelled.de',
  'cancelled.en',
  'operator-new-order.de',
] as const;

/** Templates of the status changes (Story 2.3, setStatus and «Mail nochmals senden»). */
export const STATUS_TEMPLATES = ['paid', 'production', 'shipped', 'cancelled'] as const;
export type StatusTemplate = (typeof STATUS_TEMPLATES)[number];

export interface RenderedMail {
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const PLACEHOLDER = /\{([A-Za-z][A-Za-z0-9]*)\}/g;

function fill(template: string, values: Readonly<Record<string, string>>, html: boolean): string {
  return template.replace(PLACEHOLDER, (_, key: string) => {
    if (!Object.hasOwn(values, key)) throw new Error(`mail template: no value for {${key}}`);
    const value = values[key];
    return html && !key.endsWith('Html') ? escapeHtml(value) : value;
  });
}

/** Fills one template; keys ending in «Html» go unescaped into the html part and must not appear in subject or text. */
export function renderTemplate(template: MailTemplate, values: Readonly<Record<string, string>>): RenderedMail {
  const plain = Object.fromEntries(Object.entries(values).filter(([key]) => !key.endsWith('Html')));
  return {
    subject: fill(template.subject, plain, false).replace(/[\r\n]+/g, ' '),
    text: fill(template.text, plain, false),
    html: fill(template.html, values, true),
  };
}

function templateOf(templates: MailTemplates, name: string): MailTemplate {
  const template = Object.hasOwn(templates, name) ? templates[name] : undefined;
  if (!template) throw new Error(`mail template ${name} is missing`);
  return template;
}

const words = {
  de: {
    subtotal: 'Zwischensumme',
    shipping: 'Versand in der Schweiz',
    included: 'inbegriffen',
    total: 'Total',
    parts: (n: number) => (n === 1 ? '1 Teil' : `${n} Teile`),
  },
  en: {
    subtotal: 'Subtotal',
    shipping: 'Shipping within Switzerland',
    included: 'included',
    total: 'Total',
    parts: (n: number) => (n === 1 ? '1 part' : `${n} parts`),
  },
} as const;

/**
 * Positions as text lines and as table rows (mails.html), names in the language of the order; the one place
 * of every buyer mail with positions (Story 2.6, E04-REQ-100): positions, subtotal, shipping with its amount,
 * total incl. shipping. An order stored before 2.6 has no shipping: no subtotal, shipping «inbegriffen» and
 * its stored total (E04-REQ-97, -98).
 */
function itemBlocks(order: OrderRecord, lang: Lang) {
  const w = words[lang];
  const subtotal = order.items.reduce((sum, line) => sum + line.lineTotal, 0);
  const rows = [
    ...order.items.map((line) => ({ label: `${line.quantity} × ${line.name[lang]}`, amount: formatChf(line.lineTotal) })),
    ...(order.shipping !== undefined
      ? [
          { label: w.subtotal, amount: formatChf(subtotal) },
          { label: w.shipping, amount: formatChf(order.shipping) },
        ]
      : [{ label: w.shipping, amount: w.included }]),
  ];
  const text = [...rows.map((r) => `${r.label}: ${r.amount}`), `${w.total}: ${formatChf(order.total)}`].join('\n');
  const cell = 'padding:6px 0;border-bottom:1px solid #E0DDEE;';
  const right = 'text-align:right;font-family:Consolas,Menlo,monospace;white-space:nowrap;';
  const html = [
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:14px;margin:8px 0 16px;">',
    ...rows.map((r) => `<tr><td style="${cell}">${escapeHtml(r.label)}</td><td style="${cell}${right}">${escapeHtml(r.amount)}</td></tr>`),
    `<tr><td style="padding:6px 0;font-weight:700;">${escapeHtml(w.total)}</td><td style="padding:6px 0;font-weight:700;${right}">${escapeHtml(formatChf(order.total))}</td></tr>`,
    '</table>',
  ].join('');
  return { text, html };
}

function addressLine(order: OrderRecord): string {
  const a = order.address;
  return [order.customer.name, a.street, a.extra, `${a.zip} ${a.city}`].filter((part) => part && part.trim() !== '').join(', ');
}

function pages(siteUrl: string, lang: Lang) {
  return lang === 'de'
    ? { termsUrl: `${siteUrl}/de/agb/`, privacyUrl: `${siteUrl}/de/datenschutz/`, imprintUrl: `${siteUrl}/de/impressum/`, shopUrl: `${siteUrl}/de/shop/` }
    : { termsUrl: `${siteUrl}/en/terms/`, privacyUrl: `${siteUrl}/en/privacy/`, imprintUrl: `${siteUrl}/en/imprint/`, shopUrl: `${siteUrl}/en/shop/` };
}

/** Mail «ordered» to the buyer in the language of the order (E04-REQ-22, -23, -55). */
export function orderedMail(order: OrderRecord, templates: MailTemplates, siteUrl: string): RenderedMail {
  const lang = order.lang;
  const items = itemBlocks(order, lang);
  const address = addressLine(order);
  return renderTemplate(templateOf(templates, `ordered.${lang}`), {
    orderNumber: order.orderNumber,
    name: order.customer.name,
    total: formatChf(order.total),
    amount: formatAmount(order.total),
    paymentDeadline: formatLongDate(paymentDeadline(order.timestamps.ordered), lang),
    itemsText: items.text,
    itemsHtml: items.html,
    address,
    ...pages(siteUrl, lang),
  });
}

/** Mail to the operator: number, total, count, language and admin link; no customer data (E04-REQ-21). */
export function operatorMail(order: OrderRecord, templates: MailTemplates, siteUrl: string): RenderedMail {
  const count = order.items.reduce((sum, line) => sum + line.quantity, 0);
  return renderTemplate(templateOf(templates, 'operator-new-order.de'), {
    orderNumber: order.orderNumber,
    total: formatChf(order.total),
    parts: words.de.parts(count),
    lang: order.lang.toUpperCase(),
    adminUrl: `${siteUrl}/admin/orders/${order.orderNumber}`,
  });
}

const STATUS_VARIABLES = [
  'orderNumber',
  'name',
  'total',
  'orderDate',
  'shipBy',
  'itemsText',
  'itemsHtml',
  'address',
  'trackingText',
  'trackingHtml',
  'termsUrl',
  'privacyUrl',
  'imprintUrl',
  'shopUrl',
];

/** Placeholders of the mail «storniert»: the status ones plus reason block, preheader and the note of the operator. */
const CANCELLED_VARIABLES = [...STATUS_VARIABLES, 'cancelPreheader', 'cancelReasonText', 'cancelReasonHtml', 'cancelNoteText', 'cancelNoteHtml', 'cancelShopText', 'cancelShopHtml'];

/** Tracking page of Swiss Post for a parcel number. */
export function trackingUrl(trackingNumber: string): string {
  return `https://service.post.ch/ekp-web/ui/entry/search/${encodeURIComponent(trackingNumber)}`;
}

const trackingWords = {
  de: { number: 'Sendungsnummer', track: 'Sendung verfolgen', noNumber: 'Es kommt in der Regel in 1 bis 3 Werktagen an.' },
  en: { number: 'Tracking number', track: 'Track parcel', noNumber: 'It usually arrives within 1 to 3 working days.' },
} as const;

/** Tracking block of the mail «shipped» (E04-REQ-47): number and button, or the delivery time without number. */
function trackingBlocks(order: OrderRecord, lang: Lang) {
  const w = trackingWords[lang];
  const number = order.trackingNumber?.trim();
  if (!number) return { text: w.noNumber, html: `<p style="margin:0 0 14px;">${escapeHtml(w.noNumber)}</p>` };
  const url = trackingUrl(number);
  return {
    text: `${w.number}: ${number}
${w.track}: ${url}`,
    html:
      `<p style="margin:0 0 14px;"><b>${escapeHtml(w.number)}:</b> <span style="font-family:Consolas,Menlo,monospace;">${escapeHtml(number)}</span><br>` +
      `<a href="${escapeHtml(url)}" style="display:inline-block;margin-top:10px;background:#7A1FD6;color:#FFFFFF;text-decoration:none;padding:10px 20px;border-radius:999px;font-weight:600;">${escapeHtml(w.track)}</a></p>`,
  };
}

const cancelWords: Readonly<
  Record<Lang, Readonly<Record<CancelReason, { preheader: string; paragraphs: (name: string, orderNumber: string, orderDate: string) => string[] }>>>
> = {
  de: {
    unpaid: {
      preheader: 'Keine Zahlung innert 14 Tagen, die Bestellung ist storniert.',
      paragraphs: (name, orderNumber, orderDate) => [
        `Hallo ${name}, für die Bestellung ${orderNumber} vom ${orderDate} ist innert 14 Tagen keine Zahlung angekommen. Darum habe ich sie storniert. Du musst nichts weiter tun.`,
        'Hast du schon bezahlt? Dann antworte auf diese Mail, ich kläre es sofort.',
      ],
    },
    customer_request: {
      preheader: 'Deine Bestellung ist wie gewünscht storniert.',
      paragraphs: (name, orderNumber, orderDate) => [
        `Hallo ${name}, wie gewünscht habe ich deine Bestellung ${orderNumber} vom ${orderDate} storniert. Du musst nichts weiter tun.`,
        'Hast du schon bezahlt? Dann antworte auf diese Mail, ich zahle dir den Betrag zurück.',
      ],
    },
  },
  en: {
    unpaid: {
      preheader: 'No payment within 14 days, the order is cancelled.',
      paragraphs: (name, orderNumber, orderDate) => [
        `Hello ${name}, for order ${orderNumber} of ${orderDate} no payment arrived within 14 days. That is why I cancelled it. You do not need to do anything.`,
        'Already paid? Then reply to this mail and I will sort it out right away.',
      ],
    },
    customer_request: {
      preheader: 'Your order is cancelled as you asked.',
      paragraphs: (name, orderNumber, orderDate) => [
        `Hello ${name}, as you asked, I cancelled your order ${orderNumber} of ${orderDate}. You do not need to do anything.`,
        'Already paid? Then reply to this mail and I will pay the amount back to you.',
      ],
    },
  },
};

const PARAGRAPH = '<p style="margin:0 0 14px;">';

const shopWords = {
  de: { question: 'Möchtest du die Teile trotzdem?', link: 'Zum Shop' },
  en: { question: 'Do you still want the parts?', link: 'To the shop' },
} as const;

/**
 * Reason block and note of the mail «storniert» (Storno-Grund): the paragraphs of the reason (an order cancelled
 * before the reason existed counts as «unpaid»), then the free text of the operator as a paragraph of its own,
 * HTML-escaped with line breaks as <br> and unchanged in the text part; without a note no paragraph at all.
 */
function cancelBlocks(order: OrderRecord, lang: Lang, orderDate: string, shopUrl: string) {
  const reason = cancelReasonOf(order);
  const w = cancelWords[lang][reason];
  const paragraphs = w.paragraphs(order.customer.name, order.orderNumber, orderDate);
  const note = order.cancelNote?.replace(/\r\n?/g, '\n').trim();
  const shop = shopWords[lang];
  // «Still want the parts?» only for an unpaid order: the buyer who asked to cancel does not get it.
  const withShop = reason === 'unpaid';
  return {
    cancelShopText: withShop ? `\n\n${shop.question} ${shop.link}: ${shopUrl}` : '',
    cancelShopHtml: withShop
      ? `<p style="margin:0;">${escapeHtml(shop.question)} <a href="${escapeHtml(shopUrl)}" style="color:#7A1FD6;">${escapeHtml(shop.link)}</a></p>`
      : '',
    cancelPreheader: w.preheader,
    cancelReasonText: paragraphs.join('\n\n'),
    cancelReasonHtml: paragraphs.map((p) => `${PARAGRAPH}${escapeHtml(p)}</p>`).join(''),
    cancelNoteText: note ? `\n\n${note}` : '',
    cancelNoteHtml: note ? `${PARAGRAPH}${note.split('\n').map(escapeHtml).join('<br>')}</p>` : '',
  };
}

/** Long date without weekday: DE «1. Januar 2027», EN «1 January 2027». */
function dateWithoutWeekday(date: Date, lang: Lang): string {
  const long = formatLongDate(date, lang);
  return long.slice(long.indexOf(', ') + 2);
}

/**
 * Mail of a status change to the buyer in the language of the order (E04-REQ-29, -40, -47, INV-3):
 * paid (shipping date = payment + 7 calendar days in Zurich), production, shipped (tracking number
 * and link, or «1 bis 3 Werktage»), cancelled (reason of the order, optional note of the operator,
 * «Schon bezahlt? Antworte …», link to the shop only when unpaid).
 */
export function statusMail(order: OrderRecord, template: StatusTemplate, templates: MailTemplates, siteUrl: string): RenderedMail {
  const lang = order.lang;
  const items = itemBlocks(order, lang);
  const tracking = trackingBlocks(order, lang);
  const paidAt = order.timestamps.paid;
  const orderDate = dateWithoutWeekday(new Date(order.timestamps.ordered), lang);
  return renderTemplate(templateOf(templates, `${template}.${lang}`), {
    orderNumber: order.orderNumber,
    name: order.customer.name,
    total: formatChf(order.total),
    orderDate,
    shipBy: paidAt ? formatLongDate(shippingDeadline(paidAt), lang) : '',
    itemsText: items.text,
    itemsHtml: items.html,
    address: addressLine(order),
    trackingText: tracking.text,
    trackingHtml: tracking.html,
    ...pages(siteUrl, lang),
    ...(template === 'cancelled' ? cancelBlocks(order, lang, orderDate, pages(siteUrl, lang).shopUrl) : {}),
  });
}

/** True for the statuses that have a buyer mail of their own after the order (all but ordered). */
export function isStatusTemplate(status: StatusMailName): status is StatusTemplate {
  return (STATUS_TEMPLATES as readonly string[]).includes(status);
}

/** Placeholders the renderer supplies per template family (orderedMail, statusMail, operatorMail). */
export const TEMPLATE_VARIABLES: Readonly<Record<string, readonly string[]>> = {
  ordered: ['orderNumber', 'name', 'total', 'amount', 'paymentDeadline', 'itemsText', 'itemsHtml', 'address', 'termsUrl', 'privacyUrl', 'imprintUrl', 'shopUrl'],
  paid: STATUS_VARIABLES,
  production: STATUS_VARIABLES,
  shipped: STATUS_VARIABLES,
  cancelled: CANCELLED_VARIABLES,
  'operator-new-order': ['orderNumber', 'total', 'parts', 'lang', 'adminUrl'],
};

/**
 * Checks the template files: required templates present, each with non-empty subject, text and html,
 * and only placeholders the renderer supplies (*Html values only in html), so a bad template fails at synth.
 */
export function validateTemplates(templates: Record<string, unknown>): MailTemplates {
  for (const name of REQUIRED_TEMPLATES) {
    if (!Object.hasOwn(templates, name)) throw new Error(`content/mail/${name}.json is missing`);
  }
  const result: Record<string, MailTemplate> = {};
  for (const [name, value] of Object.entries(templates)) {
    const t = value as Partial<Record<keyof MailTemplate, unknown>> | null;
    for (const key of ['subject', 'text', 'html'] as const) {
      if (!t || typeof t[key] !== 'string' || (t[key] as string).trim() === '') {
        throw new Error(`content/mail/${name}.json: ${key} must be a non-empty string`);
      }
    }
    const keys = Object.keys(t as object).filter((k) => !['subject', 'text', 'html'].includes(k));
    if (keys.length > 0) throw new Error(`content/mail/${name}.json: unknown key(s) ${keys.join(', ')}`);
    const supplied = TEMPLATE_VARIABLES[name.replace(/\.[^.]+$/, '')] ?? [];
    for (const key of ['subject', 'text', 'html'] as const) {
      for (const [, variable] of (t![key] as string).matchAll(PLACEHOLDER)) {
        const allowed = supplied.includes(variable) && (key === 'html' || !variable.endsWith('Html'));
        if (!allowed) throw new Error(`content/mail/${name}.json: ${key} uses unknown placeholder {${variable}}`);
      }
    }
    result[name] = { subject: t!.subject as string, text: t!.text as string, html: t!.html as string };
  }
  return result;
}
