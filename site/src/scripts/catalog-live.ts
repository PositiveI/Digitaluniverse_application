// Live catalogue on the static shop pages (Story 2.4, AD-35, E04-REQ-66/77): catalogue, product pages and
// the Windsports teasers load /data/shop/products.json (no-cache, 5 s timeout, parsePublicCatalog) and
// overlay price, status, name, short text and description of the products built into the page. A product
// that is no longer listed disappears from catalogue and teasers; its product page shows «nicht mehr
// erhältlich» and blocks «In den Warenkorb». On any error the built state stays (nothing changes).
// Story 2.5 (E04-REQ-82, E04-REQ-85/86): images are overlaid as well (main image of cards and teasers, the image
// list of the product page); a listed product without a static page gets a card or teaser cloned from a
// <template> with a link to the detail route /de/shop/artikel/?id=<slug> (noindex), which renders it here
// (initDetailRoute); the 404 page sends /<lang>/shop/<slug>/ of such a product there (initNotFoundRedirect).
// Story 2.6 (E04-REQ-92, -108): the shipping note «zzgl. Versand CHF x.xx» of every price follows the live
// shipping of the product (data-price-shipping), also on cards and teasers made from a template.
// Artikelgruppen: the shop start overlays the group tiles (texts, image, order; tiles of new groups from a <template>
// with a link to the live route /<lang>/shop/gruppe|group/?id=<slug>), a group page its texts, image and product cards
// (the products whose live groups name it), the live route renders a group without a static page (initGroupRoute),
// the 404 page sends /<lang>/shop/<slug>/ of such a group there, and a product page relinks its group line. A live
// catalogue without groups (published before them) leaves the groups as built and counts products in outdoor.
// Catalogue data is set only via textContent, setAttribute and createElement / template clones, never as HTML.
// Pure functions first (tested in site/test/catalog-live.test.ts), DOM code below; nothing runs on import.
import { CATALOG_PATH, formatChf, isOrderable, parsePublicCatalog, slugProblem, type PublicCatalog, type PublicGroup, type PublicImage, type PublicProduct } from '../../../shared/src/products.ts';
import { isLang, ui, type Lang } from '../i18n';
import { detailPath, groupLivePath, imageSrcset, shippingNote, shopPath } from '../shop-paths';
import { initAddToCart } from './cart';

export { detailPath, groupLivePath, shippingNote };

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

/** Story 2.5: listed products of the live catalogue that have no card on the page yet, in catalogue order. */
export function missingCards(catalog: PublicCatalog, existing: readonly string[]): PublicProduct[] {
  const have = new Set(existing);
  return catalog.products.filter((p) => !have.has(p.slug));
}

/**
 * Story 2.5: the teasers a band shows, in the order of TEASER_SLUGS (passed as `slugs`): every slug that is listed
 * live and has an image; `create` when the page has no teaser for it yet (it was not listed at build time).
 */
export function teaserPlan(catalog: PublicCatalog, slugs: readonly string[], existing: readonly string[]) {
  const bySlug = new Map(catalog.products.map((p) => [p.slug, p]));
  return slugs.flatMap((slug) => {
    const product = bySlug.get(slug);
    return product && product.images[0] ? [{ slug, product, create: !existing.includes(slug) }] : [];
  });
}

/** Link of a teaser made in the browser: the detail route plus the src of the band (E02-REQ-17). */
export function teaserHref(lang: Lang, slug: string, src: string | undefined): string {
  return detailPath(lang, slug) + (src ? `&src=${encodeURIComponent(src)}` : '');
}

export type DetailState =
  | { readonly kind: 'gone' }
  | { readonly kind: 'redirect'; readonly to: string }
  | { readonly kind: 'error'; readonly slug: string }
  | { readonly kind: 'show'; readonly product: PublicProduct };

/**
 * Story 2.5: what the detail route /<lang>/shop/artikel/?id=<slug> does. No or an invalid id: «nicht mehr
 * erhältlich»; a slug with a static page: on to it (also when the catalogue fails, the static page has the built
 * state); catalogue not loadable: «lässt sich gerade nicht laden»; listed: render it; hidden or unknown: gone.
 * `catalog` is undefined when it could not be loaded; pass 'pending' before it is asked.
 */
