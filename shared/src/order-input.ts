// Input rules of an order (contract.yaml createOrder, E04-REQ-10..14, E04-REQ-51/52, INV-5).
// One source for the checkout (browser, before sending) and the order API (server, binding).
// Order of the checks: invalid_request -> cart_invalid -> invalid_field -> country_not_allowed
// -> product_unavailable. Strings are trimmed; unknown fields (e.g. prices from the browser) are dropped.
import { isOrderable, isRecord, langs, SLUG, type CatalogEntry, type Lang } from './products.ts';

/** Pieces per order line (D-7). */
export const MIN_QUANTITY = 1;
export const MAX_QUANTITY = 5;
/** Lines per order. */
export const MAX_LINES = 20;
/** Largest request body the API accepts. */
export const MAX_BODY_BYTES = 16 * 1024;

/** Form fields of the checkout, in form order. */
export const orderFields = ['name', 'email', 'street', 'extra', 'zip', 'city'] as const;
export type OrderField = (typeof orderFields)[number];
/** Fields an error can point to (country is fixed to CH in the shop). */
export type ErrorField = OrderField | 'country';

/** Longest allowed text per field. */
export const FIELD_MAX: Record<OrderField, number> = { name: 100, email: 254, street: 100, extra: 100, zip: 4, city: 60 };
export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Swiss postcodes 1000..9699; 9485..9498 is Liechtenstein and counts as abroad (D-8). */
export const ZIP_MIN = 1000;
export const ZIP_MAX = 9699;
export const LIECHTENSTEIN = { from: 9485, to: 9498 } as const;

export type ErrorCode =
  | 'invalid_field'
  | 'country_not_allowed'
  | 'product_unavailable'
  | 'cart_invalid'
  | 'invalid_request'
  | 'idempotency_conflict'
  | 'internal';

export interface OrderRejection {
  readonly status: 400 | 409;
  readonly code: ErrorCode;
  readonly fields?: ErrorField[];
  readonly slugs?: string[];
}

export interface OrderLineInput {
  readonly slug: string;
  readonly quantity: number;
}

/** A checked order, trimmed, with only the known fields. */
export interface OrderInput {
  readonly lang: Lang;
  readonly customer: { readonly name: string; readonly email: string };
  readonly address: { readonly street: string; readonly extra?: string; readonly zip: string; readonly city: string; readonly country: 'CH' };
  readonly items: readonly OrderLineInput[];
}

export type FieldValues = Record<OrderField, string>;

export interface FieldProblems {
  /** Empty, too long or malformed (invalid_field). */
  readonly invalid: OrderField[];
  /** Well-formed, but not deliverable: Liechtenstein postcode (country_not_allowed). */
  readonly abroad: OrderField[];
}

/** Checks the address fields as the API does; values are trimmed first. */
export function checkFields(values: FieldValues): FieldProblems {
  const invalid: OrderField[] = [];
  const abroad: OrderField[] = [];
  for (const field of orderFields) {
    const value = values[field].trim();
    if (value.length > FIELD_MAX[field]) {
      invalid.push(field);
      continue;
    }
    switch (field) {
      case 'extra':
        break;
      case 'email':
        if (!EMAIL.test(value)) invalid.push(field);
        break;
      case 'zip': {
        if (!/^\d{4}$/.test(value)) {
          invalid.push(field);
          break;
        }
        const zip = Number(value);
        if (zip < ZIP_MIN || zip > ZIP_MAX) invalid.push(field);
        else if (zip >= LIECHTENSTEIN.from && zip <= LIECHTENSTEIN.to) abroad.push(field);
        break;
      }
      default:
        if (value === '') invalid.push(field);
    }
  }
  return { invalid, abroad };
}

type Result = { ok: true; order: OrderInput } | { ok: false; error: OrderRejection };

const reject = (error: OrderRejection): Result => ({ ok: false, error });

/** Text of a field; undefined counts as empty, any other type as invalid (null). */
function text(value: unknown): string | null {
  if (value === undefined) return '';
  return typeof value === 'string' ? value : null;
}

/**
 * Checks a parsed request body against the rules and the catalogue. Returns the normalised order
 * (trimmed strings, known fields only, country CH) or the rejection with HTTP status and code.
 */
