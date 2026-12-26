// POST /api/orders (contract.yaml createOrder, arch «Bestellung anlegen», AD-16 to AD-18, AD-20).
// Core without AWS: store, mailer, catalogue, templates, QR image and clock are injected, so tests call
// it directly; orders-public.ts wires it to DynamoDB, SES and API Gateway.
// Logs hold only order number, error code and status (E04-REQ-34), never name, e-mail or address.
//
// Story 2.6 «Versand pro Bestellung» (deviations from contract.yaml, the story wins): prices are without
// shipping; each product has a shipping amount, the order pays the highest of them once (priceLines). The
// order record gets `shipping` (Rappen) and `total` = subtotal + shipping; OrderConfirmation adds `subtotal` and
// `shipping`. Orders stored before 2.6 have no `shipping`: they keep their total, their confirmation has
// neither `subtotal` nor `shipping`, and nothing ever writes `shipping` into them (E04-REQ-97).
import { createHash } from 'node:crypto';
import { zurichYear } from '../../shared/src/dates.ts';
import { MAX_BODY_BYTES, MAX_LINES, priceLines, validateOrderRequest, type ErrorCode, type ErrorField, type OrderInput } from '../../shared/src/order-input.ts';
import { INITIAL_STATUS, type CancelReason, type OrderStatus } from '../../shared/src/order-status.ts';
import { isOrderableOn, shippingOf, SLUG, type CatalogEntry, type Lang, type ListingCandidate } from '../../shared/src/products.ts';
import { operatorMail, orderedMail, type MailTemplates } from './mail-render.ts';

/** Idempotency records expire after 24 hours (AD-18, E04-REQ-61). */
export const IDEMPOTENCY_TTL_SECONDS = 24 * 60 * 60;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Mail templates of the buyer per status (AD-20) plus the operator mail (contract MailLogEntry.template). */
export type StatusMailName = 'ordered' | 'paid' | 'production' | 'shipped' | 'cancelled';
export type MailTemplateName = StatusMailName | 'operator-new-order';

export interface MailLogEntry {
  readonly template: MailTemplateName;
  readonly at: string;
  readonly ok: boolean;
  readonly messageId?: string;
  readonly errorCode?: string;
}

export interface OrderLine {
  readonly slug: string;
  readonly name: Record<Lang, string>;
  readonly unitPrice: number;
  readonly quantity: number;
  readonly lineTotal: number;
}

/** The order item in the table (PK ORDER#<number>, SK ORDER). */
export interface OrderRecord {
  readonly PK: string;
  readonly SK: 'ORDER';
  readonly GSI1PK: 'ORDER';
  readonly GSI1SK: string;
  readonly orderNumber: string;
  readonly status: OrderStatus;
  readonly lang: Lang;
  readonly customer: OrderInput['customer'];
  readonly address: OrderInput['address'];
  readonly items: readonly OrderLine[];
  /**
   * Shipping in Rappen charged once for the order (Story 2.6, E04-REQ-96): the highest shipping of its products
   * at order time. Missing on orders stored before 2.6 (shipping was included in the prices).
   */
  readonly shipping?: number;
  /** Rappen: sum of the lines plus shipping (Story 2.6); orders before 2.6: sum of the lines. */
  readonly total: number;
  /** ISO 8601 UTC per status reached (E04-REQ-30); only setStatus adds paid, production, shipped, cancelled. */
  readonly timestamps: {
    readonly ordered: string;
    readonly paid?: string;
    readonly production?: string;
    readonly shipped?: string;
    readonly cancelled?: string;
  };
  /** Swiss Post tracking number, 1 to 64 characters, set only on the change to shipped (E04-REQ-47). */
  readonly trackingNumber?: string;
  /**
   * Reason of the cancellation, set only on the change to cancelled together with the status. Missing on orders
   * cancelled before the reason existed: admin and mail treat them as «unpaid» (cancelReasonOf).
   */
  readonly cancelReason?: CancelReason;
  /** Free text of the operator to the buyer, 1 to 1000 characters (
 as line break), set only with cancelReason. */
  readonly cancelNote?: string;
  readonly knownPerson: boolean;
  readonly isTest: boolean;
  readonly mailLog: readonly MailLogEntry[];
  readonly idempotencyKey: string;
  readonly version: number;
}

