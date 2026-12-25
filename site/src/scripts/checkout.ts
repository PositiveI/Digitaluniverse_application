// Checkout /de/shop/kasse/, /en/shop/checkout/ (E04-REQ-09/10/15/16/44/50, EXPERIENCE «Kasse»).
// Pure functions first (tested in site/test/checkout.test.ts), DOM code below; nothing runs on import.
// The field rules come from shared/src/order-input.ts, the same as in the API. Story 2.6: the summary shows
// subtotal, the shipping of the order (the highest shipping of the orderable lines, once, like priceLines in the
// API) and the total incl. shipping; the API computes the binding total.
import {
  checkFields,
  MAX_QUANTITY,
  MIN_QUANTITY,
  orderFields,
  type ErrorField,
  type FieldValues,
  type OrderField,
} from '../../../shared/src/order-input.ts';
import { formatChf, isOrderable } from '../../../shared/src/products.ts';
import { loadLiveCatalog } from './catalog-live';
import {
  ATTEMPT_KEY,
  catalogClientProducts,
  checkoutUi,
  CONFIRMATION_KEY,
  confirmationPath,
  fieldErrorText,
  fill,
  ORDER_TIMEOUT_MS,
  ORDERS_API,
  type ClientProduct,
} from '../checkout';
import { isLang, type Lang } from '../i18n';
import { cartCount, cartStore, insertItem, memoryStore, readCart, removeItem, setQuantity, writeCart, type Cart, type CartItem, type KeyValueStore } from './cart';

export type LineState = 'ok' | 'sold-out' | 'hidden' | 'no-price' | 'rejected';

export interface CheckoutLine {
  readonly slug: string;
  readonly qty: number;
  readonly product: ClientProduct;
  readonly state: LineState;
  readonly lineTotal: number;
}

/**
 * Compares the cart with the product data of the build («Ausverkauft oder verborgen nach dem Hinzufügen»):
 * unknown slugs drop out silently; sold-out, hidden and unpriced lines stay, marked; slugs the API
 * refused (rejected) are marked too.
 */
export function reconcile(cart: Cart, products: readonly ClientProduct[], rejected: ReadonlySet<string> = new Set()) {
  const items: CartItem[] = [];
  const lines: CheckoutLine[] = [];
  for (const item of cart.items) {
    const product = products.find((p) => p.slug === item.slug);
    if (!product) continue;
    items.push(item);
    const state: LineState = rejected.has(item.slug)
      ? 'rejected'
      : product.status === 'hidden'
        ? 'hidden'
        : product.status === 'sold-out'
          ? 'sold-out'
          : product.price === null || product.shipping === null
            ? 'no-price'
            : 'ok';
    lines.push({ slug: item.slug, qty: item.qty, product, state, lineTotal: (product.price ?? 0) * item.qty });
  }
  return { cart: { v: 1 as const, items }, lines };
}

/**
 * Pieces, subtotal, shipping and total of the orderable lines (summary panel, Story 2.6 E04-REQ-94): shipping is
 * the highest shipping of those lines, once per order whatever the quantities (same rule as priceLines in the
 * API); total = subtotal + shipping. Without an orderable line everything is 0.
 */
export function totals(lines: readonly CheckoutLine[]): { count: number; subtotal: number; shipping: number; total: number } {
  const ok = lines.filter((l) => l.state === 'ok');
  const subtotal = ok.reduce((sum, l) => sum + l.lineTotal, 0);
  const shipping = ok.reduce((max, l) => Math.max(max, l.product.shipping ?? 0), 0);
  return { count: ok.reduce((n, l) => n + l.qty, 0), subtotal, shipping, total: subtotal + shipping };
}

/** Ordering is possible when there is at least one line and every line is orderable. */
export function canOrder(lines: readonly CheckoutLine[]): boolean {
  return lines.length > 0 && lines.every((l) => l.state === 'ok' && isOrderable(l.product));
}

/** Body of POST /api/orders (contract OrderRequest); country is always CH, website is the honeypot. */
export function orderBody(values: FieldValues, cart: Cart, lang: Lang, website = '') {
  const v = Object.fromEntries(orderFields.map((f) => [f, values[f].trim()])) as FieldValues;
  return {
    lang,
    customer: { name: v.name, email: v.email },
    address: { street: v.street, ...(v.extra !== '' ? { extra: v.extra } : {}), zip: v.zip, city: v.city, country: 'CH' },
    items: cart.items.map((i) => ({ slug: i.slug, quantity: i.qty })),
    website,
  };
}

