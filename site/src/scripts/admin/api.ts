// Calls of the admin API /api/admin/* (contract.yaml listOrders, setStatus, updateOrderFlags, resendStatusMail)
// with the access token as Bearer. Same origin: CloudFront routes /api/admin/* to the API (no CORS).
import type { OrderStatus } from '../../../../shared/src/order-status.ts';
import type { AdminOrder, CancelChoice } from '../../admin';
import type { WindsportsReport } from '../../../../shared/src/windsports-report.ts';

/** Same origin: CloudFront routes /api/admin/* to the API. */
export const WINDSPORTS_API_PATH = '/api/admin/windsports';

/** Error body {error:{code,message,fields?,product?}} of the admin APIs. */
export interface ApiError {
  readonly code?: string;
  readonly message?: string;
  readonly fields?: string[];
  readonly product?: unknown;
  /** Artikelgruppen: 400 group_not_empty names the products still in the group. */
  readonly products?: unknown;
}

export type ApiResult<T> =
  | { ok: true; status: number; data: T; etag?: string }
  | { ok: false; status: number; code?: string; error?: ApiError };

export class Unauthorized extends Error {
  constructor() {
    super('unauthorized');
  }
}

export interface RequestOptions {
  readonly body?: unknown;
  /** Extra headers, e.g. If-Match (Artikel, Story 2.4). */
  readonly headers?: Record<string, string>;
  /** Gives up after this many milliseconds (status 0, like a network error). */
  readonly timeoutMs?: number;
}

/** One call of the admin API; status 0 = network error or timeout; 401 throws Unauthorized. */
export async function request<T>(token: string, method: string, path: string, options: RequestOptions = {}): Promise<ApiResult<T>> {
  const { body, headers = {}, timeoutMs } = options;
  const controller = timeoutMs ? new AbortController() : undefined;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : undefined;
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      cache: 'no-store',
      ...(controller ? { signal: controller.signal } : {}),
    });
  } catch {
    if (timer) clearTimeout(timer);
    return { ok: false, status: 0 };
  }
  // E04-REQ-25: no or expired token → the caller sends the operator to the login and back.
  if (response.status === 401) {
    if (timer) clearTimeout(timer);
    throw new Unauthorized();
  }
  const data = (await response.json().catch(() => undefined)) as (T & { error?: ApiError }) | undefined;
  if (timer) clearTimeout(timer);
  if (!response.ok || data === undefined) {
    return { ok: false, status: response.status, code: data?.error?.code, ...(data?.error ? { error: data.error } : {}) };
  }
  const etag = response.headers.get('etag');
  return { ok: true, status: response.status, data, ...(etag ? { etag } : {}) };
}

function call<T>(token: string, method: string, path: string, body?: unknown): Promise<ApiResult<T>> {
  return request<T>(token, method, path, body === undefined ? {} : { body });
}

const orderUrl = (orderNumber: string) => `/api/admin/orders/${encodeURIComponent(orderNumber)}`;

export function listOrders(token: string) {
  return call<{ orders: AdminOrder[] }>(token, 'GET', '/api/admin/orders');
}

export function setStatus(token: string, orderNumber: string, from: OrderStatus, to: OrderStatus, trackingNumber?: string, cancel?: CancelChoice) {
  return call<{ order: AdminOrder }>(token, 'POST', `${orderUrl(orderNumber)}/status`, {
    from,
    to,
    ...(trackingNumber ? { trackingNumber } : {}),
    // Storno-Grund: the reason (required by the API for cancelled) and the optional note.
    ...(cancel ? { cancelReason: cancel.cancelReason, ...(cancel.cancelNote ? { cancelNote: cancel.cancelNote } : {}) } : {}),
  });
}

export function updateFlags(token: string, orderNumber: string, flags: { knownPerson?: boolean; isTest?: boolean }) {
  return call<{ order: AdminOrder }>(token, 'PATCH', orderUrl(orderNumber), flags);
}

export function resendMail(token: string, orderNumber: string) {
  return call<{ mailLogEntry: AdminOrder['mailLog'][number] }>(token, 'POST', `${orderUrl(orderNumber)}/mail`);
}

/** Story 6.3: report of the page «Windsports» (sums and rounded points, never an id); 503 = table missing. */
export function getWindsportsReport(token: string) {
  return call<WindsportsReport>(token, 'GET', WINDSPORTS_API_PATH);
}
