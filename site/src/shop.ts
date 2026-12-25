// Shop catalogue (E04, Story 2.1, Story 2.4 «Artikelpflege»). Products are records edited in /admin/artikel;
// the build reads the catalogue that site/scripts/fetch-catalog.mjs wrote to site/.build/catalog.json
// (the published /data/shop/products.json of the stage, or content/products/ mapped like the seed when
// none is available, AD-35). Pages, teasers and the checkout overlay the live catalogue in the browser
// (site/src/scripts/catalog-live.ts). Shop settings stay in content/shop.json.
// Loaded only in the build and in Vitest (Node), never in the browser.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { checkoutSlugs, confirmationSlugs, detailSlugs, languages, type Lang } from './i18n';
import { detailPath, imageSrcset, shippingNote, SHIPPING_NOTE, shopPath, SMALL_IMAGE_EDGE } from './shop-paths';
import shopFile from '../../content/shop.json';
import {
  formatChf,
  isOrderable,
  isRecord,
  langTexts,
  MAX_IMAGES,
  parsePublicCatalog,
  productFail,
  productStatuses,
  type ProductStatus,
  type PublicCatalog,
  type PublicImage,
} from '../../shared/src/products.ts';
import { fallbackCatalog } from '../../shared/src/seed.ts';
import { isIsoDate } from '../../shared/src/metrics.ts';

export { detailPath, imageSrcset, isOrderable, MAX_IMAGES, productStatuses, shippingNote, shopPath, SMALL_IMAGE_EDGE, type ProductStatus };

/** An image of the public catalogue: /data/shop/img/<slug>/<id>-l.<ext> and -s.<ext> (shop bucket, AD-34). */
export type ProductImage = PublicImage;

export interface Product {
  readonly slug: string;
  readonly order: number;
  readonly status: ProductStatus;
  /** Price in Rappen without shipping (Story 2.6), VAT as stated in content/shop.json (vatNote); null = no price. */
  readonly price: number | null;
  /** Shipping in Rappen (Story 2.6); each order pays the highest shipping of its products once. */
  readonly shipping: number;
  readonly name: Record<Lang, string>;
  readonly short: Record<Lang, string>;
  readonly description: Record<Lang, readonly string[]>;
  readonly images: readonly ProductImage[];
}

export interface ShopSettings {
  readonly vatNote: Record<Lang, string>;
  /** Absence text; empty or blank = no absence notice (E04-REQ-46). */
  readonly absence: Record<Lang, string>;
}

/** Shop UI texts (like areas.ts, the shop keeps its own texts; i18n.ts stays unchanged). */
export const shopUi = {
  de: {
    title: '3D-Druckteile',
    description:
      'Shop von Digital Universe: 3D-Druckteile für Velo, Brett und Kamera, entworfen und selbst getestet. Lieferung nur in der Schweiz.',
    pill: 'Shop · 3D-Druck aus dem Labor',
    headingBefore: '',
    headingHighlight: '3D-Druckteile',
    headingAfter: ', die halten.',
    intro: 'Entworfen, gedruckt und selbst im Einsatz getestet: Teile für Velo, Brett und Kamera.',
    productsLabel: 'Produkte',
    productLabel: '3D-Druckteil',
    viewProduct: 'Zum Teil →',
    backToShop: '← Zum Shop',
    /** Story 2.6: words of the shipping note at a price (shippingNote adds the amount). */
    shipping: SHIPPING_NOTE.de,
    delivery: 'Lieferung innert 7 Tagen ab Zahlungseingang',
    swissOnly: 'Lieferung nur Schweiz',
    soldOut: 'Ausverkauft',
    empty: 'Zurzeit sind keine Teile im Shop. Schau bald wieder vorbei.',
    notesLabel: 'Lieferung',
    absenceLabel: 'Hinweis',
    notFound: 'Dieses Teil ist nicht mehr erhältlich.',
    toAllParts: 'Zu allen Teilen →',
    loadError: 'Dieses Teil lässt sich gerade nicht laden.',
    noJsDetail: 'Diese Seite braucht JavaScript. Alle Teile siehst du auch im Katalog:',
  },
  en: {
    title: '3D-printed parts',
    description:
      'Digital Universe shop: 3D-printed parts for bike, board and camera, designed and tested in real use. Delivery within Switzerland only.',
    pill: 'Shop · 3D printing from the lab',
    headingBefore: '',
    headingHighlight: '3D-printed parts',
    headingAfter: ' that last.',
    intro: 'Designed, printed and tested in real use: parts for bike, board and camera.',
    productsLabel: 'Products',
    productLabel: '3D-printed part',
    viewProduct: 'View part →',
    backToShop: '← Back to the shop',
    shipping: SHIPPING_NOTE.en,
    delivery: 'Delivery within 7 days of payment',
    swissOnly: 'Delivery within Switzerland only',
    soldOut: 'Sold out',
    empty: 'There are no parts in the shop right now. Check back soon.',
    notesLabel: 'Delivery',
    absenceLabel: 'Notice',
    notFound: 'This part is no longer available.',
    toAllParts: 'See all parts →',
    loadError: 'This part cannot be loaded right now.',
    noJsDetail: 'This page needs JavaScript. You can also see all parts in the catalogue:',
  },
} as const satisfies Record<Lang, Record<string, string>>;

