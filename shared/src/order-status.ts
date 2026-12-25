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
