// Product file contract (AD-15): content/products/<slug>.json, checked the same way by the site build
// (site/src/shop.ts adds the image files) and by the order API (catalogue bundled into the Lambda).
// No Astro, no Node API: this module also runs in the browser (shop scripts).

export const langs = ['de', 'en'] as const;
export type Lang = (typeof langs)[number];

/** Code values in English (spine convention «Status-Werte»); the display is translated. */
export const productStatuses = ['visible', 'sold-out', 'hidden'] as const;
export type ProductStatus = (typeof productStatuses)[number];

/** Slugs used by shop pages under /<lang>/shop/<slug>/; no product may take them. */
/**
 * Slugs a product must not take: every page slug that differs per language (slugPairs in site/src/i18n.ts,
 * a site test keeps them equal). The language switch and lang-redirect.js translate every path segment,
 * so a product with such a slug would switch to a page that does not exist.
 */
export const RESERVED_SLUGS = [
  'kasse',
  'checkout',
  'bestaetigung',
  'confirmation',
  'agb',
  'terms',
  'impressum',
  'imprint',
  'datenschutz',
  'privacy',
  'enterprise-architektur',
  'enterprise-architecture',
] as const;

export const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** Keys of a product file and of an image entry; any other key (typo, unsupported field) fails the build. */
export const PRODUCT_KEYS = ['slug', 'order', 'status', 'price', 'name', 'short', 'description', 'images'];
export const IMAGE_KEYS = ['file', 'alt', 'rendering'];
/** At most this many images per product (one large, two small on the product page). */
export const MAX_IMAGES = 3;

export interface ProductImageData {
  /** File name in content/products/images/. */
  readonly file: string;
  readonly alt: Record<Lang, string>;
  /**
   * true while the image is a 3D rendering, not a photo of the real part (BRAND.md «Bildwelt»).
   * The release gate blocks www while a listed product shows a rendering (Story 2.3).
   */
  readonly rendering?: true;
}

/** A checked product file, images as file names (the site resolves them). */
export interface ProductData {
  readonly slug: string;
  readonly order: number;
  readonly status: ProductStatus;
  /** Price in Rappen incl. shipping in Switzerland; null = not delivered yet. */
  readonly price: number | null;
  readonly name: Record<Lang, string>;
  readonly short: Record<Lang, string>;
  readonly description: Record<Lang, readonly string[]>;
  readonly images: readonly ProductImageData[];
}

/** What the order API and the checkout need of a product. */
export interface CatalogEntry {
  readonly slug: string;
  readonly status: ProductStatus;
  readonly price: number | null;
  readonly name: Record<Lang, string>;
}

export function productFail(file: string, message: string): never {
  throw new Error(`content/products/${file}: ${message}`);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function onlyKeys(file: string, field: string, value: Record<string, unknown>, allowed: readonly string[]) {
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) {
    productFail(file, `${field} has unknown key(s) ${unknown.map((k) => `"${k}"`).join(', ')}, allowed: ${allowed.join(', ')}`);
  }
}

/** Texts in both languages, none empty; file is the name used in error messages. */
export function langTexts(file: string, field: string, value: unknown): Record<Lang, string> {
  if (!isRecord(value)) productFail(file, `${field} must have "de" and "en"`);
  for (const lang of langs) {
    const text = value[lang];
    if (typeof text !== 'string' || text.trim() === '') productFail(file, `${field}.${lang} must not be empty`);
  }
  return { de: value.de as string, en: value.en as string };
}

/**
 * Checks one product file without touching image files. Throws a clear error (file name ≠ slug,
 * reserved slug, unknown key, unknown status, bad price, empty text, no or more than MAX_IMAGES images).
 * fileName is the base name of the file.
 */
export function validateProductData(fileName: string, data: unknown): ProductData {
  const file = `${fileName}.json`;
  if (!isRecord(data)) productFail(file, 'must be a JSON object');
  onlyKeys(file, 'the file', data, PRODUCT_KEYS);
  const { slug, order, status, price } = data;
  if (typeof slug !== 'string' || !SLUG.test(slug)) productFail(file, 'slug must be lower case letters, digits and dashes');
  if (slug !== fileName) productFail(file, `slug "${slug}" must equal the file name "${fileName}"`);
  if ((RESERVED_SLUGS as readonly string[]).includes(slug)) {
    productFail(file, `slug "${slug}" is reserved for a page (${RESERVED_SLUGS.join(', ')})`);
  }
  if (typeof order !== 'number' || !Number.isInteger(order)) productFail(file, 'order must be an integer');
  if (!productStatuses.includes(status as ProductStatus)) {
    productFail(file, `unknown status "${String(status)}", use ${productStatuses.join(' | ')}`);
  }
  if (price !== null && (typeof price !== 'number' || !Number.isInteger(price) || price <= 0)) {
    productFail(file, 'price must be a positive integer in Rappen, or null');
  }
  const name = langTexts(file, 'name', data.name);
  const short = langTexts(file, 'short', data.short);

  if (!isRecord(data.description)) productFail(file, 'description must have "de" and "en"');
  const description = {} as Record<Lang, string[]>;
  for (const lang of langs) {
    const paragraphs = data.description[lang];
    if (!Array.isArray(paragraphs) || paragraphs.length === 0) productFail(file, `description.${lang} must list paragraphs`);
    for (const p of paragraphs) {
      if (typeof p !== 'string' || p.trim() === '') productFail(file, `description.${lang} has an empty paragraph`);
    }
    description[lang] = paragraphs as string[];
  }

  if (!Array.isArray(data.images) || data.images.length === 0) productFail(file, 'images must list at least one image');
  if (data.images.length > MAX_IMAGES) productFail(file, `images must list at most ${MAX_IMAGES} images`);
  const images = data.images.map((entry: unknown, i: number): ProductImageData => {
    if (!isRecord(entry) || typeof entry.file !== 'string') productFail(file, `images[${i}].file is missing`);
    onlyKeys(file, `images[${i}]`, entry, IMAGE_KEYS);
    if (entry.rendering !== undefined && entry.rendering !== true) productFail(file, `images[${i}].rendering must be true or left out`);
    return { file: entry.file, alt: langTexts(file, `images[${i}].alt`, entry.alt), ...(entry.rendering ? { rendering: true as const } : {}) };
  });

  return { slug, order, status: status as ProductStatus, price: price as number | null, name, short, description, images };
}

/** A product can be ordered when it is visible and has a price (AD-15, E04-REQ-14). */
export function isOrderable(product: { readonly status: ProductStatus; readonly price: number | null }): boolean {
  return product.status === 'visible' && product.price !== null;
}

/** The catalogue entry of a product (what the API bundles and the checkout reads). */
export function catalogEntry(product: CatalogEntry): CatalogEntry {
  return { slug: product.slug, status: product.status, price: product.price, name: { de: product.name.de, en: product.name.en } };
}

/** Amount in Rappen as francs with two decimals and «'» as thousands separator: 123450 -> '1'234.50'. */
export function formatAmount(rappen: number): string {
  const negative = rappen < 0;
  const abs = Math.abs(Math.round(rappen));
  const francs = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, "'");
  const cents = String(abs % 100).padStart(2, '0');
  return `${negative ? '-' : ''}${francs}.${cents}`;
}

/** Amount in Rappen with currency: 3900 -> 'CHF 39.00', 123450 -> "CHF 1'234.50". */
export function formatChf(rappen: number): string {
  return `CHF ${formatAmount(rappen)}`;
}