export function detailState(lang: Lang, id: string | null, built: readonly string[], catalog: PublicCatalog | undefined | 'pending'): DetailState | undefined {
  if (!id || slugProblem(id) !== undefined) return { kind: 'gone' };
  if (built.includes(id)) return { kind: 'redirect', to: shopPath(lang, id) };
  if (catalog === 'pending') return undefined;
  if (!catalog) return { kind: 'error', slug: id };
  const product = catalog.products.find((p) => p.slug === id);
  return product ? { kind: 'show', product } : { kind: 'gone' };
}

/**
 * Story 2.5, E04-REQ-82: the target of the 404 page for /<lang>/shop/<slug>/ of a listed product without a static
 * page (the URL then shows ?id=). Only that path form, a valid slug that is not reserved, and listed live; else
 * undefined (the page «nicht gefunden» stays). Artikelgruppen: a visible live group goes to the group live route.
 */
export function notFoundTarget(pathname: string, catalog: PublicCatalog | undefined): string | undefined {
  const slug = notFoundSlug(pathname);
  if (!slug || !catalog) return undefined;
  const lang = /^\/(de|en)\//.exec(pathname)![1] as Lang;
  if (catalog.products.some((p) => p.slug === slug)) return detailPath(lang, slug);
  return catalog.groups?.some((g) => g.slug === slug) ? groupLivePath(lang, slug) : undefined;
}

// --- Artikelgruppen (pure) ---------------------------------------------------------------------------------

/** Listed live products of a group, in catalogue order. */
export function groupMembers(catalog: PublicCatalog, slug: string): PublicProduct[] {
  return catalog.products.filter((p) => p.groups.includes(slug));
}

/** Link of a group: its static page when the build made one, else the live route. */
export function groupHref(lang: Lang, slug: string, built: readonly string[]): string {
  return built.includes(slug) ? shopPath(lang, slug) : groupLivePath(lang, slug);
}

/** Live groups that have no tile on the page yet, in group order. */
export function missingTiles(groups: readonly PublicGroup[], existing: readonly string[]): PublicGroup[] {
  const have = new Set(existing);
  return groups.filter((g) => !have.has(g.slug));
}

export type GroupRouteState =
  | { readonly kind: 'gone' }
  | { readonly kind: 'redirect'; readonly to: string }
  | { readonly kind: 'error'; readonly slug: string }
  | { readonly kind: 'show'; readonly group: PublicGroup; readonly products: PublicProduct[] };

/**
 * What the live route /<lang>/shop/gruppe/?id=<slug> does (like detailState): no or an invalid id: gone; a group with
 * a static page: on to it; catalogue not loadable: error; a visible live group: show it with its products; else gone.
 */
export function groupRouteState(lang: Lang, id: string | null, built: readonly string[], catalog: PublicCatalog | undefined | 'pending'): GroupRouteState | undefined {
  if (!id || slugProblem(id) !== undefined) return { kind: 'gone' };
  if (built.includes(id)) return { kind: 'redirect', to: shopPath(lang, id) };
  if (catalog === 'pending') return undefined;
  if (!catalog) return { kind: 'error', slug: id };
  const group = catalog.groups?.find((g) => g.slug === id);
  return group ? { kind: 'show', group, products: groupMembers(catalog, id) } : { kind: 'gone' };
}

/** Title and meta description of a group: SEO texts when set, else name and short text. */
export function groupTitle(group: PublicGroup, lang: Lang): string {
  return group.seoTitle[lang].trim() || group.name[lang];
}