/** DU_STAGE values the build knows; empty or unset = local build. */
const SHOP_STAGES = ['', 'test', 'dev', 'prod'];

/**
 * Story 2.3, go-live: the shop is built on every stage, prod included; the release gate
 * (check:release, CDK prod guard) keeps www closed while a release blocker is left.
 * Read at call time so tests can set it. Fail-closed: DU_STAGE is trimmed and lower-cased,
 * any unknown value (e.g. 'production') throws and fails the build.
 */
export function shopEnabled(): boolean {
  const stage = (process.env.DU_STAGE ?? '').trim().toLowerCase();
  if (SHOP_STAGES.includes(stage)) return true;
  throw new Error(`DU_STAGE="${process.env.DU_STAGE}" is unknown: use prod, test or dev, or leave it unset.`);
}


/** 3900 -> 'CHF 39.00', 123450 -> "CHF 1'234.50"; null -> '' (no price: the shop shows no amount). */
export function formatPrice(price: number | null): string {
  return price === null ? '' : formatChf(price);
}

/** True when an absence text is set for the language (not empty, not only blanks). */
export function hasAbsence(settings: ShopSettings, lang: Lang): boolean {
  return settings.absence[lang].trim() !== '';
}

// --- Loading and validation -------------------------------------------------------------------

function fail(file: string, message: string): never {
  return productFail(file, message);
}
const texts = langTexts;

/** The repository root: the first directory upwards from the working directory with content/products/. */
function repoRoot(start: string = process.cwd()): string {
  let dir = start;
  for (;;) {
    if (existsSync(join(dir, 'content', 'products'))) return dir;
    const up = dirname(dir);
    if (up === dir) throw new Error(`content/products/ not found above ${start}`);
    dir = up;
  }
}

/**
 * The catalogue of this build: site/.build/catalog.json (written by «npm run build» before astro build); when
 * it is missing (Vitest without a build) the same fallback as fetch-catalog.mjs (content/products/, seed rules).
 */
export function loadBuildCatalog(root: string = repoRoot()): PublicCatalog {
  const file = join(root, 'site', '.build', 'catalog.json');
  if (!existsSync(file)) {
    const stage = (process.env.DU_STAGE ?? '').trim().toLowerCase();
    return fallbackCatalog(join(root, 'content'), { wwwRules: stage === 'prod', now: new Date() });
  }
  const catalog = parsePublicCatalog(JSON.parse(readFileSync(file, 'utf8')) as unknown);
  if (!catalog) throw new Error(`${file} is not a product catalogue (schema 1): run "npm run build" again`);
  return catalog;
}

/** Checks the shop settings (content/shop.json). */
export function validateSettings(data: unknown): ShopSettings {
  const file = '../shop.json';
  if (!isRecord(data)) fail(file, 'must be a JSON object');
  const vatNote = texts(file, 'vatNote', data.vatNote);
  if (!isRecord(data.absence)) fail(file, 'absence must have "de" and "en" (empty string = no absence)');
  const absence = {} as Record<Lang, string>;
  for (const lang of languages) {
    const text = data.absence[lang];
    if (typeof text !== 'string') fail(file, `absence.${lang} must be a string`);
    absence[lang] = text;
  }
  return { vatNote, absence };
}

