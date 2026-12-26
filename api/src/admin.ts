// /api/admin/* (contract.yaml listOrders, setStatus, updateOrderFlags, resendStatusMail; AD-17, AD-19, AD-21).
// API Gateway checks the Cognito JWT before the Lambda runs (E04-REQ-25); this core trusts the route.
// Core without AWS: store, mailer, templates, QR image and clock are injected, so tests call it directly;
// orders-admin.ts wires it to DynamoDB, SES and API Gateway.
// setStatus is the only code that changes status (AD-19): an update under the condition status = from,
// then the mail of the new status in the same call (INV-3). A mail failure leaves the status set and is
// noted in mailLog (E04-REQ-31). The system never cancels by itself (E04-REQ-57).
// Logs hold only order number, error code and status (E04-REQ-34), never name, e-mail or address.
// Storno-Grund: the change to cancelled requires cancelReason (unpaid | customer_request, else 400
// invalid_cancel_reason) and takes an optional cancelNote (free text to the buyer, normalized, at most 1000
// characters); both are stored with the status in the same conditional update. Any other target status
// rejects both keys with 400 invalid_request, like a tracking number outside of shipped.
import {
  canTransition,
  isCancelReason,
  isOrderStatus,
  normalizeCancelNote,
  type CancelReason,
  type OrderStatus,
} from '../../shared/src/order-status.ts';
import { isStatusTemplate, orderedMail, statusMail, type MailTemplates, type RenderedMail } from './mail-render.ts';
import { respond, type HttpResponse, type LogEntry, type MailLogEntry, type Mailer, type OrderRecord, type OutgoingMail, type StatusMailName } from './orders.ts';

export const ORDER_NUMBER = /^DU-\d{4}-\d{4,}$/;
/** Longest tracking number (contract setStatus, E04-REQ-47). */
export const MAX_TRACKING_LENGTH = 64;
/** 8 KiB: room for a cancelNote of 1000 characters even when JSON escapes every one of them. */
const MAX_BODY_BYTES = 8 * 1024;

export type AdminErrorCode = 'invalid_request' | 'invalid_cancel_reason' | 'not_found' | 'status_conflict' | 'transition_not_allowed' | 'internal';

const MESSAGES: Record<AdminErrorCode, string> = {
  invalid_request: 'The request is malformed: JSON body with the documented keys only.',
  invalid_cancel_reason: 'A cancellation needs cancelReason «unpaid» or «customer_request».',
  not_found: 'No order with this number.',
  status_conflict: 'The current status is not «from»: the order has changed, reload it.',
  transition_not_allowed: 'Only ordered -> paid -> production -> shipped and ordered -> cancelled are allowed.',
  internal: 'Internal error, try again.',
};

/** Contract OrderAdminView: the order without table keys, idempotency key and version. */
export type OrderAdminView = Omit<OrderRecord, 'PK' | 'SK' | 'GSI1PK' | 'GSI1SK' | 'idempotencyKey' | 'version'>;

export function adminView(order: OrderRecord): OrderAdminView {
  const { PK: _pk, SK: _sk, GSI1PK: _g1, GSI1SK: _g2, idempotencyKey: _key, version: _version, ...view } = order;
  return view;
}

export interface StatusChange {
  readonly from: OrderStatus;
  readonly to: OrderStatus;
  readonly at: string;
  readonly trackingNumber?: string;
  readonly cancelReason?: CancelReason;
  readonly cancelNote?: string;
}

export type SetStatusResult = { readonly ok: true; readonly order: OrderRecord } | { readonly ok: false; readonly reason: 'not_found' | 'status_conflict' };

export interface AdminStore {
  /** All orders, newest first (Query GSI1 descending, all pages). */
  listOrders(): Promise<OrderRecord[]>;
  getOrder(orderNumber: string): Promise<OrderRecord | undefined>;
  /**
   * Sets status and timestamps.<to> (and the tracking number, or reason and note of a cancellation) in one update
   * under the condition status = from; returns the new order.
   */
  setStatus(orderNumber: string, change: StatusChange): Promise<SetStatusResult>;
  /** Sets knownPerson and/or isTest; undefined when the order does not exist. */
  updateFlags(orderNumber: string, flags: { knownPerson?: boolean; isTest?: boolean }): Promise<OrderRecord | undefined>;
  /** Appends to mailLog and returns the new order. */
  appendMailLog(orderNumber: string, entries: readonly MailLogEntry[]): Promise<OrderRecord>;
}

