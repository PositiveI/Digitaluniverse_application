// Mail templates content/mail/*.json (E04-REQ-22/23/55, mockup mails.html) and the SES request
// (From and Reply-To info@digitaluniverse.ch, QR inline as cid:twint-qr).
import { describe, expect, it } from 'vitest';
import { escapeHtml, orderedMail, renderTemplate, validateTemplates } from '../src/mail-render.ts';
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
    expect(Object.keys(realTemplates()).sort()).toEqual(['operator-new-order.de', 'ordered.de', 'ordered.en']);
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