export interface IdempotencyRecord {
  readonly key: string;
  readonly orderNumber: string;
  readonly bodyHash: string;
  /** Epoch seconds (DynamoDB TTL). */
  readonly expireAt: number;
}

export interface OrderStore {
  getIdempotency(key: string): Promise<{ orderNumber: string; bodyHash: string } | undefined>;
  getOrder(orderNumber: string): Promise<OrderRecord | undefined>;
  /** Atomically increments the counter of the year and returns the new value. */
  nextOrderNumber(year: number): Promise<number>;
  /** Writes both items in one transaction; 'idempotency_exists' when the key was taken in the meantime. */
  putOrder(order: OrderRecord, idempotency: IdempotencyRecord): Promise<'ok' | 'idempotency_exists'>;
  appendMailLog(orderNumber: string, entries: readonly MailLogEntry[]): Promise<void>;
}

export interface OutgoingMail {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
  readonly inlineImages?: ReadonlyArray<{ readonly contentId: string; readonly fileName: string; readonly contentType: string; readonly data: Uint8Array }>;
}

export interface Mailer {
  send(mail: OutgoingMail): Promise<{ messageId?: string }>;
}

export interface LogEntry {
  readonly level: 'info' | 'warn' | 'error';
  readonly event: string;
  readonly orderNumber?: string;
  readonly code?: string;
  readonly status?: number | string;
  readonly template?: MailTemplateName;
}

/** A product record as the order API reads it (PRODUCT/<slug>, Story 2.4). */
export type OrderProduct = ListingCandidate & { readonly slug: string };

export interface OrderDeps {
  readonly store: OrderStore;
  readonly mailer: Mailer;
  /**
   * Products of the order by slug (AD-37, Story 2.4): read from the table at order time (BatchGetItem,
   * consistent). Unknown slugs are simply missing.
   */
  readonly loadCatalog: (slugs: readonly string[]) => Promise<readonly OrderProduct[]>;
  /** Stage prod: a product with a listing blocker (PLATZHALTER, rendering) cannot be ordered (E04-REQ-76). */
  readonly wwwRules?: boolean;
  readonly templates: MailTemplates;
  readonly qrPng: Uint8Array;
  readonly now: () => Date;
  /** https://test.digitaluniverse.ch or https://www.digitaluniverse.ch, no trailing slash. */
  readonly siteUrl: string;
  /** Recipient of operator-new-order. */
  readonly operatorEmail: string;
  readonly log?: (entry: LogEntry) => void;
}

export interface HttpRequest {
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly body?: string | null;
  readonly isBase64Encoded?: boolean;
}

export interface HttpResponse {
  readonly statusCode: number;
  readonly headers: Record<string, string>;
  readonly body: string;
}

/** Answer of 201/200 (contract OrderConfirmation). */
export interface OrderConfirmation {
  readonly orderNumber: string;
  readonly status: 'ordered';
  readonly createdAt: string;
  readonly lang: Lang;
  readonly items: ReadonlyArray<{ slug: string; name: string; unitPrice: number; quantity: number; lineTotal: number }>;
  /** Sum of the lines (Story 2.6); only for orders with shipping. */
  readonly subtotal?: number;
  /** Shipping charged once (Story 2.6); missing for orders stored before 2.6. */
  readonly shipping?: number;
  readonly total: number;
  readonly currency: 'CHF';
}

const MESSAGES: Record<ErrorCode, string> = {
  invalid_request: 'The request is malformed: JSON body up to 16 KB, lang de or en, Idempotency-Key UUID, website empty.',
  cart_invalid: 'The cart needs 1 to 20 lines, each slug once, quantity 1 to 5.',
  invalid_field: 'One or more fields are empty, too long or malformed.',
  country_not_allowed: 'Delivery within Switzerland only (country CH, postcode not 9485 to 9498).',
  product_unavailable: 'One or more products cannot be ordered.',
  idempotency_conflict: 'This Idempotency-Key was used with another body.',
  internal: 'Internal error, try again.',
};

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };

export function respond(statusCode: number, body: unknown): HttpResponse {
  return { statusCode, headers: { ...JSON_HEADERS }, body: JSON.stringify(body) };
}

function errorResponse(status: number, code: ErrorCode, extra: { fields?: ErrorField[]; slugs?: string[] } = {}): HttpResponse {
  return respond(status, { error: { code, message: MESSAGES[code], ...extra } });
}

function header(headers: HttpRequest['headers'], name: string): string | undefined {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers ?? {})) if (key.toLowerCase() === wanted) return value;
  return undefined;
}

/** SHA-256 of the normalised order: the same order gives the same hash, whatever extra fields were sent. */
export function bodyHash(order: OrderInput): string {
  return createHash('sha256').update(JSON.stringify(order)).digest('hex');
}

export function formatOrderNumber(year: number, n: number): string {
  return `DU-${year}-${String(n).padStart(4, '0')}`;
}

export function confirmationOf(order: OrderRecord): OrderConfirmation {
  return {
    orderNumber: order.orderNumber,
    status: 'ordered',
    createdAt: order.timestamps.ordered,
    lang: order.lang,
    items: order.items.map((line) => ({
      slug: line.slug,
      name: line.name[order.lang],
      unitPrice: line.unitPrice,
      quantity: line.quantity,
      lineTotal: line.lineTotal,
    })),
    ...(order.shipping !== undefined
      ? { subtotal: order.items.reduce((sum, line) => sum + line.lineTotal, 0), shipping: order.shipping }
      : {}),
    total: order.total,
    currency: 'CHF',
  };
}

const defaultLog = (entry: LogEntry) => console.log(JSON.stringify(entry));