export interface AdminDeps {
  readonly store: AdminStore;
  readonly mailer: Mailer;
  readonly templates: MailTemplates;
  /** Twint QR, inline in the mail «ordered» when it is sent again. */
  readonly qrPng: Uint8Array;
  readonly now: () => Date;
  /** https://test.digitaluniverse.ch or https://www.digitaluniverse.ch, no trailing slash. */
  readonly siteUrl: string;
  readonly log?: (entry: LogEntry) => void;
}

/** API Gateway HTTP API event (payload 2.0), the part the core reads. */
export interface AdminRequest {
  readonly routeKey: string;
  readonly pathParameters?: Readonly<Record<string, string | undefined>>;
  readonly body?: string | null;
  readonly isBase64Encoded?: boolean;
}

function errorResponse(status: number, code: AdminErrorCode): HttpResponse {
  return respond(status, { error: { code, message: MESSAGES[code] } });
}

type Parsed = { ok: true; value: Record<string, unknown> } | { ok: false };

function parseObject(request: AdminRequest): Parsed {
  const raw = request.body ?? '';
  const text = request.isBase64Encoded ? Buffer.from(raw, 'base64').toString('utf8') : raw;
  if (Buffer.byteLength(text, 'utf8') > MAX_BODY_BYTES) return { ok: false };
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return { ok: false };
    return { ok: true, value: value as Record<string, unknown> };
  } catch {
    return { ok: false };
  }
}

const defaultLog = (entry: LogEntry) => console.log(JSON.stringify(entry));