export interface Attempt {
  readonly key: string;
  readonly body: string;
}

/**
 * Idempotency key of the attempt (E04-REQ-17): the stored key while the body is the same (a retry after
 * a network error creates no second order); a new key as soon as the body changes, so a changed address
 * never runs into idempotency_conflict.
 */
export function attemptFor(stored: Attempt | null, body: string, newKey: () => string): Attempt {
  return stored && stored.body === body ? stored : { key: newKey(), body };
}

/** Page-memory store for the attempt when sessionStorage is blocked: a retry keeps its key on this page. */
const attemptMemory = memoryStore();

/** Where the attempt {key, body} lives: sessionStorage, or page memory when it is unavailable. */
export function attemptStore(session: KeyValueStore | undefined): KeyValueStore {
  return session ?? attemptMemory;
}

export function parseAttempt(text: string | null): Attempt | null {
  if (!text) return null;
  try {
    const data = JSON.parse(text) as Partial<Attempt>;
    return typeof data.key === 'string' && typeof data.body === 'string' ? { key: data.key, body: data.body } : null;
  } catch {
    return null;
  }
}

/** Errors per field before sending (client check, same rules as the API). */
export function fieldErrors(values: FieldValues): Array<{ field: ErrorField; code: 'invalid_field' | 'country_not_allowed' }> {
  const { invalid, abroad } = checkFields(values);
  return [
    ...invalid.map((field) => ({ field, code: 'invalid_field' as const })),
    ...abroad.map((field) => ({ field, code: 'country_not_allowed' as const })),
  ].sort((a, b) => orderFields.indexOf(a.field as OrderField) - orderFields.indexOf(b.field as OrderField));
}

export type TopMessage = 'failed' | 'rateLimited' | 'cartInvalid' | 'offline';

export type Outcome =
  | { kind: 'success'; order: OrderConfirmationLike }
  | { kind: 'fields'; errors: Array<{ field: ErrorField; code: 'invalid_field' | 'country_not_allowed' }> }
  | { kind: 'lines'; slugs: string[] }
  | { kind: 'top'; message: TopMessage; resetAttempt?: boolean };

export interface OrderConfirmationLike {
  readonly orderNumber: string;
  readonly status: string;
  readonly createdAt: string;
  readonly lang: Lang;
  readonly items: ReadonlyArray<{ slug: string; name: string; unitPrice: number; quantity: number; lineTotal: number }>;
  /** Story 2.6: sum of the lines; missing for answers of orders stored before 2.6. */
  readonly subtotal?: number;
  /** Story 2.6: shipping charged once; missing for answers of orders stored before 2.6. */
  readonly shipping?: number;
  /** Total incl. shipping (the Twint amount). */
  readonly total: number;
  readonly currency: string;
}

/** Story 2.6: subtotal and shipping are optional, but when given whole Rappen from 0. */
const optionalRappen = (value: unknown) => value === undefined || (Number.isInteger(value) && (value as number) >= 0);

export function isOrderConfirmation(value: unknown): value is OrderConfirmationLike {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.orderNumber === 'string' &&
    /^DU-\d{4}-\d{4,}$/.test(v.orderNumber) &&
    typeof v.createdAt === 'string' &&
    !Number.isNaN(Date.parse(v.createdAt)) &&
    isLang(v.lang as string) &&
    Number.isInteger(v.total) &&
    optionalRappen(v.subtotal) &&
    optionalRappen(v.shipping) &&
    Array.isArray(v.items) &&
    v.items.every(
      (i) =>
        typeof i === 'object' && i !== null && typeof (i as { name?: unknown }).name === 'string' && Number.isInteger((i as { quantity?: unknown }).quantity) && Number.isInteger((i as { lineTotal?: unknown }).lineTotal),
    )
  );
}

