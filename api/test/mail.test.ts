// Mail templates content/mail/*.json (E04-REQ-22/23/55, mockup mails.html) and the SES request
// (From and Reply-To info@digitaluniverse.ch, QR inline as cid:twint-qr).
import { describe, expect, it } from 'vitest';
import { escapeHtml, operatorMail, orderedMail, renderTemplate, statusMail, STATUS_TEMPLATES, trackingUrl, validateTemplates } from '../src/mail-render.ts';
import type { OrderRecord } from '../src/orders.ts';
import { sendEmailInput, sesMailer } from '../src/ses-mailer.ts';
import { realTemplates } from './helpers.ts';

const record = (patch: Partial<OrderRecord> = {}): OrderRecord => ({
  PK: 'ORDER#DU-2026-0007',
  SK: 'ORDER',
  GSI1PK: 'ORDER',
  GSI1SK: '2026-12-25T09:00:00.000Z',
  orderNumber: 'DU-2026-0007',
  status: 'ordered',
  lang: 'de',
  customer: { name: 'Anna <b>Muster</b>', email: 'anna@example.ch' },
  address: { street: 'Seeweg 1', zip: '8001', city: 'Zürich', country: 'CH' },
  items: [{ slug: 'x', name: { de: 'Teil & Co', en: 'Part' }, unitPrice: 123450, quantity: 1, lineTotal: 123450 }],
  total: 123450,
  timestamps: { ordered: '2026-12-25T09:00:00.000Z' },
  knownPerson: false,
  isTest: false,
  mailLog: [],
  idempotencyKey: 'k',
  version: 1,
  ...patch,
});

describe('renderTemplate', () => {
  it('escapes values in html, not in text; *Html values go in unescaped', () => {
    const out = renderTemplate({ subject: 'S {a}', text: 'T {a}', html: '<p>{a}</p>{bHtml}' }, { a: '<x>', bHtml: '<i>ok</i>' });
    expect(out).toEqual({ subject: 'S <x>', text: 'T <x>', html: '<p>&lt;x&gt;</p><i>ok</i>' });
  });

  it('throws on a placeholder without value and on html values in subject or text', () => {
    expect(() => renderTemplate({ subject: '{nope}', text: '', html: '' }, {})).toThrow(/nope/);
    expect(() => renderTemplate({ subject: 'x', text: '{bHtml}', html: '' }, { bHtml: '<i>' })).toThrow(/bHtml/);
  });

  it('keeps the subject on one line', () => {
    expect(renderTemplate({ subject: 'A {a}', text: '', html: '' }, { a: 'x\r\nBcc: y' }).subject).toBe('A x Bcc: y');
  });

  it('escapeHtml', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  });
});