/** Creates the handler of POST /api/orders. */
export function createOrderHandler(deps: OrderDeps) {
  const log = deps.log ?? defaultLog;

  const reject = (status: number, code: ErrorCode, extra: { fields?: ErrorField[]; slugs?: string[] } = {}) => {
    log({ level: 'info', event: 'order_rejected', code, status });
    return errorResponse(status, code, extra);
  };

  /** Answer for a known key: the first order (200) or a conflict (409). */
  async function replay(known: { orderNumber: string; bodyHash: string }, hash: string): Promise<HttpResponse> {
    if (known.bodyHash !== hash) return reject(409, 'idempotency_conflict');
    const order = await deps.store.getOrder(known.orderNumber);
    if (!order) throw new Error('order of a known idempotency key is missing');
    log({ level: 'info', event: 'order_replayed', orderNumber: order.orderNumber, status: 200 });
    return respond(200, confirmationOf(order));
  }

  async function sendMails(order: OrderRecord): Promise<MailLogEntry[]> {
    // Rendered inside the try: a render error becomes a mailLog entry, never a 500 after the order was stored.
    const mails: Array<{ template: MailTemplateName; mail: () => OutgoingMail }> = [
      {
        template: 'ordered',
        mail: () => ({
          to: order.customer.email,
          ...orderedMail(order, deps.templates, deps.siteUrl),
          inlineImages: [{ contentId: 'twint-qr', fileName: 'twint-qr.png', contentType: 'image/png', data: deps.qrPng }],
        }),
      },
      { template: 'operator-new-order', mail: () => ({ to: deps.operatorEmail, ...operatorMail(order, deps.templates, deps.siteUrl) }) },
    ];
    const entries: MailLogEntry[] = [];
    for (const { template, mail } of mails) {
      const at = deps.now().toISOString();
      try {
        const { messageId } = await deps.mailer.send(mail());
        entries.push({ template, at, ok: true, ...(messageId ? { messageId } : {}) });
      } catch (error) {
        const errorCode = error instanceof Error && error.name ? error.name : 'Error';
        log({ level: 'warn', event: 'mail_failed', orderNumber: order.orderNumber, template, code: errorCode });
        entries.push({ template, at, ok: false, errorCode });
      }
    }
    return entries;
  }

  /**
   * The catalogue entries of the slugs in the body (at most the 20 lines an order may have). A product that
   * may not be ordered on this stage counts as hidden, so validateOrderRequest answers product_unavailable.
   */
  async function catalogOf(body: unknown): Promise<CatalogEntry[]> {
    const items = typeof body === 'object' && body !== null ? (body as { items?: unknown }).items : undefined;
    if (!Array.isArray(items) || items.length > MAX_LINES) return [];
    const slugs = [
      ...new Set(
        items
          .map((item) => (typeof item === 'object' && item !== null ? (item as { slug?: unknown }).slug : undefined))
          .filter((slug): slug is string => typeof slug === 'string' && SLUG.test(slug)),
      ),
    ];
    if (slugs.length === 0) return [];
    const products = await deps.loadCatalog(slugs);
    return products.map((p) => ({
      slug: p.slug,
      status: isOrderableOn(p, { wwwRules: deps.wwwRules ?? false }) ? p.status : 'hidden',
      price: p.price,
      // Story 2.6: shipping from the stored product; a record not yet migrated counts as 500.
      shipping: shippingOf(p),
      name: { de: p.name.de, en: p.name.en },
    }));
  }

  async function handle(request: HttpRequest): Promise<HttpResponse> {
    try {
      // invalid_request: body size, JSON, Idempotency-Key.
      const raw = request.body ?? '';
      const text = request.isBase64Encoded ? Buffer.from(raw, 'base64').toString('utf8') : raw;
      if (Buffer.byteLength(text, 'utf8') > MAX_BODY_BYTES) return reject(400, 'invalid_request');
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        return reject(400, 'invalid_request');
      }
      const key = header(request.headers, 'idempotency-key')?.trim().toLowerCase();
      if (!key || !UUID.test(key)) return reject(400, 'invalid_request');

      const catalog = await catalogOf(body);
      const checked = validateOrderRequest(body, catalog);
      if (!checked.ok) {
        const { status, code, fields, slugs } = checked.error;
        return reject(status, code, { ...(fields ? { fields } : {}), ...(slugs ? { slugs } : {}) });
      }
      const input = checked.order;
      const hash = bodyHash(input);

      const known = await deps.store.getIdempotency(key);
      if (known) return await replay(known, hash);

      const now = deps.now();
      const createdAt = now.toISOString();
      const year = zurichYear(now);
      const orderNumber = formatOrderNumber(year, await deps.store.nextOrderNumber(year));
      // Prices and shipping from the stored products only; amounts in the body were dropped by validateOrderRequest.
      const { lines, shipping, total } = priceLines(input.items, catalog);
      const order: OrderRecord = {
        PK: `ORDER#${orderNumber}`,
        SK: 'ORDER',
        GSI1PK: 'ORDER',
        GSI1SK: createdAt,
        orderNumber,
        status: INITIAL_STATUS,
        lang: input.lang,
        customer: input.customer,
        address: input.address,
        items: lines,
        shipping,
        total,
        timestamps: { ordered: createdAt },
        knownPerson: false,
        isTest: false,
        mailLog: [],
        idempotencyKey: key,
        version: 1,
      };
      const expireAt = Math.floor(now.getTime() / 1000) + IDEMPOTENCY_TTL_SECONDS;
      const written = await deps.store.putOrder(order, { key, orderNumber, bodyHash: hash, expireAt });
      if (written === 'idempotency_exists') {
        // Same key at the same time (double click): answer with the order that won.
        const winner = await deps.store.getIdempotency(key);
        if (!winner) throw new Error('idempotency record vanished');
        return await replay(winner, hash);
      }
      log({ level: 'info', event: 'order_created', orderNumber, status: INITIAL_STATUS });

      // Mail failures never change the answer: the order stands, the error goes to mailLog.
      const mailLog = await sendMails(order);
      try {
        await deps.store.appendMailLog(orderNumber, mailLog);
      } catch (error) {
        log({ level: 'error', event: 'mail_log_failed', orderNumber, code: error instanceof Error ? error.name : 'Error' });
      }
      return respond(201, confirmationOf({ ...order, mailLog }));
    } catch (error) {
      log({ level: 'error', event: 'internal_error', code: error instanceof Error ? error.name : 'Error', status: 500 });
      return errorResponse(500, 'internal');
    }
  }

  return handle;
}
