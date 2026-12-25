// Shop catalogue (E04, Story 2.1). One source for pages and the order API (AD-5, AD-15):
// the product files content/products/<slug>.json and the shop settings content/shop.json.
// The checks without images live in shared/src/products.ts (also used by the API); this module adds the images.
// Missing facts are marked PLATZHALTER in the content; the release gate (check:release, CDK prod guard)
// finds them, together with visible products without price and rendered images (Story 2.3).
import type { ImageMetadata } from 'astro';
import { checkoutSlugs, confirmationSlugs, languages, type Lang } from './i18n';
import shopFile from '../../content/shop.json';
import {
  formatChf,
  isOrderable,
  isRecord,
  langTexts,
  MAX_IMAGES,
  productFail,
  productStatuses,
  validateProductData,
  type ProductStatus,
} from '../../shared/src/products.ts';
import { isIsoDate } from '../../shared/src/metrics.ts';

export { isOrderable, MAX_IMAGES, productStatuses, type ProductStatus };

export interface ProductImage {
  readonly image: ImageMetadata;
  /** File name in content/products/images/. */
  readonly file: string;
  readonly alt: Record<Lang, string>;
}

export interface Product {
  readonly slug: string;
  readonly order: number;
  readonly status: ProductStatus;
  /** Price in Rappen incl. shipping in Switzerland, VAT as stated in content/shop.json (vatNote); null = not delivered yet. */
  readonly price: number | null;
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
    shipping: 'inkl. Versand in der Schweiz',
    delivery: 'Lieferung innert 7 Tagen ab Zahlungseingang',
    swissOnly: 'Lieferung nur Schweiz',
    soldOut: 'Ausverkauft',
    empty: 'Zurzeit sind keine Teile im Shop. Schau bald wieder vorbei.',
    notesLabel: 'Lieferung',
    absenceLabel: 'Hinweis',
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
    shipping: 'incl. shipping within Switzerland',
    delivery: 'Delivery within 7 days of payment',
    swissOnly: 'Delivery within Switzerland only',
    soldOut: 'Sold out',
    empty: 'There are no parts in the shop right now. Check back soon.',
    notesLabel: 'Delivery',
    absenceLabel: 'Notice',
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

/** Path of the catalogue or of a product page: shopPath('de') -> '/de/shop/'. Same slug in both languages. */
export function shopPath(lang: Lang, slug?: string): string {
  return slug ? `/${lang}/shop/${slug}/` : `/${lang}/shop/`;
}

/** 3900 -> 'CHF 39.00', 123450 -> "CHF 1'234.50"; null -> 'CHF PLATZHALTER' (price not delivered yet). */
export function formatPrice(price: number | null): string {
  return price === null ? 'CHF PLATZHALTER' : formatChf(price);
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

/**
 * Checks one product file (shared validateProductData: file name ≠ slug, reserved slug, unknown key,
 * unknown status, empty text, more than MAX_IMAGES images) and resolves its images (image missing in
 * content/products/images/). Throws a clear error, which fails the build. Duplicate order values across
 * files are caught by checkOrder. fileName is the base name of the file, images maps file names to their image.
 */
export function validateProduct(fileName: string, data: unknown, images: Record<string, ImageMetadata>): Product {
  const product = validateProductData(fileName, data);
  const resolved = product.images.map((entry): ProductImage => {
    const image = Object.hasOwn(images, entry.file) ? images[entry.file] : undefined;
    if (!image) fail(`${fileName}.json`, `image "${entry.file}" is missing in content/products/images/`);
    return { image, file: entry.file, alt: entry.alt };
  });
  return { ...product, images: resolved };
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

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '');
const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

const imageModules = import.meta.glob<ImageMetadata>('../../content/products/images/*.{png,jpg,jpeg,webp}', {
  eager: true,
  import: 'default',
});
const productModules = import.meta.glob<unknown>('../../content/products/*.json', { eager: true, import: 'default' });

/** Images of content/products/images/ by file name. */
export const productImages: Record<string, ImageMetadata> = Object.fromEntries(
  Object.entries(imageModules).map(([path, image]) => [fileName(path), image]),
);

/** Catalogue order: by order, then by slug. */
const byOrder = (a: Product, b: Product) => a.order - b.order || a.slug.localeCompare(b.slug);

/** Throws a clear error when two products share an order value (the catalogue order would be ambiguous). */
export function checkOrder(all: readonly Product[]): void {
  const seen = new Map<number, string>();
  for (const p of all) {
    const other = seen.get(p.order);
    if (other !== undefined) fail(`${p.slug}.json`, `order ${p.order} is already used by ${other}.json, each product needs its own order`);
    seen.set(p.order, p.slug);
  }
}

/** All product files, hidden ones included, sorted by order. */
export const products: readonly Product[] = Object.entries(productModules)
  .map(([path, data]) => validateProduct(baseName(path), data, productImages))
  .sort(byOrder);
checkOrder(products);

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

export type ShopPageKind = 'checkout' | 'confirmation';

/**
 * getStaticPaths of /[lang]/shop/[slug]/: the product pages plus checkout (kasse/checkout) and
 * confirmation (bestaetigung/confirmation) per language (D-10).
 */
export function shopSlugPaths(all: readonly Product[] = products) {
  if (!shopEnabled()) return [];
  const pages = languages.flatMap((lang) => [
    { params: { lang, slug: checkoutSlugs[lang] }, props: { kind: 'checkout' as ShopPageKind } },
    { params: { lang, slug: confirmationSlugs[lang] }, props: { kind: 'confirmation' as ShopPageKind } },
  ]);
  return [...productPaths(all), ...pages];
}
