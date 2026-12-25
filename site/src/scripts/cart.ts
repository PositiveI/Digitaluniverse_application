// Cart in the browser (E04-REQ-08, E04-REQ-50): { v: 1, items: [{ slug, qty }] } under «du-cart» in
// localStorage, never in a cookie (AD-12), without prices (they come from the build data and the API).
// Pure functions first (tested in site/test/cart.test.ts), DOM code below; nothing runs on import.
import { MAX_QUANTITY, MIN_QUANTITY } from '../../../shared/src/order-input.ts';
import { CART_KEY, checkoutUi, fill } from '../checkout';
import { isLang, type Lang } from '../i18n';

export interface CartItem {
  readonly slug: string;
  readonly qty: number;
}

export interface Cart {
  readonly v: 1;
  readonly items: readonly CartItem[];
}

export const emptyCart = (): Cart => ({ v: 1, items: [] });

const clamp = (qty: number) => Math.min(MAX_QUANTITY, Math.max(MIN_QUANTITY, Math.trunc(qty)));

/** Reads a stored cart; anything broken is dropped, quantities are kept within 1..5, each slug once. */
export function parseCart(text: string | null | undefined): Cart {
  if (!text) return emptyCart();
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return emptyCart();
  }
  if (typeof data !== 'object' || data === null || (data as { v?: unknown }).v !== 1) return emptyCart();
  const raw = (data as { items?: unknown }).items;
  if (!Array.isArray(raw)) return emptyCart();
  const items: CartItem[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue;
    const { slug, qty } = entry as { slug?: unknown; qty?: unknown };
    if (typeof slug !== 'string' || slug === '' || typeof qty !== 'number' || !Number.isFinite(qty) || qty < MIN_QUANTITY) continue;
    if (items.some((i) => i.slug === slug)) continue;
    items.push({ slug, qty: clamp(qty) });
  }
  return { v: 1, items };
}

export function serializeCart(cart: Cart): string {
  return JSON.stringify({ v: 1, items: cart.items.map(({ slug, qty }) => ({ slug, qty })) });
}

/** Sum of all quantities (number on the cart link). */
export function cartCount(cart: Cart): number {
  return cart.items.reduce((sum, item) => sum + item.qty, 0);
}

export function quantityOf(cart: Cart, slug: string): number {
  return cart.items.find((i) => i.slug === slug)?.qty ?? 0;
}

/** «In den Warenkorb»: one more piece, at most 5 (E04-REQ-08, E04-REQ-50). */
export function addOne(cart: Cart, slug: string): Cart {
  const current = quantityOf(cart, slug);
  if (current >= MAX_QUANTITY) return cart;
  if (current === 0) return { v: 1, items: [...cart.items, { slug, qty: 1 }] };
  return { v: 1, items: cart.items.map((i) => (i.slug === slug ? { slug, qty: current + 1 } : i)) };
}

/** Stepper in the checkout: 1..5 (E04-REQ-09, E04-REQ-50). */
export function setQuantity(cart: Cart, slug: string, qty: number): Cart {
  return { v: 1, items: cart.items.map((i) => (i.slug === slug ? { slug, qty: clamp(qty) } : i)) };
}

export function removeItem(cart: Cart, slug: string): Cart {
  return { v: 1, items: cart.items.filter((i) => i.slug !== slug) };
}

/** Puts a removed line back at its place («Rückgängig»). */
export function insertItem(cart: Cart, item: CartItem, index: number): Cart {
  if (cart.items.some((i) => i.slug === item.slug)) return cart;
  const items = [...cart.items];
  items.splice(Math.max(0, Math.min(index, items.length)), 0, { slug: item.slug, qty: clamp(item.qty) });
  return { v: 1, items };
}

/** Label of the cart link: «Warenkorb, 3 Teile» (EXPERIENCE «Warenkorb-Link»). */
export function cartLinkLabel(lang: Lang, count: number): string {
  const t = checkoutUi[lang];
  if (count === 0) return t.cartLabelEmpty;
  return count === 1 ? t.cartLabelOne : fill(t.cartLabel, { n: count });
}

// --- Storage -------------------------------------------------------------------------------------

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function memoryStore(): KeyValueStore {
  const data = new Map<string, string>();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
  };
}