export function validateOrderRequest(body: unknown, catalog: readonly CatalogEntry[]): Result {
  // invalid_request: not an object, unknown language, honeypot filled, customer or address not objects.
  if (!isRecord(body)) return reject({ status: 400, code: 'invalid_request' });
  const lang = body.lang;
  if (typeof lang !== 'string' || !(langs as readonly string[]).includes(lang)) return reject({ status: 400, code: 'invalid_request' });
  if (body.website !== undefined && body.website !== '') return reject({ status: 400, code: 'invalid_request' });
  const customer = body.customer ?? {};
  const address = body.address ?? {};
  if (!isRecord(customer) || !isRecord(address)) return reject({ status: 400, code: 'invalid_request' });

  // cart_invalid: no line, too many lines, line not an object, quantity outside 1..5, slug twice.
  const items = body.items;
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_LINES) return reject({ status: 400, code: 'cart_invalid' });
  const lines: OrderLineInput[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (!isRecord(item) || typeof item.slug !== 'string') return reject({ status: 400, code: 'cart_invalid' });
    const slug = item.slug.trim();
    const quantity = item.quantity;
    if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < MIN_QUANTITY || quantity > MAX_QUANTITY) {
      return reject({ status: 400, code: 'cart_invalid' });
    }
    if (seen.has(slug)) return reject({ status: 400, code: 'cart_invalid' });
    seen.add(slug);
    lines.push({ slug, quantity });
  }

  // invalid_field: every field with a problem at once.
  const raw = {
    name: text(customer.name),
    email: text(customer.email),
    street: text(address.street),
    extra: text(address.extra),
    zip: text(address.zip),
    city: text(address.city),
  };
  const wrongType = orderFields.filter((f) => raw[f] === null);
  const values = Object.fromEntries(orderFields.map((f) => [f, (raw[f] ?? '').trim()])) as FieldValues;
  const problems = checkFields(values);
  const invalid = orderFields.filter((f) => wrongType.includes(f) || problems.invalid.includes(f));
  if (invalid.length > 0) return reject({ status: 400, code: 'invalid_field', fields: invalid });

  // country_not_allowed: anything but CH, or a Liechtenstein postcode.
  const abroad: ErrorField[] = [];
  if (typeof address.country !== 'string' || address.country.trim() !== 'CH') abroad.push('country');
  abroad.push(...problems.abroad);
  if (abroad.length > 0) return reject({ status: 400, code: 'country_not_allowed', fields: abroad });

  // product_unavailable: unknown slug, hidden, sold out or without price.
  const unavailable = lines
    .filter((line) => {
      const entry = SLUG.test(line.slug) ? catalog.find((p) => p.slug === line.slug) : undefined;
      return !entry || !isOrderable(entry);
    })
    .map((line) => line.slug);
  if (unavailable.length > 0) return reject({ status: 409, code: 'product_unavailable', slugs: unavailable });

  return {
    ok: true,
    order: {
      lang: lang as Lang,
      customer: { name: values.name, email: values.email },
      address: {
        street: values.street,
        ...(values.extra !== '' ? { extra: values.extra } : {}),
        zip: values.zip,
        city: values.city,
        country: 'CH',
      },
      items: lines,
    },
  };
}

/**
 * Order lines with prices and shipping from the catalogue (E04-REQ-11, Story 2.6); call only on a validated
 * order. subtotal = sum of the lines; shipping = the highest shipping of the ordered products, once per order
 * whatever the quantities (E04-REQ-93); total = subtotal + shipping (E04-REQ-95). All in Rappen.
 */
export function priceLines(items: readonly OrderLineInput[], catalog: readonly CatalogEntry[]) {
  let shipping = 0;
  const lines = items.map((item) => {
    const entry = catalog.find((p) => p.slug === item.slug);
    if (!entry || entry.price === null) throw new Error(`product ${item.slug} has no price`);
    if (entry.shipping === null) throw new Error(`product ${item.slug} has no shipping`);
    shipping = Math.max(shipping, entry.shipping);
    return {
      slug: item.slug,
      name: { de: entry.name.de, en: entry.name.en },
      unitPrice: entry.price,
      quantity: item.quantity,
      lineTotal: entry.price * item.quantity,
    };
  });
  const subtotal = lines.reduce((sum, line) => sum + line.lineTotal, 0);
  return { lines, subtotal, shipping, total: subtotal + shipping };
}