/** Creates the handler of every route below /api/admin/. */
export function createAdminHandler(deps: AdminDeps) {
  const log = deps.log ?? defaultLog;

  const reject = (status: number, code: AdminErrorCode, orderNumber?: string) => {
    log({ level: 'info', event: 'admin_rejected', code, status, ...(orderNumber ? { orderNumber } : {}) });
    return errorResponse(status, code);
  };

  /** The buyer mail of a status: ordered with the QR inline, the others from their template. */
  function mailOf(order: OrderRecord, template: StatusMailName): OutgoingMail {
    const rendered: RenderedMail = isStatusTemplate(template)
      ? statusMail(order, template, deps.templates, deps.siteUrl)
      : orderedMail(order, deps.templates, deps.siteUrl);
    return {
      to: order.customer.email,
      ...rendered,
      ...(template === 'ordered'
        ? { inlineImages: [{ contentId: 'twint-qr', fileName: 'twint-qr.png', contentType: 'image/png', data: deps.qrPng }] }
        : {}),
    };
  }

  /** Sends the mail and notes the attempt in mailLog; rendering happens inside the try (never a 500 after the change). */
  async function sendAndLog(order: OrderRecord, template: StatusMailName): Promise<{ order: OrderRecord; entry: MailLogEntry }> {
    const at = deps.now().toISOString();
    let entry: MailLogEntry;
    try {
      const { messageId } = await deps.mailer.send(mailOf(order, template));
      entry = { template, at, ok: true, ...(messageId ? { messageId } : {}) };
      log({ level: 'info', event: 'mail_sent', orderNumber: order.orderNumber, template });
    } catch (error) {
      const errorCode = error instanceof Error && error.name ? error.name : 'Error';
      log({ level: 'warn', event: 'mail_failed', orderNumber: order.orderNumber, template, code: errorCode });
      entry = { template, at, ok: false, errorCode };
    }
    try {
      return { order: await deps.store.appendMailLog(order.orderNumber, [entry]), entry };
    } catch (error) {
      log({ level: 'error', event: 'mail_log_failed', orderNumber: order.orderNumber, code: error instanceof Error ? error.name : 'Error' });
      return { order: { ...order, mailLog: [...order.mailLog, entry] }, entry };
    }
  }

  async function listOrders(): Promise<HttpResponse> {
    const orders = await deps.store.listOrders();
    log({ level: 'info', event: 'orders_listed', status: 200 });
    return respond(200, { orders: orders.map(adminView) });
  }

  async function setStatus(orderNumber: string, request: AdminRequest): Promise<HttpResponse> {
    const parsed = parseObject(request);
    if (!parsed.ok) return reject(400, 'invalid_request', orderNumber);
    const body = parsed.value;
    const unknown = Object.keys(body).filter((key) => !['from', 'to', 'trackingNumber', 'cancelReason', 'cancelNote'].includes(key));
    if (unknown.length > 0 || !isOrderStatus(body.from) || !isOrderStatus(body.to)) return reject(400, 'invalid_request', orderNumber);
    const { from, to } = body;
    let trackingNumber: string | undefined;
    if (body.trackingNumber !== undefined) {
      if (typeof body.trackingNumber !== 'string' || to !== 'shipped') return reject(400, 'invalid_request', orderNumber);
      const value = body.trackingNumber.trim();
      if (value.length > MAX_TRACKING_LENGTH || /[\u0000-\u001f\u007f]/.test(value)) return reject(400, 'invalid_request', orderNumber);
      trackingNumber = value === '' ? undefined : value;
    }
    // Storno-Grund: reason and note belong to the change to cancelled only.
    if ((body.cancelReason !== undefined || body.cancelNote !== undefined) && to !== 'cancelled') return reject(400, 'invalid_request', orderNumber);
    let cancelNote: string | undefined;
    if (body.cancelNote !== undefined) {
      if (typeof body.cancelNote !== 'string') return reject(400, 'invalid_request', orderNumber);
      const note = normalizeCancelNote(body.cancelNote);
      if (!note.ok) return reject(400, 'invalid_request', orderNumber);
      cancelNote = note.value;
    }
    // E04-REQ-27/28/41: only the arrows of AD-19; nothing is written, no mail is sent.
    if (!canTransition(from, to)) return reject(422, 'transition_not_allowed', orderNumber);
    let cancelReason: CancelReason | undefined;
    if (to === 'cancelled') {
      if (!isCancelReason(body.cancelReason)) return reject(400, 'invalid_cancel_reason', orderNumber);
      cancelReason = body.cancelReason;
    }

    const result = await deps.store.setStatus(orderNumber, {
      from,
      to,
      at: deps.now().toISOString(),
      ...(trackingNumber ? { trackingNumber } : {}),
      ...(cancelReason ? { cancelReason } : {}),
      ...(cancelNote ? { cancelNote } : {}),
    });
    if (!result.ok) return reject(result.reason === 'not_found' ? 404 : 409, result.reason, orderNumber);
    log({ level: 'info', event: 'status_set', orderNumber, status: to });

    // INV-3, E04-REQ-29/40: the mail of the new status in the same call; a failure keeps the status (E04-REQ-31).
    const { order } = await sendAndLog(result.order, to);
    return respond(200, { order: adminView(order) });
  }

  async function updateFlags(orderNumber: string, request: AdminRequest): Promise<HttpResponse> {
    const parsed = parseObject(request);
    if (!parsed.ok) return reject(400, 'invalid_request', orderNumber);
    const body = parsed.value;
    const keys = Object.keys(body);
    const valid = keys.length > 0 && keys.every((key) => (key === 'knownPerson' || key === 'isTest') && typeof body[key] === 'boolean');
    if (!valid) return reject(400, 'invalid_request', orderNumber);
    const order = await deps.store.updateFlags(orderNumber, body as { knownPerson?: boolean; isTest?: boolean });
    if (!order) return reject(404, 'not_found', orderNumber);
    log({ level: 'info', event: 'flags_set', orderNumber, status: 200 });
    return respond(200, { order: adminView(order) });
  }

  async function resendMail(orderNumber: string): Promise<HttpResponse> {
    const current = await deps.store.getOrder(orderNumber);
    if (!current) return reject(404, 'not_found', orderNumber);
    // E04-REQ-48: the mail of the current status again (ordered with the QR code).
    const { entry } = await sendAndLog(current, current.status);
    return respond(200, { mailLogEntry: entry });
  }

  async function handle(request: AdminRequest): Promise<HttpResponse> {
    try {
      const orderNumber = request.pathParameters?.orderNumber;
      switch (request.routeKey) {
        case 'GET /api/admin/orders':
          return await listOrders();
        case 'POST /api/admin/orders/{orderNumber}/status':
        case 'PATCH /api/admin/orders/{orderNumber}':
        case 'POST /api/admin/orders/{orderNumber}/mail': {
          if (!orderNumber || !ORDER_NUMBER.test(orderNumber)) return reject(404, 'not_found');
          if (request.routeKey.endsWith('/status')) return await setStatus(orderNumber, request);
          if (request.routeKey.endsWith('/mail')) return await resendMail(orderNumber);
          return await updateFlags(orderNumber, request);
        }
        default:
          // ANY /api/admin/{proxy+}: a path or method the contract does not know.
          return reject(404, 'not_found');
      }
    } catch (error) {
      log({ level: 'error', event: 'internal_error', code: error instanceof Error ? error.name : 'Error', status: 500 });
      return errorResponse(500, 'internal');
    }
  }

  return handle;
}
