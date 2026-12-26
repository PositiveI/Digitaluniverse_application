// Order status model (AD-19): the only list of status values and allowed transitions.
// Story 2.2 creates orders in «ordered»; the transitions are used by setStatus in Story 2.3.

export const orderStatuses = ['ordered', 'paid', 'production', 'shipped', 'cancelled'] as const;
export type OrderStatus = (typeof orderStatuses)[number];

/** Status of a newly created order (POST /api/orders). */
export const INITIAL_STATUS: OrderStatus = 'ordered';

/** Allowed transitions: ordered -> paid -> production -> shipped, and ordered -> cancelled. */
export const transitions: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  ordered: ['paid', 'cancelled'],
  paid: ['production'],
  production: ['shipped'],
  shipped: [],
  cancelled: [],
};

export function isOrderStatus(value: unknown): value is OrderStatus {
  return typeof value === 'string' && (orderStatuses as readonly string[]).includes(value);
}

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return transitions[from].includes(to);
}

/** shipped and cancelled are final. */
export function isFinal(status: OrderStatus): boolean {
  return transitions[status].length === 0;
}

// Reason of a cancellation (ordered -> cancelled): chosen by the operator in the admin, stored with the
// status change and deciding the text of the mail «storniert». Orders cancelled before the reason existed
// have none: admin and mail treat them as «unpaid» (cancelReasonOf).

export const cancelReasons = ['unpaid', 'customer_request'] as const;
export type CancelReason = (typeof cancelReasons)[number];

/** Longest free text to the buyer of a cancellation (characters after normalizeCancelNote). */
export const MAX_CANCEL_NOTE_LENGTH = 1000;

export function isCancelReason(value: unknown): value is CancelReason {
  return typeof value === 'string' && (cancelReasons as readonly string[]).includes(value);
}

/** The reason of a cancelled order; a missing or unknown value (orders before the reason existed) is «unpaid». */
export function cancelReasonOf(order: { readonly cancelReason?: unknown }): CancelReason {
  return isCancelReason(order.cancelReason) ? order.cancelReason : 'unpaid';
}

/**
 * Free text of a cancellation as it is stored and mailed: line breaks as \n, a tab as a space, every other
 * control character removed, trimmed; empty = no text. Longer than MAX_CANCEL_NOTE_LENGTH is an error.
 */
export function normalizeCancelNote(value: string): { ok: true; value?: string } | { ok: false } {
  const cleaned = value
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, ' ')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029]/g, '')
    .trim();
  if (cleaned === '') return { ok: true };
  if (cleaned.length > MAX_CANCEL_NOTE_LENGTH) return { ok: false };
  return { ok: true, value: cleaned };
}
