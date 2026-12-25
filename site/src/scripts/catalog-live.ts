// Live catalogue on the static shop pages (Story 2.4, AD-35, E04-REQ-66/77): catalogue, product pages and
// the Windsports teasers load /data/shop/products.json (no-cache, 5 s timeout, parsePublicCatalog) and
// overlay price, status, name, short text and description of the products built into the page. A product
// that is no longer listed disappears from catalogue and teasers; its product page shows «nicht mehr
// erhältlich» and blocks «In den Warenkorb». On any error the built state stays (nothing changes).
// Catalogue texts are set only via textContent and attributes, never as HTML.
// Pure functions first (tested in site/test/catalog-live.test.ts), DOM code below; nothing runs on import.
import { CATALOG_PATH, formatChf, isOrderable, parsePublicCatalog, type PublicCatalog, type PublicProduct } from '../../../shared/src/products.ts';
import { isLang, type Lang } from '../i18n';

export const LIVE_TIMEOUT_MS = 5_000;

type Fetch = (input: string, init?: RequestInit) => Promise<Pick<Response, 'ok' | 'json'>>;

/** Reads and checks the live catalogue; undefined on any error, timeout or an invalid file. */
export async function fetchLiveCatalog(fetchImpl: Fetch = (input, init) => fetch(input, init), timeoutMs = LIVE_TIMEOUT_MS): Promise<PublicCatalog | undefined> {
  try {
    const response = await fetchImpl(CATALOG_PATH, { cache: 'no-cache', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) return undefined;
    return parsePublicCatalog(await response.json());
  } catch {
    return undefined;
  }
}

let pending: Promise<PublicCatalog | undefined> | undefined;

/** One request per page, shared by catalogue, product page, teasers and checkout. */
export function loadLiveCatalog(): Promise<PublicCatalog | undefined> {
  pending ??= fetchLiveCatalog();
  return pending;
}

/** The price text of the shop: «CHF 42.50», or empty without price (Story 2.4 deviation 2). */
export function priceText(price: number | null): string {
  return price === null ? '' : formatChf(price);
}

/** Built slugs in the live order; slugs that are no longer listed drop out. */
export function liveOrder(catalog: PublicCatalog, slugs: readonly string[]): string[] {
  const position = new Map(catalog.products.map((p, i) => [p.slug, i]));
  return slugs.filter((s) => position.has(s)).sort((a, b) => position.get(a)! - position.get(b)!);
}

/** What a product page shows for a live product (undefined = no longer listed). */
export function pageState(product: PublicProduct | undefined) {
  if (!product) return { notFound: true, soldOut: false, orderable: false, delivery: false };
  return { notFound: false, soldOut: product.status === 'sold-out', orderable: isOrderable(product), delivery: product.status !== 'sold-out' };
}

// --- DOM ---------------------------------------------------------------------------------------

function setText(root: ParentNode, selector: string, text: string): void {
  root.querySelectorAll<HTMLElement>(selector).forEach((node) => {
    if (node.textContent !== text) node.textContent = text;
  });
}

function show(root: ParentNode, selector: string, visible: boolean): void {
  root.querySelectorAll<HTMLElement>(selector).forEach((node) => {
    node.hidden = !visible;
  });
}

/** Name, short text and price of a card or teaser, and the «Ausverkauft» label. */
function applyCommon(root: HTMLElement, product: PublicProduct, lang: Lang): void {
  setText(root, '[data-live-name]', product.name[lang]);
  setText(root, '[data-live-short]', product.short[lang]);
  setText(root, '[data-price-amount]', priceText(product.price));
  show(root, '[data-sold-out]', product.status === 'sold-out');
  root.dataset.productStatus = product.status;
}

/** Paragraphs of the description, each as text. */
function setDescription(root: ParentNode, paragraphs: readonly string[]): void {
  const box = root.querySelector<HTMLElement>('[data-live-description]');
  if (!box) return;
  const current = [...box.querySelectorAll('p')].map((p) => p.textContent);
  if (current.length === paragraphs.length && current.every((t, i) => t === paragraphs[i])) return;
  box.replaceChildren(
    ...paragraphs.map((text) => {
      const p = document.createElement('p');
      p.textContent = text;
      return p;
    }),
  );
}

export function applyProductPage(root: HTMLElement, product: PublicProduct | undefined, lang: Lang): void {
  const state = pageState(product);
  // E04-REQ-77: no longer listed → «nicht mehr erhältlich», buying blocked.
  show(root, '[data-not-found]', state.notFound);
  show(root, '[data-buy-action]', state.orderable);
  show(root, '[data-sold-out-ask]', state.soldOut);
  // INV-2, E04-REQ-59: delivery promise on every live page except sold out.
  show(root, '[data-delivery-promise]', state.delivery);
  if (!product) {
    show(root, '[data-sold-out]', false);
    root.dataset.productStatus = 'unavailable';
    return;
  }
  applyCommon(root, product, lang);
  setDescription(root, product.description[lang]);
}

export function applyCatalog(list: HTMLElement, catalog: PublicCatalog, lang: Lang): void {
  const cards = [...list.querySelectorAll<HTMLElement>('[data-product-card]')];
  const bySlug = new Map(catalog.products.map((p) => [p.slug, p]));
  for (const card of cards) {
    const product = bySlug.get(card.dataset.productCard ?? '');
    if (product) applyCommon(card, product, lang);
    else card.remove();
  }
  const order = liveOrder(catalog, cards.map((c) => c.dataset.productCard ?? ''));
  const empty = list.querySelector<HTMLElement>('[data-shop-empty]');
  for (const slug of order) {
    const card = cards.find((c) => c.dataset.productCard === slug);
    if (card) list.insertBefore(card, empty);
  }
  if (empty) empty.hidden = order.length > 0;
}

export function applyTeasers(catalog: PublicCatalog, lang: Lang, root: ParentNode = document): void {
  const bySlug = new Map(catalog.products.map((p) => [p.slug, p]));
  root.querySelectorAll<HTMLElement>('[data-product-teaser]').forEach((teaser) => {
    const product = bySlug.get(teaser.dataset.productTeaser ?? '');
    if (product) {
      applyCommon(teaser, product, lang);
      teaser.classList.toggle('sold', product.status === 'sold-out');
    } else {
      (teaser.closest('li') ?? teaser).remove();
    }
  });
  // A band without teasers goes away entirely (heading and frame too, EXPERIENCE T4).
  root.querySelectorAll<HTMLElement>('[data-shop-band]').forEach((band) => {
    if (!band.querySelector('[data-product-teaser]')) (band.closest<HTMLElement>('[data-shop-band-wrap]') ?? band).remove();
    else band.querySelector('.teasers')?.classList.toggle('single', band.querySelectorAll('[data-product-teaser]').length === 1);
  });
}

function pageLang(): Lang {
  const lang = document.documentElement.lang;
  return isLang(lang) ? lang : 'de';
}

let started = false;

/** Overlays every shop element on the page once the live catalogue is there. */
export function initCatalogLive(): void {
  if (started) return;
  started = true;
  const page = document.querySelector<HTMLElement>('[data-product-page]');
  const list = document.querySelector<HTMLElement>('[data-product-list]');
  const teasers = document.querySelector('[data-product-teaser]');
  if (!page && !list && !teasers) return;
  void loadLiveCatalog().then((catalog) => {
    if (!catalog) return;
    const lang = pageLang();
    if (page) applyProductPage(page, catalog.products.find((p) => p.slug === page.dataset.productPage), lang);
    if (list) applyCatalog(list, catalog, lang);
    if (teasers) applyTeasers(catalog, lang);
  });
}
