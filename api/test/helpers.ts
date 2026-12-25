// Test doubles for the order core: an in-memory OrderStore with the transaction semantics of the table,
// a recording mailer and the real mail templates from content/mail.
import { readdirSync, readFileSync } from 'node:fs';
import { validateTemplates, type MailTemplates } from '../src/mail-render.ts';
import type { IdempotencyRecord, MailLogEntry, Mailer, OrderRecord, OrderStore, OutgoingMail } from '../src/orders.ts';
import type { CatalogEntry } from '../../shared/src/products.ts';

export function memoryOrderStore() {
  const idempotency = new Map<string, IdempotencyRecord>();
  const orders = new Map<string, OrderRecord>();
  const counters = new Map<number, number>();
  const store: OrderStore = {
    async getIdempotency(key) {
      const record = idempotency.get(key);
      return record ? { orderNumber: record.orderNumber, bodyHash: record.bodyHash } : undefined;
    },
    async getOrder(orderNumber) {
      return orders.get(orderNumber);
    },
    async nextOrderNumber(year) {
      const next = (counters.get(year) ?? 0) + 1;
      counters.set(year, next);
      return next;
    },
    async putOrder(order, record) {
      await Promise.resolve();
      if (idempotency.has(record.key) || orders.has(order.orderNumber)) return 'idempotency_exists';
      idempotency.set(record.key, record);
      orders.set(order.orderNumber, order);
      return 'ok';
    },
    async appendMailLog(orderNumber, entries: readonly MailLogEntry[]) {
      const order = orders.get(orderNumber);
      if (!order) throw new Error('missing');
      orders.set(orderNumber, { ...order, mailLog: [...order.mailLog, ...entries] });
    },
  };
  return { store, idempotency, orders, counters };
}

export function recordingMailer(fail: (mail: OutgoingMail) => Error | undefined = () => undefined) {
  const sent: OutgoingMail[] = [];
  const mailer: Mailer = {
    async send(mail) {
      const error = fail(mail);
      if (error) throw error;
      sent.push(mail);
      return { messageId: `msg-${sent.length}` };
    },
  };
  return { mailer, sent };
}

export function realTemplates(): MailTemplates {
  const dir = new URL('../../content/mail/', import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
  return validateTemplates(Object.fromEntries(files.map((f) => [f.replace(/\.json$/, ''), JSON.parse(readFileSync(new URL(f, dir), 'utf8'))])));
}

export const catalog: CatalogEntry[] = [
  { slug: 'sup-board-lock', status: 'visible', price: 3900, name: { de: 'SUP Board Lock', en: 'SUP Board Lock' } },
  { slug: 'nose-guard', status: 'visible', price: 2950, name: { de: 'Nasenschutz', en: 'Nose guard' } },
  { slug: 'sold', status: 'sold-out', price: 4500, name: { de: 'Weg', en: 'Gone' } },
  { slug: 'hid', status: 'hidden', price: 5000, name: { de: 'Versteckt', en: 'Hidden' } },
  { slug: 'free', status: 'visible', price: null, name: { de: 'Ohne Preis', en: 'No price' } },
];