/** The product slug of a shop path /<lang>/shop/<slug>/ (valid, not reserved), else undefined. */
export function notFoundSlug(pathname: string): string | undefined {
  const match = /^\/(de|en)\/shop\/([^/]+)\/?$/.exec(pathname);
  if (!match) return undefined;
  const slug = match[2];
  return slugProblem(slug) === undefined ? slug : undefined;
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

function setAttr(node: Element, name: string, value: string | undefined): void {
  if (value === undefined) node.removeAttribute(name);
  else if (node.getAttribute(name) !== value) node.setAttribute(name, value);
}

/**
 * Main image of a card or teaser (Story 2.5, E04-REQ-85/86): the first live image with its size and the alt text
 * of the page language; teasers pass alt '' (the name is in the link) and the small variant.
 */
function setMainImage(root: ParentNode, image: PublicImage | undefined, options: { alt: string | undefined; small: boolean }): void {
  const img = root.querySelector<HTMLImageElement>('img[data-live-image]');
  if (!img || !image) return;
  setAttr(img, 'src', options.small ? image.srcSmall : image.src);
  setAttr(img, 'srcset', options.small ? undefined : imageSrcset(image));
  setAttr(img, 'width', String(image.width));
  setAttr(img, 'height', String(image.height));
  setAttr(img, 'alt', options.alt ?? '');
}

/**
 * Name, short text, price with shipping note, «Ausverkauft» and main image of a card or teaser (built or cloned
 * from a template).
 */
function applyCommon(root: HTMLElement, product: PublicProduct, lang: Lang, image: 'card' | 'teaser' | 'none' = 'none'): void {
  setText(root, '[data-live-name]', product.name[lang]);
  setText(root, '[data-live-short]', product.short[lang]);
  setText(root, '[data-price-amount]', priceText(product.price));
  const note = shippingNote(lang, product.price, product.shipping);
  setText(root, '[data-price-shipping]', note);
  show(root, '[data-price-shipping]', note !== '');
  show(root, '[data-sold-out]', product.status === 'sold-out');
  root.dataset.productStatus = product.status;
  if (image !== 'none') {
    const first = product.images[0];
    setMainImage(root, first, { alt: image === 'teaser' ? '' : first?.alt[lang], small: image === 'teaser' });
  }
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

/** The image list of the product page (Story 2.5): rebuilt when ids, order, size or alt texts differ. */
function setImages(root: ParentNode, images: readonly PublicImage[], lang: Lang): void {
  const box = root.querySelector<HTMLElement>('[data-live-images]');
  if (!box) return;
  const current = [...box.querySelectorAll('img')];
  const same =
    current.length === images.length &&
    images.every((image, i) => {
      const img = current[i];
      const src = i === 0 ? image.src : image.srcSmall;
      return img.getAttribute('src') === src && img.getAttribute('alt') === image.alt[lang] && img.getAttribute('width') === String(image.width);
    });
  if (same) return;
  box.replaceChildren(
    ...images.map((image, i) => {
      const img = document.createElement('img');
      img.className = i === 0 ? 'photo first' : 'photo';
      if (i === 0) img.setAttribute('data-live-image', '');
      img.setAttribute('src', i === 0 ? image.src : image.srcSmall);
      const srcset = imageSrcset(image);
      if (srcset) img.setAttribute('srcset', srcset);
      img.setAttribute('sizes', i === 0 ? '(min-width: 900px) 45vw, 90vw' : '(min-width: 900px) 22vw, 45vw');
      img.setAttribute('width', String(image.width));
      img.setAttribute('height', String(image.height));
      img.setAttribute('alt', image.alt[lang]);
      img.setAttribute('loading', i === 0 ? 'eager' : 'lazy');
      img.setAttribute('decoding', 'async');
      return img;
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
  setImages(root, product.images, lang);
}

/** A clone of the first element of a <template>; undefined without template. */
function cloneTemplate(template: HTMLTemplateElement | null): HTMLElement | undefined {
  const first = template?.content.firstElementChild;
  return first ? (first.cloneNode(true) as HTMLElement) : undefined;
}

export function applyCatalog(list: HTMLElement, catalog: PublicCatalog, lang: Lang, template: HTMLTemplateElement | null = document.querySelector('template[data-product-card-template]')): void {
  const cards = [...list.querySelectorAll<HTMLElement>('[data-product-card]')];
  const bySlug = new Map(catalog.products.map((p) => [p.slug, p]));
  for (const card of cards) {
    const product = bySlug.get(card.dataset.productCard ?? '');
    if (product) applyCommon(card, product, lang, 'card');
    else card.remove();
  }
  const live = cards.filter((c) => c.isConnected);
  // Story 2.5: a card for every listed product without one (no static page): link to the detail route.
  for (const product of missingCards(catalog, live.map((c) => c.dataset.productCard ?? ''))) {
    const card = cloneTemplate(template);
    if (!card) break;
    card.setAttribute('href', detailPath(lang, product.slug));
    card.dataset.productCard = product.slug;
    applyCommon(card, product, lang, 'card');
    live.push(card);
  }
  const order = liveOrder(catalog, live.map((c) => c.dataset.productCard ?? ''));
  const empty = list.querySelector<HTMLElement>('[data-shop-empty]');
  for (const slug of order) {
    const card = live.find((c) => c.dataset.productCard === slug);
    if (card) list.insertBefore(card, empty);
  }
  if (empty) empty.hidden = order.length > 0;
}

function readJson<T>(text: string | null | undefined, fallback: T): T {
  try {
    return text ? (JSON.parse(text) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function applyTeasers(catalog: PublicCatalog, lang: Lang, root: ParentNode = document): void {
  const bySlug = new Map(catalog.products.map((p) => [p.slug, p]));
  root.querySelectorAll<HTMLElement>('[data-shop-band]').forEach((band) => {
    const wrap = band.closest<HTMLElement>('[data-shop-band-wrap]') ?? band;
    const listEl = band.querySelector<HTMLElement>('.teasers');
    const slugs = readJson<string[]>(band.dataset.teaserSlugs, []);
    const items = new Map<string, HTMLElement>();
    band.querySelectorAll<HTMLElement>('[data-product-teaser]').forEach((teaser) => {
      const slug = teaser.dataset.productTeaser ?? '';
      const item = teaser.closest('li') ?? teaser;
      if (bySlug.get(slug)?.images[0] && (slugs.length === 0 || slugs.includes(slug))) items.set(slug, item);
      else item.remove();
    });
    const order = slugs.length > 0 ? slugs : [...items.keys()];
    const plan = teaserPlan(catalog, order, [...items.keys()]);
    const template = band.querySelector<HTMLTemplateElement>('template[data-product-teaser-template]');
    for (const entry of plan) {
      let item = items.get(entry.slug);
      if (!item) {
        // Story 2.5: listed after the build (no static page): teaser from the template, link to the detail route.
        const clone = cloneTemplate(template);
        const teaser = clone?.matches('[data-product-teaser]') ? clone : clone?.querySelector<HTMLElement>('[data-product-teaser]');
        if (!clone || !teaser) continue;
        teaser.setAttribute('href', teaserHref(lang, entry.slug, band.dataset.teaserSrc));
        teaser.dataset.productTeaser = entry.slug;
        item = clone;
        items.set(entry.slug, item);
      }
      const teaser = item.matches('[data-product-teaser]') ? item : item.querySelector<HTMLElement>('[data-product-teaser]')!;
      applyCommon(teaser, entry.product, lang, 'teaser');
      teaser.classList.toggle('sold', entry.product.status === 'sold-out');
      listEl?.appendChild(item);
    }
    // A band without teasers is hidden entirely (heading and frame too, EXPERIENCE T4).
    wrap.hidden = plan.length === 0;
    listEl?.classList.toggle('single', plan.length === 1);
  });
}

// --- Artikelgruppen (DOM) ----------------------------------------------------------------------------------

/** Main image of a tile or group page: the live image, or (none) the image hidden and the fallback shown. */
function setGroupImage(root: ParentNode, image: PublicImage | null, lang: Lang): void {
  const img = root.querySelector<HTMLImageElement>('img[data-live-group-image]');
  const fallback = root.querySelector<HTMLElement>('[data-group-fallback]');
  if (img) {
    if (image) {
      setAttr(img, 'src', image.src);
      setAttr(img, 'srcset', imageSrcset(image));
      setAttr(img, 'width', String(image.width));
      setAttr(img, 'height', String(image.height));
      setAttr(img, 'alt', image.alt[lang]);
    }
    img.hidden = !image;
  }
  if (fallback) fallback.hidden = !!image;
}

/** Name, short text and image of a group tile. */
function applyTile(tile: HTMLElement, group: PublicGroup, lang: Lang): void {
  setText(tile, '[data-live-group-name]', group.name[lang]);
  setText(tile, '[data-live-group-short]', group.short[lang]);
  setGroupImage(tile, group.image, lang);
}

/**
 * Shop start: overlays the built tiles, removes those of groups no longer visible, adds tiles of new groups (template,
 * live route link) and puts them in the live order. A catalogue without groups leaves the tiles as built.
 */
export function applyGroupTiles(list: HTMLElement, catalog: PublicCatalog, lang: Lang, template: HTMLTemplateElement | null = document.querySelector('template[data-group-tile-template]')): void {
  const groups = catalog.groups;
  if (!groups) return;
  const bySlug = new Map(groups.map((g) => [g.slug, g]));
  const tiles = [...list.querySelectorAll<HTMLElement>('[data-group-tile]')];
  for (const tile of tiles) {
    const group = bySlug.get(tile.dataset.groupTile ?? '');
    if (group) applyTile(tile, group, lang);
    else tile.remove();
  }
  const live = tiles.filter((t) => t.isConnected);
  for (const group of missingTiles(groups, live.map((t) => t.dataset.groupTile ?? ''))) {
    const tile = cloneTemplate(template);
    if (!tile) break;
    tile.setAttribute('href', groupLivePath(lang, group.slug));
    tile.dataset.groupTile = group.slug;
    applyTile(tile, group, lang);
    live.push(tile);
  }
  const empty = list.querySelector<HTMLElement>('[data-shop-empty]');
  for (const group of groups) {
    const tile = live.find((t) => t.dataset.groupTile === group.slug);
    if (tile) list.insertBefore(tile, empty);
  }
  if (empty) empty.hidden = groups.length > 0;
}

/** Name (breadcrumb and heading), description and image of a group page. */
function applyGroupHead(page: HTMLElement, group: PublicGroup, lang: Lang): void {
  setText(page, '[data-live-group-name]', group.name[lang]);
  const box = page.querySelector<HTMLElement>('[data-live-group-description]');
  if (box) {
    const paragraphs = group.description[lang];
    box.replaceChildren(
      ...paragraphs.map((text) => {
        const p = document.createElement('p');
        p.textContent = text;
        return p;
      }),
    );
  }
  setGroupImage(page, group.image, lang);
}

/**
 * Group page (static or live route): texts and image of the live group, its product cards (catalogue cards, filtered
 * by the live groups of each product). A group no longer visible: «gibt es nicht mehr», body hidden. Without groups
 * in the catalogue only the product cards follow (every product counts in outdoor then).
 */
export function applyGroupPage(page: HTMLElement, catalog: PublicCatalog, lang: Lang, slug: string = page.dataset.groupPage ?? ''): void {
  const group = catalog.groups?.find((g) => g.slug === slug);
  if (catalog.groups && !group) {
    show(page, '[data-group-gone]', true);
    show(page, '[data-group-body]', false);
    return;
  }
  if (group) applyGroupHead(page, group, lang);
  const list = page.querySelector<HTMLElement>('[data-product-list]');
  if (list) applyCatalog(list, { ...catalog, products: groupMembers(catalog, slug) }, lang);
}

/** Product page: the line «Gruppen: …» from the live groups of the product (hidden when none). */
export function applyProductGroups(page: HTMLElement, product: PublicProduct | undefined, catalog: PublicCatalog, lang: Lang): void {
  const line = page.querySelector<HTMLElement>('[data-live-groups]');
  const box = line?.querySelector<HTMLElement>('[data-live-group-links]');
  if (!line || !box || !catalog.groups) return;
  const built = readJson<string[]>(line.dataset.builtGroups, []);
  const groups = product ? catalog.groups.filter((g) => product.groups.includes(g.slug)) : [];
  const nodes: Node[] = [];
  groups.forEach((group, i) => {
    if (i > 0) nodes.push(document.createTextNode(', '));
    const a = document.createElement('a');
    a.setAttribute('href', groupHref(lang, group.slug, built));
    a.textContent = group.name[lang];
    nodes.push(a);
  });
  box.replaceChildren(...nodes);
  line.hidden = groups.length === 0;
}

/**
 * Artikelgruppen: the live route. Reads ?id=, goes on to a static group page when there is one, else renders the
 * group from the live catalogue (texts, image, product cards), sets title and language links (?id=) or shows «gibt es
 * nicht mehr» / «lässt sich gerade nicht laden».
 */
export function initGroupRoute(page: HTMLElement): void {
  const lang = pageLang();
  const id = new URLSearchParams(window.location.search).get('id');
  const built = readJson<string[]>(page.querySelector('[data-built-groups]')?.textContent, []);
  const render = (state: GroupRouteState, catalog?: PublicCatalog) => {
    if (state.kind === 'redirect') {
      window.location.replace(state.to);
      return;
    }
    show(page, '[data-load-error]', state.kind === 'error');
    if (state.kind !== 'show' || !catalog) {
      show(page, '[data-group-gone]', state.kind === 'gone');
      show(page, '[data-group-body]', false);
      return;
    }
    const group = state.group;
    document.querySelectorAll<HTMLAnchorElement>('a[data-lang-switch]').forEach((link) => {
      const to = link.dataset.langSwitch;
      if (isLang(to) && to !== lang) link.setAttribute('href', groupLivePath(to, group.slug));
    });
    document.title = `${groupTitle(group, lang)} – ${ui[lang].siteName}`;
    page.dataset.groupPage = group.slug;
    page.querySelector('[data-product-list]')?.setAttribute('data-group-products', group.slug);
    applyGroupPage(page, catalog, lang, group.slug);
    show(page, '[data-group-body]', true);
  };
  const first = groupRouteState(lang, id, built, 'pending');
  if (first) {
    render(first);
    return;
  }
  void loadLiveCatalog().then((catalog) => render(groupRouteState(lang, id, built, catalog)!, catalog));
}

function pageLang(): Lang {
  const lang = document.documentElement.lang;
  return isLang(lang) ? lang : 'de';
}

/**
 * Story 2.5: the detail route. Reads ?id=, goes on to a static page when there is one, else renders the product
 * from the live catalogue into the empty product page (texts, images, price, status, delivery promise, cart),
 * sets the title and the language links (?id=) or shows «nicht mehr erhältlich» / «lässt sich gerade nicht laden».
 */
export function initDetailRoute(page: HTMLElement): void {
  const lang = pageLang();
  const id = new URLSearchParams(window.location.search).get('id');
  const built = readJson<string[]>(page.querySelector('[data-built-slugs]')?.textContent, []);
  const render = (state: DetailState) => {
    if (state.kind === 'redirect') {
      window.location.replace(state.to);
      return;
    }
    show(page, '[data-load-error]', state.kind === 'error');
    if (state.kind !== 'show') {
      show(page, '[data-not-found]', state.kind === 'gone');
      show(page, '[data-detail-body]', false);
      return;
    }
    const product = state.product;
    // INV-8: the language switch leads to the same product on the detail route of the other language.
    document.querySelectorAll<HTMLAnchorElement>('a[data-lang-switch]').forEach((link) => {
      const to = link.dataset.langSwitch;
      if (isLang(to) && to !== lang) link.setAttribute('href', detailPath(to, product.slug));
    });
    document.title = `${product.name[lang]} – ${ui[lang].siteName}`;
    page.dataset.productPage = product.slug;
    page.querySelectorAll<HTMLElement>('[data-add-to-cart]').forEach((box) => {
      box.dataset.slug = product.slug;
    });
    applyProductPage(page, product, lang);
    if (catalog) applyProductGroups(page, product, catalog, lang);
    show(page, '[data-detail-body]', true);
    initAddToCart();
  };
  let catalog: PublicCatalog | undefined;
  const first = detailState(lang, id, built, 'pending');
  if (first) {
    render(first);
    return;
  }
  void loadLiveCatalog().then((loaded) => {
    catalog = loaded;
    render(detailState(lang, id, built, loaded)!);
  });
}

/** Story 2.5: on the 404 page, /<lang>/shop/<slug>/ of a listed product without static page → detail route. */
export function initNotFoundRedirect(): void {
  if (!notFoundSlug(window.location.pathname)) return;
  void loadLiveCatalog().then((catalog) => {
    const target = notFoundTarget(window.location.pathname, catalog);
    if (target) window.location.replace(target);
  });
}

let started = false;

/** Overlays every shop element on the page once the live catalogue is there. */
export function initCatalogLive(): void {
  if (started) return;
  started = true;
  const page = document.querySelector<HTMLElement>('[data-product-page]');
  if (page?.dataset.detail !== undefined) {
    initDetailRoute(page!);
    return;
  }
  const groupPage = document.querySelector<HTMLElement>('[data-group-page]');
  if (groupPage?.dataset.groupLive !== undefined) {
    initGroupRoute(groupPage!);
    return;
  }
  const tiles = document.querySelector<HTMLElement>('[data-group-tiles]');
  const list = groupPage ? null : document.querySelector<HTMLElement>('[data-product-list]');
  const teasers = document.querySelector('[data-shop-band], [data-product-teaser]');
  if (!page && !list && !teasers && !groupPage && !tiles) return;
  void loadLiveCatalog().then((catalog) => {
    if (!catalog) return;
    const lang = pageLang();
    if (page) {
      const product = catalog.products.find((p) => p.slug === page.dataset.productPage);
      applyProductPage(page, product, lang);
      applyProductGroups(page, product, catalog, lang);
    }
    if (list) applyCatalog(list, catalog, lang);
    if (groupPage) applyGroupPage(groupPage, catalog, lang);
    if (tiles) applyGroupTiles(tiles, catalog, lang);
    if (teasers) applyTeasers(catalog, lang);
  });
}