describe('templates in content/mail', () => {
  it('are complete and valid', () => {
    expect(Object.keys(realTemplates()).sort()).toEqual(
      ['cancelled', 'ordered', 'paid', 'production', 'shipped'].flatMap((n) => [`${n}.de`, `${n}.en`]).concat('operator-new-order.de').sort(),
    );
  });

  it('validateTemplates refuses a missing template, an empty part or an unknown key', () => {
    const t = realTemplates();
    const { ['ordered.en']: _, ...withoutEn } = t;
    expect(() => validateTemplates(withoutEn)).toThrow(/ordered\.en/);
    expect(() => validateTemplates({ ...t, 'ordered.de': { ...t['ordered.de'], text: ' ' } })).toThrow(/text/);
    expect(() => validateTemplates({ ...t, 'ordered.de': { ...t['ordered.de'], bcc: 'x' } })).toThrow(/bcc/);
  });

  it('validateTemplates refuses placeholders the renderer does not supply (fails at synth)', () => {
    const t = realTemplates();
    expect(() => validateTemplates({ ...t, 'ordered.de': { ...t['ordered.de'], text: 'Hallo {vorname}' } })).toThrow(/\{vorname\}/);
    expect(() => validateTemplates({ ...t, 'ordered.en': { ...t['ordered.en'], subject: '{itemsHtml}' } })).toThrow(/itemsHtml/);
    expect(() => validateTemplates({ ...t, 'operator-new-order.de': { ...t['operator-new-order.de'], text: '{name}' } })).toThrow(/\{name\}/);
  });

  it('Storno-Grund: the cancel placeholders exist only in «cancelled», their *Html parts only in html', () => {
    const t = realTemplates();
    for (const lang of ['de', 'en']) {
      const c = t[`cancelled.${lang}`];
      expect(c.text).toContain('{cancelReasonText}{cancelNoteText}');
      expect(c.html).toContain('{cancelReasonHtml}{cancelNoteHtml}');
      expect(c.html).toContain('{cancelPreheader}');
      expect(c.subject).not.toContain('{cancel');
    }
    expect(() => validateTemplates({ ...t, 'paid.de': { ...t['paid.de'], text: '{cancelReasonText}' } })).toThrow(/cancelReasonText/);
    expect(() => validateTemplates({ ...t, 'cancelled.de': { ...t['cancelled.de'], text: '{cancelNoteHtml}' } })).toThrow(/cancelNoteHtml/);
    expect(() => validateTemplates({ ...t, 'cancelled.en': { ...t['cancelled.en'], subject: '{cancelReasonHtml}' } })).toThrow(/cancelReasonHtml/);
  });

  it('the German «ordered» mail has number, amount, deadline, QR, terms link and escaped customer data', () => {
    const mail = orderedMail(record(), realTemplates(), 'https://www.digitaluniverse.ch');
    expect(mail.subject).toBe('Bestellung DU-2026-0007 eingegangen – bitte mit Twint zahlen');
    expect(mail.text).toContain("CHF 1'234.50");
    expect(mail.text).toContain('Freitag, 8. Januar 2027');
    expect(mail.text).toContain('Anna <b>Muster</b>');
    expect(mail.html).toContain('Anna &lt;b&gt;Muster&lt;/b&gt;');
    expect(mail.html).not.toContain('<b>Muster</b>');
    expect(mail.html).toContain('Teil &amp; Co');
    expect(mail.html).toMatch(/<img\b[^>]*src="cid:twint-qr"[^>]*alt="[^"]+"/);
    expect(mail.html).toContain('https://www.digitaluniverse.ch/de/agb/');
    expect(mail.html).not.toMatch(/\{[A-Za-z]+\}/);
    expect(mail.text).not.toMatch(/\{[A-Za-z]+\}/);
  });
});

