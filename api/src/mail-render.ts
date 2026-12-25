// Mail templates (AD-20): content/mail/<template>.<lang>.json with subject, text and html; placeholders
// in curly braces. Every value is HTML-escaped in the html part, except the pre-rendered blocks whose
// key ends in «Html» (built here from escaped values). A placeholder without value is an error.
import { formatLongDate, paymentDeadline } from '../../shared/src/dates.ts';
import { formatAmount, formatChf, type Lang } from '../../shared/src/products.ts';
import type { OrderRecord } from './orders.ts';

export interface MailTemplate {
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

/** Keyed by «<template>.<lang>», e.g. «ordered.de», «operator-new-order.de». */
export type MailTemplates = Readonly<Record<string, MailTemplate>>;

export const REQUIRED_TEMPLATES = ['ordered.de', 'ordered.en', 'operator-new-order.de'] as const;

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
  de: { shipping: 'Versand in der Schweiz', included: 'inbegriffen', total: 'Total', parts: (n: number) => (n === 1 ? '1 Teil' : `${n} Teile`) },
  en: { shipping: 'Shipping within Switzerland', included: 'included', total: 'Total', parts: (n: number) => (n === 1 ? '1 part' : `${n} parts`) },
} as const;

/** Positions as text lines and as table rows (mails.html), names in the language of the order. */
function itemBlocks(order: OrderRecord, lang: Lang) {
  const w = words[lang];
  const rows = order.items.map((line) => ({ label: `${line.quantity} × ${line.name[lang]}`, amount: formatChf(line.lineTotal) }));
  const text = [
    ...rows.map((r) => `${r.label}: ${r.amount}`),
    `${w.shipping}: ${w.included}`,
    `${w.total}: ${formatChf(order.total)}`,
  ].join('\n');
  const cell = 'padding:6px 0;border-bottom:1px solid #E0DDEE;';
  const right = 'text-align:right;font-family:Consolas,Menlo,monospace;white-space:nowrap;';
  const html = [
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:14px;margin:8px 0 16px;">',
    ...rows.map((r) => `<tr><td style="${cell}">${escapeHtml(r.label)}</td><td style="${cell}${right}">${escapeHtml(r.amount)}</td></tr>`),
    `<tr><td style="${cell}">${escapeHtml(w.shipping)}</td><td style="${cell}${right}">${escapeHtml(w.included)}</td></tr>`,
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

/** Placeholders the renderer supplies per template family (orderedMail, operatorMail). */
export const TEMPLATE_VARIABLES: Readonly<Record<string, readonly string[]>> = {
  ordered: ['orderNumber', 'name', 'total', 'amount', 'paymentDeadline', 'itemsText', 'itemsHtml', 'address', 'termsUrl', 'privacyUrl', 'imprintUrl', 'shopUrl'],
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