/** A working Storage, or a store in page memory when the browser blocks it («Speicher gesperrt»). */
export function openStore(get: () => Storage | undefined): { store: KeyValueStore; persistent: boolean } {
  try {
    const storage = get();
    if (!storage) throw new Error('no storage');
    const probe = '__du_probe__';
    storage.setItem(probe, probe);
    storage.removeItem(probe);
    return { store: storage, persistent: true };
  } catch {
    return { store: memoryStore(), persistent: false };
  }
}

export function loadCart(store: KeyValueStore): Cart {
  try {
    return parseCart(store.getItem(CART_KEY));
  } catch {
    return emptyCart();
  }
}

export function saveCart(store: KeyValueStore, cart: Cart): void {
  try {
    if (cart.items.length === 0) store.removeItem(CART_KEY);
    else store.setItem(CART_KEY, serializeCart(cart));
  } catch {
    // Quota or blocked storage: the cart stays in page memory for this page.
  }
}

// --- DOM --------------------------------------------------------------------------------------------

/** Event on window after the cart changed on this page (the storage event covers other tabs). */
export const CART_CHANGE = 'du-cart-change';

let localStore: { store: KeyValueStore; persistent: boolean } | undefined;

/** localStorage of the page, opened once and shared by all shop scripts on the page. */
export function cartStore(): { store: KeyValueStore; persistent: boolean } {
  localStore ??= openStore(() => window.localStorage);
  return localStore;
}

export function writeCart(cart: Cart): void {
  saveCart(cartStore().store, cart);
  window.dispatchEvent(new CustomEvent(CART_CHANGE));
}

export function readCart(): Cart {
  return loadCart(cartStore().store);
}

function pageLang(): Lang {
  const lang = document.documentElement.lang;
  return isLang(lang) ? lang : 'de';
}

/** Cart links in the header: count, label; updated on changes here and in other tabs. */
export function initCartLinks(): void {
  const update = () => {
    const count = cartCount(readCart());
    const lang = pageLang();
    document.querySelectorAll<HTMLElement>('[data-cart-link]').forEach((link) => {
      const badge = link.querySelector<HTMLElement>('[data-cart-count]');
      if (badge) {
        badge.textContent = count > 0 ? String(count) : '';
        badge.hidden = count === 0;
      }
      link.setAttribute('aria-label', cartLinkLabel(lang, count));
    });
  };
  update();
  window.addEventListener(CART_CHANGE, update);
  window.addEventListener('storage', (event) => {
    if (event.key === null || event.key === CART_KEY) update();
  });
}

/**
 * Button «In den Warenkorb» on the product page (only for orderable products). Idempotent per box (data-cart-ready):
 * Story 2.5, the detail route calls it again once it knows the slug; a box without slug stays free until then.
 */
export function initAddToCart(): void {
  const lang = pageLang();
  const t = checkoutUi[lang];
  document.querySelectorAll<HTMLElement>('[data-add-to-cart]').forEach((box) => {
    if (box.dataset.cartReady !== undefined) return;
    const slug = box.dataset.slug ?? '';
    const button = box.querySelector<HTMLButtonElement>('button[data-add]');
    const status = box.querySelector<HTMLElement>('[data-cart-status]');
    const count = box.querySelector<HTMLElement>('[data-cart-status-text]');
    box.querySelector<HTMLElement>('[data-nojs]')?.setAttribute('hidden', '');
    if (!button || !slug) return;
    box.dataset.cartReady = '';
    button.hidden = false;

    const render = (announce: boolean) => {
      const qty = quantityOf(readCart(), slug);
      const full = qty >= MAX_QUANTITY;
      button.disabled = full;
      button.textContent = full ? t.maxInCart : t.addToCart;
      if (status && count) {
        status.hidden = qty === 0;
        if (qty > 0 && (announce || count.textContent === '')) count.textContent = fill(t.inCart, { n: qty });
        if (qty === 0) count.textContent = '';
      }
    };
    render(false);
    button.addEventListener('click', () => {
      writeCart(addOne(readCart(), slug));
      render(true);
    });
    window.addEventListener('storage', (event) => {
      if (event.key === null || event.key === CART_KEY) render(true);
    });
  });
}