describe('status mails (E04-REQ-29, -40, -47, INV-3, mails.html)', () => {
  const paidAt = '2027-01-08T09:10:00.000Z';
  const done = record({
    status: 'shipped',
    timestamps: { ordered: '2027-01-01T13:32:00.000Z', paid: paidAt, production: '2027-01-09T08:00:00.000Z', shipped: '2027-01-10T08:00:00.000Z' },
  });
  const site = 'https://www.digitaluniverse.ch';

  it.each(['de', 'en'] as const)('every status mail in %s is light, has text and html, footer links and no open placeholder', (lang) => {
    for (const template of STATUS_TEMPLATES) {
      const mail = statusMail({ ...done, lang }, template, realTemplates(), site);
      expect(mail.html).toContain(`<html lang="${lang}"`);
      expect(mail.html).toContain('background:#F7F7FC');
      expect(mail.html).toContain('<meta name="color-scheme" content="light">');
      expect(mail.html).toContain(`${site}/${lang === 'de' ? 'de/agb' : 'en/terms'}/`);
      expect(mail.html).toContain(`${site}/${lang === 'de' ? 'de/impressum' : 'en/imprint'}/`);
      expect(mail.html).toContain(`${site}/${lang === 'de' ? 'de/datenschutz' : 'en/privacy'}/`);
      expect(mail.text).toContain('DU-2026-0007');
      expect(mail.text.length).toBeGreaterThan(100);
      for (const part of [mail.subject, mail.text, mail.html]) expect(part, template).not.toMatch(/{[A-Za-z]+}/);
      expect(mail.html).toContain('Anna &lt;b&gt;Muster&lt;/b&gt;');
      expect(mail.html).not.toContain('<b>Muster</b>');
    }
  });

  it('subjects after EXPERIENCE «Mail Layouts»', () => {
    const subjects = (lang: 'de' | 'en') => STATUS_TEMPLATES.map((t) => statusMail({ ...done, lang }, t, realTemplates(), site).subject);
    expect(subjects('de')).toEqual([
      'Bestellung DU-2026-0007: Zahlung erhalten',
      'Bestellung DU-2026-0007: in Produktion',
      'Bestellung DU-2026-0007: versendet',
      'Bestellung DU-2026-0007: storniert',
    ]);
    expect(subjects('en')).toEqual([
      'Order DU-2026-0007: payment received',
      'Order DU-2026-0007: in production',
      'Order DU-2026-0007: shipped',
      'Order DU-2026-0007: cancelled',
    ]);
  });

  it('«paid» names the shipping date = payment + 7 calendar days in Zurich, as weekday and date', () => {
    expect(statusMail(done, 'paid', realTemplates(), site).text).toContain('spätestens am Freitag, 15. Januar 2027 auf die Post');
    expect(statusMail({ ...done, lang: 'en' }, 'paid', realTemplates(), site).text).toContain('by Friday, 15 January 2027 at the latest');
    // Across the change to summer time the wall-clock date stays 7 days later.
    const march = statusMail({ ...done, timestamps: { ...done.timestamps, paid: '2027-03-24T23:30:00.000Z' } }, 'paid', realTemplates(), site);
    expect(march.text).toContain('Donnerstag, 1. April 2027');
  });

  it('«shipped» with tracking number: number and button «Sendung verfolgen»; without: «1 bis 3 Werktagen»', () => {
    const withNumber = statusMail({ ...done, trackingNumber: '99.00.1&<2>' }, 'shipped', realTemplates(), site);
    expect(withNumber.text).toContain('Sendungsnummer: 99.00.1&<2>');
    expect(withNumber.text).toContain(`Sendung verfolgen: ${trackingUrl('99.00.1&<2>')}`);
    expect(withNumber.html).toContain('99.00.1&amp;&lt;2&gt;');
    expect(withNumber.html).toContain(`href="${trackingUrl('99.00.1&<2>')}"`);
    expect(trackingUrl('99.00.1&<2>')).toBe('https://service.post.ch/ekp-web/ui/entry/search/99.00.1%26%3C2%3E');
    const without = statusMail(done, 'shipped', realTemplates(), site);
    expect(without.text).toContain('Es kommt in der Regel in 1 bis 3 Werktagen an.');
    expect(without.html).not.toContain('Sendung verfolgen');
    expect(statusMail({ ...done, lang: 'en' }, 'shipped', realTemplates(), site).text).toContain('It usually arrives within 1 to 3 working days.');
  });

  it('E04-REQ-40: «cancelled» names the reason, asks to reply when already paid and links the shop', () => {
    const de = statusMail({ ...done, status: 'cancelled' }, 'cancelled', realTemplates(), site);
    expect(de.text).toContain('vom 1. Januar 2027 ist innert 14 Tagen keine Zahlung angekommen');
    expect(de.text).toContain('Hast du schon bezahlt? Dann antworte auf diese Mail');
    expect(de.html).toContain(`href="${site}/de/shop/"`);
    const en = statusMail({ ...done, status: 'cancelled', lang: 'en' }, 'cancelled', realTemplates(), site);
    expect(en.text).toContain('no payment arrived within 14 days');
    expect(en.html).toContain(`href="${site}/en/shop/"`);
  });

  describe('Storno-Grund', () => {
    const cancelled = (patch: Partial<OrderRecord> = {}) =>
      record({ status: 'cancelled', timestamps: { ordered: '2027-01-01T13:32:00.000Z', cancelled: '2027-01-16T08:00:00.000Z' }, ...patch });
    const preheader = (html: string) => /<div style="display:none;[^"]*">([^<]*)<\/div>/.exec(html)?.[1];

    it('unpaid in DE: the text as before, preheader «Keine Zahlung innert 14 Tagen …», no note paragraph', () => {
      const mail = statusMail(cancelled({ cancelReason: 'unpaid' }), 'cancelled', realTemplates(), site);
      expect(mail.subject).toBe('Bestellung DU-2026-0007: storniert');
      expect(mail.text).toContain(
        'Hallo Anna <b>Muster</b>, für die Bestellung DU-2026-0007 vom 1. Januar 2027 ist innert 14 Tagen keine Zahlung angekommen. Darum habe ich sie storniert. Du musst nichts weiter tun.\n\n' +
          'Hast du schon bezahlt? Dann antworte auf diese Mail, ich kläre es sofort.\n\n1 × Teil & Co',
      );
      expect(preheader(mail.html)).toBe('Keine Zahlung innert 14 Tagen, die Bestellung ist storniert.');
      expect(mail.html).toContain(
        '<p style="margin:0 0 14px;">Hallo Anna &lt;b&gt;Muster&lt;/b&gt;, für die Bestellung DU-2026-0007 vom 1. Januar 2027 ist innert 14 Tagen keine Zahlung angekommen.',
      );
      expect(mail.html).toContain('ich kläre es sofort.</p><table role="presentation"');
      expect(mail.html).not.toContain('<p style="margin:0 0 14px;"></p>');
    });

    it('an old cancellation without reason renders exactly like unpaid', () => {
      const old = statusMail(cancelled(), 'cancelled', realTemplates(), site);
      const unpaid = statusMail(cancelled({ cancelReason: 'unpaid' }), 'cancelled', realTemplates(), site);
      expect(old).toEqual(unpaid);
    });

    it.each([
      ['de', 'Hallo Anna <b>Muster</b>, wie gewünscht habe ich deine Bestellung DU-2026-0007 vom 1. Januar 2027 storniert. Du musst nichts weiter tun.', 'Hast du schon bezahlt? Dann antworte auf diese Mail, ich zahle dir den Betrag zurück.', 'Deine Bestellung ist wie gewünscht storniert.', 'Bestellung DU-2026-0007: storniert'],
      ['en', 'Hello Anna <b>Muster</b>, as you asked, I cancelled your order DU-2026-0007 of 1 January 2027. You do not need to do anything.', 'Already paid? Then reply to this mail and I will pay the amount back to you.', 'Your order is cancelled as you asked.', 'Order DU-2026-0007: cancelled'],
    ] as const)('customer_request in %s: own reason, refund hint and preheader, same subject', (lang, reason, paid, pre, subject) => {
      const mail = statusMail(cancelled({ lang, cancelReason: 'customer_request' }), 'cancelled', realTemplates(), site);
      expect(mail.subject).toBe(subject);
      expect(mail.text).toContain(`${reason}\n\n${paid}\n\n`);
      expect(mail.text).not.toMatch(/14 (Tagen|days)/);
      expect(preheader(mail.html)).toBe(pre);
      expect(mail.html).toContain(escapeHtml(reason));
      expect(mail.html).toContain(`<p style="margin:0 0 14px;">${escapeHtml(paid)}</p>`);
      // No «Still want the parts? To the shop» when the buyer asked to cancel.
      expect(mail.text).not.toMatch(/trotzdem|still want|\/shop\//);
      expect(mail.html).not.toMatch(/trotzdem|still want|\/shop\//);
    });

    it.each(['de', 'en'] as const)('unpaid in %s keeps «still want the parts?» with the link to the shop', (lang) => {
      const mail = statusMail(cancelled({ lang, cancelReason: 'unpaid' }), 'cancelled', realTemplates(), site);
      const shop = `${site}/${lang}/shop/`;
      const words = lang === 'de' ? ['Möchtest du die Teile trotzdem?', 'Zum Shop'] : ['Do you still want the parts?', 'To the shop'];
      expect(mail.text).toContain(`${words[0]} ${words[1]}: ${shop}\n\n--`);
      expect(mail.html).toContain(`<p style="margin:0;">${words[0]} <a href="${shop}" style="color:#7A1FD6;">${words[1]}</a></p>`);
    });

    it('the note is a paragraph of its own after the reason: escaped, line breaks as <br> in html, unchanged in text', () => {
      const note = 'Danke & bis bald.\nZeile <2> "zitiert"';
      const mail = statusMail(cancelled({ cancelReason: 'customer_request', cancelNote: note }), 'cancelled', realTemplates(), site);
      expect(mail.text).toContain(`ich zahle dir den Betrag zurück.\n\n${note}\n\n1 × Teil & Co`);
      expect(mail.html).toContain(
        'ich zahle dir den Betrag zurück.</p><p style="margin:0 0 14px;">Danke &amp; bis bald.<br>Zeile &lt;2&gt; &quot;zitiert&quot;</p><table role="presentation"',
      );
    });

    it('HTML injection through the note is impossible: no tag, no attribute, no comment of the note in html', () => {
      const evil = '<a href="https://evil.example">klick</a><!-- x --><style>body{display:none}</style>\r\n</p></td></tr></table><script>alert(1)</script>';
      const mail = statusMail(cancelled({ lang: 'en', cancelReason: 'unpaid', cancelNote: evil }), 'cancelled', realTemplates(), site);
      for (const raw of ['<a href="https://evil.example">', '<!-- x -->', '<style>', '<script>', '</td></tr></table><script']) expect(mail.html).not.toContain(raw);
      expect(mail.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
      expect(mail.html.match(/<table/g)?.length).toBe(statusMail(cancelled({ lang: 'en' }), 'cancelled', realTemplates(), site).html.match(/<table/g)?.length);
      expect(mail.text).toContain('</p></td></tr></table><script>alert(1)</script>');
    });

    it('the other status mails ignore reason and note', () => {
      const withNote = record({ ...done, cancelReason: 'customer_request', cancelNote: 'Geheim' });
      for (const template of ['paid', 'production', 'shipped'] as const) {
        const mail = statusMail(withNote, template, realTemplates(), site);
        expect(mail.text).not.toContain('Geheim');
        expect(mail.html).not.toContain('Geheim');
      }
    });
  });

  it('the status track marks the steps done up to the status; «cancelled» has no track', () => {
    expect(statusMail(done, 'production', realTemplates(), site).text).toContain('[x] Bestellt   [x] Bezahlt   [x] In Produktion   [ ] Versendet');
    expect(statusMail(done, 'cancelled', realTemplates(), site).text).not.toContain('[x]');
  });
});

describe('SES request', () => {
  const from = 'Digital Universe <info@digitaluniverse.ch>';

  it('sends from and replies to info@digitaluniverse.ch, the QR as inline attachment', () => {
    const data = new Uint8Array([1, 2, 3]);
    const input = sendEmailInput(
      { to: 'anna@example.ch', subject: 'S', text: 'T', html: 'H', inlineImages: [{ contentId: 'twint-qr', fileName: 'twint-qr.png', contentType: 'image/png', data }] },
      { from },
    );
    expect(input).toMatchObject({
      FromEmailAddress: from,
      ReplyToAddresses: [from],
      Destination: { ToAddresses: ['anna@example.ch'] },
      Content: {
        Simple: {
          Subject: { Data: 'S', Charset: 'UTF-8' },
          Body: { Text: { Data: 'T' }, Html: { Data: 'H' } },
          Attachments: [{ FileName: 'twint-qr.png', ContentType: 'image/png', ContentId: 'twint-qr', ContentDisposition: 'INLINE', ContentTransferEncoding: 'BASE64', RawContent: data }],
        },
      },
    });
    expect(sendEmailInput({ to: 'a@b.ch', subject: 'S', text: 'T', html: 'H' }, { from }).Content.Simple).not.toHaveProperty('Attachments');
  });

  it('sesMailer passes the command and returns the message id', async () => {
    const calls: unknown[] = [];
    const mailer = sesMailer({ send: async (command: { input: unknown }) => (calls.push(command.input), { MessageId: 'm-1' }) } as never, { from });
    expect(await mailer.send({ to: 'a@b.ch', subject: 'S', text: 'T', html: 'H' })).toEqual({ messageId: 'm-1' });
    expect(calls).toHaveLength(1);
  });
});

describe('Story 2.6: shipping in every buyer mail with positions (E04-REQ-100, -97, -98)', () => {
  const site = 'https://www.digitaluniverse.ch';
  // 2 × A (3900) + 1 × B (2400), shipping 800: 10200 + 800 = 11000.
  const withShipping = record({
    items: [
      { slug: 'a', name: { de: 'Teil A', en: 'Part A' }, unitPrice: 3900, quantity: 2, lineTotal: 7800 },
      { slug: 'b', name: { de: 'Teil B', en: 'Part B' }, unitPrice: 2400, quantity: 1, lineTotal: 2400 },
    ],
    shipping: 800,
    total: 11000,
    timestamps: { ordered: '2027-01-01T13:32:00.000Z', paid: '2027-01-02T09:00:00.000Z', production: '2027-01-03T09:00:00.000Z', shipped: '2027-01-04T09:00:00.000Z' },
  });
  const old = record({ items: [{ slug: 'a', name: { de: 'Teil A', en: 'Part A' }, unitPrice: 3900, quantity: 1, lineTotal: 3900 }], total: 3900 });
  const words = {
    de: { subtotal: 'Zwischensumme', shipping: 'Versand in der Schweiz', included: 'inbegriffen' },
    en: { subtotal: 'Subtotal', shipping: 'Shipping within Switzerland', included: 'included' },
  };
  const mails = (order: typeof withShipping, lang: 'de' | 'en') => [
    ['ordered', orderedMail({ ...order, lang }, realTemplates(), site)],
    ...STATUS_TEMPLATES.map((t) => [t, statusMail({ ...order, lang }, t, realTemplates(), site)] as const),
  ] as const;

  it.each(['de', 'en'] as const)('ordered, paid, production, shipped, cancelled in %s: subtotal 102.00, shipping 8.00, total 110.00', (lang) => {
    const w = words[lang];
    for (const [name, mail] of mails(withShipping, lang)) {
      expect(mail.text, name).toContain(`${w.subtotal}: CHF 102.00`);
      expect(mail.text, name).toContain(`${w.shipping}: CHF 8.00`);
      expect(mail.text, name).toContain('Total: CHF 110.00');
      expect(mail.text, name).not.toContain(w.included);
      expect(mail.html, name).toContain(`${w.subtotal}</td>`);
      expect(mail.html, name).toMatch(new RegExp(`${w.shipping}</td><td[^>]*>CHF 8.00</td>`));
      expect(mail.html, name).toContain('CHF 110.00');
    }
  });

  it('Betrag in der Mail «bestellt»: the amount to pay is 110.00', () => {
    const mail = orderedMail(withShipping, realTemplates(), site);
    expect(mail.text).toContain('110.00');
    expect(mail.html).toContain('CHF 110.00');
  });

  it('Betreiber-Mail: total CHF 110.00', () => {
    const mail = operatorMail(withShipping, realTemplates(), site);
    expect(mail.subject).toContain('CHF 110.00');
    expect(mail.text).toContain('CHF 110.00');
  });

  it.each(['de', 'en'] as const)('an order without shipping (before 2.6) in %s: shipping «inbegriffen», no subtotal, total 39.00', (lang) => {
    const w = words[lang];
    for (const [name, mail] of mails(old, lang)) {
      expect(mail.text, name).toContain(`${w.shipping}: ${w.included}`);
      expect(mail.text, name).not.toContain(w.subtotal);
      expect(mail.text, name).toContain('Total: CHF 39.00');
    }
  });
});