/** What the checkout shows for an API answer (EXPERIENCE «Fehlertexte», E04-REQ-15/16). */
export function interpretResponse(status: number, body: unknown): Outcome {
  if ((status === 200 || status === 201) && isOrderConfirmation(body)) return { kind: 'success', order: body };
  if (status === 429) return { kind: 'top', message: 'rateLimited' };
  const error = (body as { error?: { code?: unknown; fields?: unknown; slugs?: unknown } } | null)?.error;
  const code = typeof error?.code === 'string' ? error.code : undefined;
  const list = (value: unknown) => (Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : []);
  if (status === 400 && (code === 'invalid_field' || code === 'country_not_allowed')) {
    const fields = list(error?.fields).filter((f): f is ErrorField => [...orderFields, 'country'].includes(f));
    // The shop sends country CH; a country error belongs to the postcode field.
    const errors = fields.map((field) => ({ field: (field === 'country' ? 'zip' : field) as ErrorField, code }));
    const unique = errors.filter((e, i) => errors.findIndex((x) => x.field === e.field) === i);
    if (unique.length > 0) return { kind: 'fields', errors: unique };
  }
  if (status === 409 && code === 'product_unavailable') {
    const slugs = list(error?.slugs);
    if (slugs.length > 0) return { kind: 'lines', slugs };
  }
  if (status === 400 && code === 'cart_invalid') return { kind: 'top', message: 'cartInvalid' };
  if (status === 409 && code === 'idempotency_conflict') return { kind: 'top', message: 'failed', resetAttempt: true };
  return { kind: 'top', message: 'failed' };
}

export interface StoredConfirmation {
  readonly order: OrderConfirmationLike;
  readonly email: string;
  /** Total of the cart incl. shipping before sending; the confirmation warns when the server total differs. */
  readonly cartTotal: number;
}

// --- DOM --------------------------------------------------------------------------------------------

