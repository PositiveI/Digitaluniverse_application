// Calls of the admin API /api/admin/* (contract.yaml listOrders, setStatus, updateOrderFlags, resendStatusMail)
// with the access token as Bearer. Same origin: CloudFront routes /api/admin/* to the API (no CORS).
import type { OrderStatus } from '../../../../shared/src/order-status.ts';
import type { AdminOrder } from '../../admin';

export type ApiResult<T> = { ok: true; status: number; data: T } | { ok: false; status: number; code?: string };

export class Unauthorized extends Error {
  constructor() {
    super('unauthorized');
  }
}

async function call<T>(token: string, method: string, path: string, body?: unknown): Promise<ApiResult<T>> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      cache: 'no-store',
    });
  } catch {
    return { ok: false, status: 0 };
  }
  // E04-REQ-25: no or expired token → the caller sends the operator to the login and back.
  if (response.status === 401) throw new Unauthorized();
  const data = (await response.json().catch(() => undefined)) as (T & { error?: { code?: string } }) | undefined;
  if (!response.ok || data === undefined) return { ok: false, status: response.status, code: data?.error?.code };
  return { ok: true, status: response.status, data };
}

const orderUrl = (orderNumber: string) => `/api/admin/orders/${encodeURIComponent(orderNumber)}`;

export function listOrders(token: string) {
  return call<{ orders: AdminOrder[] }>(token, 'GET', '/api/admin/orders');
}

export function setStatus(token: string, orderNumber: string, from: OrderStatus, to: OrderStatus, trackingNumber?: string) {
  return call<{ order: AdminOrder }>(token, 'POST', `${orderUrl(orderNumber)}/status`, {
    from,
    to,
    ...(trackingNumber ? { trackingNumber } : {}),
  });
}

export function updateFlags(token: string, orderNumber: string, flags: { knownPerson?: boolean; isTest?: boolean }) {
  return call<{ order: AdminOrder }>(token, 'PATCH', orderUrl(orderNumber), flags);
}

export function resendMail(token: string, orderNumber: string) {
  return call<{ mailLogEntry: AdminOrder['mailLog'][number] }>(token, 'POST', `${orderUrl(orderNumber)}/mail`);
}