/**
 * Start date of the shop on www (AD-22, metrics OKR-1/OKR-2): content/shop.json «launchDate» as YYYY-MM-DD.
 * Missing or not a real date fails the build.
 */
export function validateLaunchDate(data: unknown): string {
  const value = isRecord(data) ? data.launchDate : undefined;
  if (!isIsoDate(value)) {
    throw new Error(`content/shop.json: launchDate must be a date YYYY-MM-DD (e.g. "2027-01-15"), got ${JSON.stringify(value) ?? 'nothing'}`);
  }
  return value;
}

/** Catalogue order: by order, then by slug. */
const byOrder = (a: Product, b: Product) => a.order - b.order || a.slug.localeCompare(b.slug);

/** Throws a clear error when two products share an order value (the catalogue order would be ambiguous). */
export function checkOrder(all: readonly Product[]): void {
  const seen = new Map<number, string>();
  for (const p of all) {
    const other = seen.get(p.order);
    if (other !== undefined) fail(`${p.slug}`, `order ${p.order} is already used by ${other}, each product needs its own order`);
    seen.set(p.order, p.slug);
  }
}

/** The catalogue this build was made from (Story 2.4). */
export const buildCatalog: PublicCatalog = loadBuildCatalog();
/** Listed products of the build catalogue (visible and sold out), by order: one page each. */
export const products: readonly Product[] = [...buildCatalog.products].sort(byOrder);
checkOrder(products);
/** Hidden products of the build catalogue (slugs only): the checkout says «Nicht mehr im Shop.» for them. */
export const hiddenSlugs: readonly string[] = buildCatalog.hidden;

export const shopSettings: ShopSettings = validateSettings(shopFile);
/** Launch date of the shop on www (content/shop.json), read by the admin metrics. */
export const launchDate: string = validateLaunchDate(shopFile);

/** Products in catalogue, product pages and teasers: visible and sold out, never hidden (E04-REQ-06). */
export function listedProducts(all: readonly Product[] = products): Product[] {
  return all.filter((p) => p.status !== 'hidden').sort(byOrder);
}

/** A listed product by slug; undefined when unknown or hidden. */
export function productBySlug(slug: string, all: readonly Product[] = products): Product | undefined {
  return listedProducts(all).find((p) => p.slug === slug);
}

/**
 * The product a teaser shows (E02-REQ-16, EXPERIENCE T3/T5): listed (not hidden, not unknown) and with
 * at least one image; otherwise undefined. One rule for ProductTeaser and the section that frames it.
 */
export function teaserProduct(slug: string, all: readonly Product[] = products): Product | undefined {
  const product = productBySlug(slug, all);
  return product?.images[0] ? product : undefined;
}

/** getStaticPaths of /[lang]/shop/: one page per language. */
export function catalogPaths() {
  if (!shopEnabled()) return [];
  return languages.map((lang) => ({ params: { lang } }));
}

/** getStaticPaths of /[lang]/shop/[slug]/ for the products: one page per listed product and language. */
export function productPaths(all: readonly Product[] = products) {
  if (!shopEnabled()) return [];
  return languages.flatMap((lang) =>
    listedProducts(all).map((product) => ({ params: { lang, slug: product.slug }, props: { product } })),
  );
}

export type ShopPageKind = 'checkout' | 'confirmation' | 'detail';

/**
 * getStaticPaths of /[lang]/shop/[slug]/: the product pages plus checkout (kasse/checkout), confirmation
 * (bestaetigung/confirmation) per language (D-10) and, Story 2.5, the detail route (artikel/item) that shows a
 * product without a static page from the live catalogue (AD-35, noindex).
 */
export function shopSlugPaths(all: readonly Product[] = products) {
  if (!shopEnabled()) return [];
  const pages = languages.flatMap((lang) => [
    { params: { lang, slug: checkoutSlugs[lang] }, props: { kind: 'checkout' as ShopPageKind } },
    { params: { lang, slug: confirmationSlugs[lang] }, props: { kind: 'confirmation' as ShopPageKind } },
    { params: { lang, slug: detailSlugs[lang] }, props: { kind: 'detail' as ShopPageKind } },
  ]);
  return [...productPaths(all), ...pages];
}