function sessionStore(): KeyValueStore | undefined {
  try {
    const s = window.sessionStorage;
    const probe = '__du_probe__';
    s.setItem(probe, probe);
    s.removeItem(probe);
    return s;
  } catch {
    return undefined;
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  if (text !== undefined) node.textContent = text;
  return node;
}

/** The alert icon as SVG elements (Story 2.5: shop scripts build every node, no HTML strings). */
const ICON_ALERT: ReadonlyArray<[string, Record<string, string>]> = [
  ['circle', { cx: '12', cy: '12', r: '9' }],
  ['path', { d: 'M12 8v5M12 16.5v.01' }],
];

function icon(shapes: typeof ICON_ALERT): SVGSVGElement {
  const SVG = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('class', 'icon');
  for (const [tag, attrs] of shapes) {
    const shape = document.createElementNS(SVG, tag);
    for (const [name, value] of Object.entries(attrs)) shape.setAttribute(name, value);
    svg.appendChild(shape);
  }
  return svg;
}

function newKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function initCheckout(): void {
  const root = document.querySelector<HTMLElement>('[data-checkout]');
  if (!root) return;
  const lang: Lang = isLang(root.dataset.lang) ? root.dataset.lang : 'de';
  const t = checkoutUi[lang];
  // Build data first; Story 2.4: replaced by the live catalogue (/data/shop/products.json) when it loads.
  let products = JSON.parse(root.querySelector('[data-checkout-products]')?.textContent ?? '[]') as ClientProduct[];
  // Lines of unknown products are removed from the stored cart only once the live catalogue answered. Story 2.5:
  // not when it failed: a product created after the build is unknown to the build data, not deleted.
  let settled = false;
  const q = <T extends Element = HTMLElement>(selector: string) => root.querySelector<T>(selector);

  const main = q('[data-checkout-main]')!;
  const empty = q('[data-checkout-empty]')!;
  const list = q<HTMLUListElement>('[data-cart-lines]')!;
  const removedStatus = q('[data-removed-status]')!;
  const form = q<HTMLFormElement>('[data-checkout-form]')!;
  const submit = q<HTMLButtonElement>('[data-place-order]')!;
  const submitLabel = q('[data-place-order-label]')!;
  const spinner = q('[data-spinner]')!;
  const blocked = q('[data-blocked-hint]')!;
  const alertBox = q('[data-checkout-alert]')!;
  const summaryBox = q('[data-error-summary]')!;
  const countEl = q('[data-summary-count]')!;
  const subtotalEl = q('[data-summary-subtotal]')!;
  const shippingEl = q('[data-summary-shipping]')!;
  const totalEl = q('[data-summary-total]')!;

  q('[data-checkout-nojs]')?.setAttribute('hidden', '');
  const { persistent } = cartStore();
  if (!persistent) q('[data-storage-note]')?.removeAttribute('hidden');
  form.hidden = false;
  q('[data-summary-actions]')?.removeAttribute('hidden');

  const session = sessionStore();
  const attempts = attemptStore(session);
  const rejected = new Set<string>();
  let submitted = false;
  let sending = false;
  let lastRemoved: { item: CartItem; index: number; name: string } | undefined;
  let removedTimer: number | undefined;

  const fieldInput = (field: ErrorField) => form.querySelector<HTMLInputElement>(`[name="${field === 'country' ? 'zip' : field}"]`);

  function values(): FieldValues {
    return Object.fromEntries(orderFields.map((f) => [f, fieldInput(f)?.value ?? ''])) as FieldValues;
  }

  function setFieldError(field: ErrorField, message: string | undefined) {
    const input = fieldInput(field);
    if (!input) return;
    const wrap = input.closest('.field');
    const id = `${input.id}-err`;
    wrap?.querySelector(`#${id}`)?.remove();
    const hint = input.dataset.hint;
    if (message) {
      const err = el('span', { class: 'err', id });
      err.append(icon(ICON_ALERT), document.createTextNode(message));
      input.insertAdjacentElement('afterend', err);
      input.setAttribute('aria-invalid', 'true');
      input.setAttribute('aria-describedby', [id, hint].filter(Boolean).join(' '));
    } else {
      input.removeAttribute('aria-invalid');
      if (hint) input.setAttribute('aria-describedby', hint);
      else input.removeAttribute('aria-describedby');
    }
  }

  function labelOf(field: ErrorField): string {
    const input = fieldInput(field);
    const label = input ? form.querySelector(`label[for="${input.id}"]`) : null;
    return (label?.firstChild?.textContent ?? field).trim();
  }

  function showFieldErrors(errors: Array<{ field: ErrorField; code: 'invalid_field' | 'country_not_allowed' }>, focus: boolean) {
    for (const field of orderFields) setFieldError(field, undefined);
    for (const e of errors) setFieldError(e.field, fieldErrorText(lang, e.field, e.code));
    const ul = summaryBox.querySelector('ul')!;
    ul.replaceChildren();
    if (errors.length === 0) {
      summaryBox.hidden = true;
      return;
    }
    summaryBox.querySelector('h2')!.textContent = errors.length === 1 ? t.summaryTitleOne : fill(t.summaryTitle, { n: errors.length });
    for (const e of errors) {
      const input = fieldInput(e.field);
      const a = el('a', { href: `#${input?.id ?? ''}` }, `${labelOf(e.field)}: ${fieldErrorText(lang, e.field, e.code)}`);
      a.addEventListener('click', (event) => {
        event.preventDefault();
        input?.focus();
      });
      const li = el('li');
      li.append(a);
      ul.append(li);
    }
    summaryBox.hidden = false;
    if (focus) summaryBox.focus();
  }

  function showAlert(message: TopMessage | undefined) {
    if (!message) {
      alertBox.hidden = true;
      return;
    }
    const texts: Record<TopMessage, [string, string]> = {
      failed: [t.failedTitle, t.failedText],
      rateLimited: [t.rateLimitedTitle, t.rateLimitedText],
      cartInvalid: [t.cartInvalidTitle, t.cartInvalidText],
      offline: [t.offlineTitle, t.offlineText],
    };
    alertBox.querySelector('[data-alert-title]')!.textContent = texts[message][0];
    alertBox.querySelector('[data-alert-text]')!.textContent = texts[message][1];
    alertBox.hidden = false;
    alertBox.focus();
  }

  function lineMessage(state: LineState): string | undefined {
    switch (state) {
      case 'sold-out':
        return t.lineSoldOut;
      case 'hidden':
        return t.lineHidden;
      case 'no-price':
        return t.lineNoPrice;
      case 'rejected':
        return t.lineRejected;
      default:
        return undefined;
    }
  }

  function render() {
    const result = reconcile(readCart(), products, rejected);
    if (settled && result.cart.items.length !== readCart().items.length) writeCart(result.cart);
    const lines = result.lines;
    main.hidden = lines.length === 0;
    empty.hidden = lines.length > 0;
    list.replaceChildren(
      ...lines.map((line, index) => {
        const name = line.product.name[lang];
        const li = el('li', { class: line.state === 'ok' ? 'line' : 'line gone', 'data-line': line.slug });
        const thumb = line.product.image ? el('img', { class: 'thumb', src: line.product.image, alt: '', width: '72', height: '48' }) : el('div', { class: 'thumb' });
        const info = el('div', { class: 'info' });
        info.append(el('div', { class: 'name' }, name));
        const message = lineMessage(line.state);
        if (message) {
          const msg = el('div', { class: 'gone-msg', tabindex: '-1', 'data-line-message': '' });
          msg.append(icon(ICON_ALERT), document.createTextNode(message));
          info.append(msg);
        } else if (line.product.price !== null) {
          info.append(el('div', { class: 'unit' }, fill(t.each, { price: formatChf(line.product.price) })));
        }
        const stepper = el('div', { class: 'stepper', role: 'group', 'aria-label': fill(t.quantityOf, { name }) });
        if (line.state === 'ok') {
          const less = el('button', { type: 'button', 'aria-label': t.less }, '−');
          const out = el('output', {}, String(line.qty));
          const more = el('button', { type: 'button', 'aria-label': t.more }, '+');
          less.disabled = line.qty <= MIN_QUANTITY;
          more.disabled = line.qty >= MAX_QUANTITY;
          less.addEventListener('click', () => change(line.slug, line.qty - 1, 'less'));
          more.addEventListener('click', () => change(line.slug, line.qty + 1, 'more'));
          stepper.append(less, out, more);
        }
        const right = el('div', { class: 'right' });
        right.append(el('div', { class: 'sum' }, line.product.price !== null ? formatChf(line.lineTotal) : ''));
        const remove = el('button', { type: 'button', class: 'btn-text', 'data-remove': '' }, t.remove);
        remove.addEventListener('click', () => removeLine(line.slug, index, name));
        const removeWrap = el('div', { class: 'remove' });
        removeWrap.append(remove);
        right.append(removeWrap);
        li.append(thumb, info, line.state === 'ok' ? stepper : el('div'), right);
        return li;
      }),
    );
    const { count, subtotal, shipping, total } = totals(lines);
    countEl.textContent = count === 1 ? t.partsOne : fill(t.parts, { n: count });
    subtotalEl.textContent = formatChf(subtotal);
    shippingEl.textContent = formatChf(shipping);
    totalEl.textContent = formatChf(total);
    // «Leere Kasse»: without an orderable line neither shipping nor total.
    const anyOrderable = count > 0;
    q('[data-summary-shipping-row]')?.toggleAttribute('hidden', !anyOrderable);
    q('[data-summary-total-row]')?.toggleAttribute('hidden', !anyOrderable);
    const orderable = canOrder(lines);
    blocked.hidden = orderable || lines.length === 0;
    submit.setAttribute('aria-disabled', String(!orderable || sending));
    if (!orderable) submit.setAttribute('aria-describedby', 'checkout-blocked');
    else submit.removeAttribute('aria-describedby');
    return lines;
  }

  function change(slug: string, qty: number, focus: 'less' | 'more') {
    writeCart(setQuantity(readCart(), slug, qty));
    render();
    const line = list.querySelector(`[data-line="${CSS.escape(slug)}"]`);
    const buttons = line?.querySelectorAll<HTMLButtonElement>('.stepper button');
    const target = buttons?.[focus === 'less' ? 0 : 1];
    (target && !target.disabled ? target : buttons?.[focus === 'less' ? 1 : 0])?.focus();
  }

  function removeLine(slug: string, index: number, name: string) {
    const cart = readCart();
    const item = cart.items.find((i) => i.slug === slug);
    if (!item) return;
    lastRemoved = { item, index: cart.items.indexOf(item), name };
    rejected.delete(slug);
    writeCart(removeItem(cart, slug));
    render();
    removedStatus.replaceChildren(document.createTextNode(`${fill(t.removed, { name })} `));
    const undo = el('button', { type: 'button', class: 'btn-text' }, t.undo);
    undo.addEventListener('click', () => {
      if (!lastRemoved) return;
      writeCart(insertItem(readCart(), lastRemoved.item, lastRemoved.index));
      lastRemoved = undefined;
      removedStatus.replaceChildren();
      render();
    });
    removedStatus.append(undo);
    window.clearTimeout(removedTimer);
    removedTimer = window.setTimeout(() => {
      removedStatus.replaceChildren();
      lastRemoved = undefined;
    }, 5000);
    const next = list.querySelectorAll<HTMLElement>('[data-remove]')[Math.min(index, list.children.length - 1)];
    (next ?? (main.hidden ? empty.querySelector<HTMLElement>('a') : null))?.focus();
  }

  function setSending(on: boolean) {
    sending = on;
    submit.setAttribute('aria-disabled', String(on));
    spinner.hidden = !on;
    submitLabel.textContent = on ? t.sending : t.placeOrder;
    if (!on) render();
  }

  // Validation on leaving a field after the first submit (EXPERIENCE «Eingabefeld»).
  form.addEventListener('focusout', (event) => {
    if (!submitted) return;
    const target = event.target as HTMLInputElement | null;
    if (!target?.name || !(orderFields as readonly string[]).includes(target.name)) return;
    const errors = fieldErrors(values());
    const own = errors.find((e) => e.field === target.name);
    setFieldError(target.name as OrderField, own ? fieldErrorText(lang, own.field, own.code) : undefined);
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (sending) return;
    submitted = true;
    const lines = render();
    if (!canOrder(lines)) {
      list.querySelector<HTMLElement>('[data-line-message]')?.focus();
      return;
    }
    showAlert(undefined);
    const errors = fieldErrors(values());
    showFieldErrors(errors, true);
    if (errors.length > 0) return;
    if (navigator.onLine === false) {
      showAlert('offline');
      return;
    }

    const cart = readCart();
    const website = form.querySelector<HTMLInputElement>('[name="website"]')?.value ?? '';
    const bodyText = JSON.stringify(orderBody(values(), cart, lang, website));
    const attempt = attemptFor(parseAttempt(attempts.getItem(ATTEMPT_KEY)), bodyText, newKey);
    attempts.setItem(ATTEMPT_KEY, JSON.stringify(attempt));
    const cartTotal = totals(lines).total;

    setSending(true);
    let outcome: Outcome;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), ORDER_TIMEOUT_MS);
    try {
      const response = await fetch(ORDERS_API, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'Idempotency-Key': attempt.key },
        body: attempt.body,
        signal: controller.signal,
      });
      let json: unknown = null;
      try {
        json = await response.json();
      } catch {
        json = null;
      }
      outcome = interpretResponse(response.status, json);
    } catch {
      outcome = { kind: 'top', message: 'failed' };
    } finally {
      window.clearTimeout(timer);
    }

    if (outcome.kind === 'success') {
      const stored: StoredConfirmation = { order: outcome.order, email: values().email.trim(), cartTotal };
      session?.setItem(CONFIRMATION_KEY, JSON.stringify(stored));
      attempts.removeItem(ATTEMPT_KEY);
      writeCart({ v: 1, items: [] });
      window.location.assign(confirmationPath(lang));
      return;
    }
    setSending(false);
    if (outcome.kind === 'fields') {
      showFieldErrors(outcome.errors, true);
    } else if (outcome.kind === 'lines') {
      for (const slug of outcome.slugs) rejected.add(slug);
      render();
      list.querySelector<HTMLElement>('[data-line-message]')?.focus();
    } else {
      if (outcome.resetAttempt) attempts.removeItem(ATTEMPT_KEY);
      showAlert(outcome.message);
    }
  });

  // aria-disabled (not disabled) keeps the button focusable: a click while sending is ignored by the
  // submit handler, a click while a line is not orderable moves the focus to that line.
  window.addEventListener('storage', () => render());
  render();
  if (cartCount(readCart()) === 0) {
    main.hidden = true;
    empty.hidden = false;
  }
  // Story 2.4 «Kasse aktuell»: prices and status as saved in the admin; sold out → «Ausverkauft, nicht mehr
  // bestellbar.», hidden → «Nicht mehr im Shop.», deleted → removed silently. On error the build data stays.
  void loadLiveCatalog().then((catalog) => {
    if (!catalog) return;
    // Story 2.5 «Bestellbar neu»: products created after the build come from the live catalogue as well.
    products = catalogClientProducts(catalog, products);
    settled = true;
    if (!sending) render();
  });
}
