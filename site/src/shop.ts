// Shop catalogue (E04, Story 2.1). One source for pages and, later, the order API (AD-5):
// the product files content/products/<slug>.json and the shop settings content/shop.json.
// Missing facts are marked PLATZHALTER in the content; the release gate (check:release) finds them.
// The shop is built on test only: with DU_STAGE=prod no shop page and no teaser is rendered.
import type { ImageMetadata } from 'astro';
import { languages, type Lang } from './i18n';
import shopFile from '../../content/shop.json';

/** Code values in English (spine convention «Status-Werte»); the display is translated. */
export const productStatuses = ['visible', 'sold-out', 'hidden'] as const;
export type ProductStatus = (typeof productStatuses)[number];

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
  /** Price in Rappen incl. shipping in Switzerland and VAT; null = not delivered yet. */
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
    notesLabel: 'Delivery',
    absenceLabel: 'Notice',
  },
} as const satisfies Record<Lang, Record<string, string>>;

/** Shop pages exist only outside prod (until Story 2.3). Read at call time so tests can set it. */
export function shopEnabled(): boolean {
  return process.env.DU_STAGE !== 'prod';
}

/** Path of the catalogue or of a product page: shopPath('de') -> '/de/shop/'. Same slug in both languages. */
export function shopPath(lang: Lang, slug?: string): string {
  return slug ? `/${lang}/shop/${slug}/` : `/${lang}/shop/`;
}

/** 3900 -> 'CHF 39.00'; null -> 'CHF PLATZHALTER' (price not delivered yet). */
export function formatPrice(price: number | null): string {
  return price === null ? 'CHF PLATZHALTER' : `CHF ${(price / 100).toFixed(2)}`;
}

/** True when an absence text is set for the language (not empty, not only blanks). */
export function hasAbsence(settings: ShopSettings, lang: Lang): boolean {
  return settings.absence[lang].trim() !== '';
}

// --- Loading and validation -------------------------------------------------------------------

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function fail(file: string, message: string): never {
  throw new Error(`content/products/${file}: ${message}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function texts(file: string, field: string, value: unknown): Record<Lang, string> {
  if (!isRecord(value)) fail(file, `${field} must have "de" and "en"`);
  for (const lang of languages) {
    const text = value[lang];
    if (typeof text !== 'string' || text.trim() === '') fail(file, `${field}.${lang} must not be empty`);
  }
  return { de: value.de as string, en: value.en as string };
}

/**
 * Checks one product file and resolves its images. Throws a clear error, which fails the build
 * (file name ≠ slug, unknown status, empty text, image missing in content/products/images/).
 * fileName is the base name of the file, images maps file names to their image.
 */
export function validateProduct(fileName: string, data: unknown, images: Record<string, ImageMetadata>): Product {
  const file = `${fileName}.json`;
  if (!isRecord(data)) fail(file, 'must be a JSON object');
  const { slug, order, status, price } = data;
  if (typeof slug !== 'string' || !SLUG.test(slug)) fail(file, 'slug must be lower case letters, digits and dashes');
  if (slug !== fileName) fail(file, `slug "${slug}" must equal the file name "${fileName}"`);
  if (typeof order !== 'number' || !Number.isInteger(order)) fail(file, 'order must be an integer');
  if (!productStatuses.includes(status as ProductStatus)) {
    fail(file, `unknown status "${String(status)}", use ${productStatuses.join(' | ')}`);
  }
  if (price !== null && (typeof price !== 'number' || !Number.isInteger(price) || price <= 0)) {
    fail(file, 'price must be a positive integer in Rappen, or null');
  }
  const name = texts(file, 'name', data.name);
  const short = texts(file, 'short', data.short);

  if (!isRecord(data.description)) fail(file, 'description must have "de" and "en"');
  const description = {} as Record<Lang, string[]>;
  for (const lang of languages) {
    const paragraphs = data.description[lang];
    if (!Array.isArray(paragraphs) || paragraphs.length === 0) fail(file, `description.${lang} must list paragraphs`);
    for (const p of paragraphs) {
      if (typeof p !== 'string' || p.trim() === '') fail(file, `description.${lang} has an empty paragraph`);
    }
    description[lang] = paragraphs as string[];
  }

  if (!Array.isArray(data.images) || data.images.length === 0) fail(file, 'images must list at least one image');
  const resolved = data.images.map((entry: unknown, i: number): ProductImage => {
    if (!isRecord(entry) || typeof entry.file !== 'string') fail(file, `images[${i}].file is missing`);
    const image = images[entry.file];
    if (!image) fail(file, `image "${entry.file}" is missing in content/products/images/`);
    return { image, file: entry.file, alt: texts(file, `images[${i}].alt`, entry.alt) };
  });

  return {
    slug,
    order,
    status: status as ProductStatus,
    price: price as number | null,
    name,
    short,
    description,
    images: resolved,
  };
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

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '');
const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

const imageModules = import.meta.glob<ImageMetadata>('../../content/products/images/*', {
  eager: true,
  import: 'default',
});
const productModules = import.meta.glob<unknown>('../../content/products/*.json', { eager: true, import: 'default' });

/** Images of content/products/images/ by file name. */
export const productImages: Record<string, ImageMetadata> = Object.fromEntries(
  Object.entries(imageModules).map(([path, image]) => [fileName(path), image]),
);

/** All product files, hidden ones included, sorted by order. */
export const products: readonly Product[] = Object.entries(productModules)
  .map(([path, data]) => validateProduct(baseName(path), data, productImages))
  .sort((a, b) => a.order - b.order || a.slug.localeCompare(b.slug));

export const shopSettings: ShopSettings = validateSettings(shopFile);

/** Products in catalogue, product pages and teasers: visible and sold out, never hidden (E04-REQ-06). */
export function listedProducts(all: readonly Product[] = products): Product[] {
  return all.filter((p) => p.status !== 'hidden').sort((a, b) => a.order - b.order);
}

/** A listed product by slug; undefined when unknown or hidden. */
export function productBySlug(slug: string, all: readonly Product[] = products): Product | undefined {
  return listedProducts(all).find((p) => p.slug === slug);
}

/** getStaticPaths of /[lang]/shop/: one page per language, none in prod. */
export function catalogPaths() {
  if (!shopEnabled()) return [];
  return languages.map((lang) => ({ params: { lang } }));
}

/** getStaticPaths of /[lang]/shop/[slug]/: one page per listed product and language, none in prod. */
export function productPaths(all: readonly Product[] = products) {
  if (!shopEnabled()) return [];
  return languages.flatMap((lang) =>
    listedProducts(all).map((product) => ({ params: { lang, slug: product.slug }, props: { product } })),
  );
}
