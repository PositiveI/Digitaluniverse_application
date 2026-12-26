// Product file contract (AD-15): content/products/<slug>.json, checked the same way by the site build
// (site/src/shop.ts adds the image files) and by the order API (catalogue bundled into the Lambda).
// No Astro, no Node API: this module also runs in the browser (shop scripts).
import type { StoredGroup } from './groups.ts';

export const langs = ['de', 'en'] as const;
export type Lang = (typeof langs)[number];

/** Code values in English (spine convention «Status-Werte»); the display is translated. */
export const productStatuses = ['visible', 'sold-out', 'hidden'] as const;
export type ProductStatus = (typeof productStatuses)[number];

/**
 * Slugs a product must not take: every page slug that differs per language (slugPairs in site/src/i18n.ts,
 * a site test keeps them equal). The language switch and lang-redirect.js translate every path segment,
 * so a product with such a slug would switch to a page that does not exist. Story 2.5 adds the detail
 * route artikel/item (/de/shop/artikel/?id=<slug>, AD-35).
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
  'artikel',
  'item',
  // Artikelgruppen: live route of a group without a static page (/de/shop/gruppe/?id=<slug>, /en/shop/group/?id=).
  'gruppe',
  'group',
] as const;

/** The admin route of a new product (/admin/artikel/neu): no product may take it either (Story 2.5). */
export const NEW_PRODUCT_SLUG = 'neu';
/** Longest slug of a product (Story 2.5, E04-REQ-81). */
export const SLUG_MAX = 60;

/** Why a slug is not allowed for a new product: wrong form (1 to 60 of a-z, 0-9, single dashes) or reserved. */
export function slugProblem(slug: string): 'format' | 'reserved' | undefined {
  if (slug.length < 1 || slug.length > SLUG_MAX || !SLUG.test(slug)) return 'format';
  if ((RESERVED_SLUGS as readonly string[]).includes(slug) || slug === NEW_PRODUCT_SLUG) return 'reserved';
  return undefined;
}

export const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** Keys of a product file and of an image entry; any other key (typo, unsupported field) fails the build. */
export const PRODUCT_KEYS = ['slug', 'order', 'status', 'price', 'shipping', 'name', 'short', 'description', 'images', 'groups'];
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
  /** Price in Rappen without shipping (Story 2.6); null = not delivered yet. */
  readonly price: number | null;
  /** Shipping in Rappen (Story 2.6); optional in the file, DEFAULT_SHIPPING when left out. */
  readonly shipping: number;
  readonly name: Record<Lang, string>;
  readonly short: Record<Lang, string>;
  readonly description: Record<Lang, readonly string[]>;
  readonly images: readonly ProductImageData[];
  /** Artikelgruppen: slugs of the groups the product belongs to (optional in the file, [] when left out). */
  readonly groups: readonly string[];
}

/** What the order API and the checkout need of a product. */
export interface CatalogEntry {
  readonly slug: string;
  readonly status: ProductStatus;
  readonly price: number | null;
  /** Shipping in Rappen (Story 2.6); null = none set (hidden product only, not orderable). */
  readonly shipping: number | null;
  readonly name: Record<Lang, string>;
}

/**
 * Story 2.6: shipping of a product in Rappen when nothing else is set (new products, products of the seed
 * files, the one-off migration of records stored before 2.6). Each order pays the highest shipping of its
 * products once.
 */
export const DEFAULT_SHIPPING = 500;

/**
 * Shipping of a product record: a record without the attribute (stored before Story 2.6 and not yet migrated)
 * counts as DEFAULT_SHIPPING, so ordering never breaks between a code deploy and the migration; null stays null.
 */
export function shippingOf(product: { readonly shipping?: number | null }): number | null {
  return product.shipping === undefined ? DEFAULT_SHIPPING : product.shipping;
}

/** A valid shipping amount: integer Rappen 0..LIMITS.shippingMax (Story 2.6). */
export function isShippingAmount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= LIMITS.shippingMax;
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
  const { slug, order, status, price, shipping } = data;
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
  if (shipping !== undefined && !isShippingAmount(shipping)) {
    productFail(file, `shipping must be an integer in Rappen from 0 to ${LIMITS.shippingMax}, or left out (${DEFAULT_SHIPPING})`);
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

  const groups = data.groups ?? [];
  if (!isGroupList(groups)) productFail(file, `groups must list distinct group slugs (at most ${LIMITS.groups}), or be left out`);

  return {
    slug,
    order,
    status: status as ProductStatus,
    price: price as number | null,
    shipping: shipping === undefined ? DEFAULT_SHIPPING : (shipping as number),
    name,
    short,
    description,
    images,
    groups: [...groups],
  };
}

/** Artikelgruppen: an array of distinct valid slugs, at most LIMITS.groups (existence is checked by the API). */
export function isGroupList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= LIMITS.groups &&
    value.every((slug) => typeof slug === 'string' && SLUG.test(slug)) &&
    new Set(value).size === value.length
  );
}

/** Group slugs of a product record; a record stored before Artikelgruppen has none until the migration. */
export function groupsOf(product: { readonly groups?: readonly string[] }): readonly string[] {
  return product.groups ?? [];
}

/**
 * A product can be ordered when it is visible and has a price (AD-15, E04-REQ-14) and a shipping amount
 * (Story 2.6; a missing attribute counts as DEFAULT_SHIPPING, see shippingOf).
 */
export function isOrderable(product: {
  readonly status: ProductStatus;
  readonly price: number | null;
  readonly shipping?: number | null;
}): boolean {
  return product.status === 'visible' && product.price !== null && shippingOf(product) !== null;
}

/** The catalogue entry of a product (what the API bundles and the checkout reads). */
export function catalogEntry(product: Omit<CatalogEntry, 'shipping'> & { readonly shipping?: number | null }): CatalogEntry {
  return {
    slug: product.slug,
    status: product.status,
    price: product.price,
    shipping: shippingOf(product),
    name: { de: product.name.de, en: product.name.en },
  };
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

// ---------------------------------------------------------------------------------------------------
// Story 2.4 «Artikelpflege» (AD-33, AD-34, AD-38): products are records PRODUCT/<slug> in the orders table,
// edited in /admin/artikel; the public catalogue /data/shop/products.json is what the build, the shop
// pages, the checkout and the Windsports teaser read. One check for API, seed, build fallback,
// check:release, checkout and the admin pre-check.
// ---------------------------------------------------------------------------------------------------

/**
 * Limits from contract.yaml (ProductInput, ProductImage). Price in Rappen: CHF 1.00 to 10'000.00; shipping
 * (Story 2.6): CHF 0.00 to 10'000.00.
 */
export const LIMITS = {
  name: 80,
  short: 200,
  alt: 200,
  paragraphs: 8,
  paragraph: 1500,
  priceMin: 100,
  priceMax: 1_000_000,
  shippingMax: 1_000_000,
  orderMax: 100_000,
  products: 50,
  /** Artikelgruppen: at most this many groups in the shop (and per product). */
  groups: 30,
} as const;

/**
 * Artikelgruppen: the group every product stored before the groups existed belongs to (migration
 * groups-outdoor-initial); a published catalogue without groups (published before) counts its products in it.
 */
export const INITIAL_GROUP = 'outdoor';

/** Image ids are ULIDs (spine convention «IDs»), Crockford base 32. */
export const IMAGE_ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
export const imageExts = ['webp', 'jpg', 'png'] as const;
export type ImageExt = (typeof imageExts)[number];

/** Catalogue file: every request asks CloudFront and the bucket again (ETag), so a change shows within seconds. */
export const CATALOG_CACHE_CONTROL = 'public, max-age=0, must-revalidate';
/**
 * Images: like the catalogue, not «immutable» (Story 2.4 deviation 4): an image URL of a deleted product
 * must stop delivering without an invalidation.
 */
export const IMAGE_CACHE_CONTROL = 'public, max-age=0, must-revalidate';
/** Path of the public catalogue on every stage (CloudFront /data/shop/* → shop bucket). */
export const CATALOG_PATH = '/data/shop/products.json';
/** Object key of the public catalogue in the shop bucket. */
export const CATALOG_KEY = 'data/shop/products.json';

// Story 2.5 image upload (AD-36 as cut by the story): the admin page shrinks every picture in the browser to
// the variants l (long edge 1400 px, story «höchstens 1400 px breit») and s (640 px) and posts them straight
// into the shop bucket with a presigned POST.
/** Largest original file the admin page accepts (E04-REQ-88): 10 MB. */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
/** Largest variant object the presigned POST lets through (content-length-range). */
export const MAX_VARIANT_BYTES = 3_145_728;
/** Long edge of the variants in px. */
export const IMAGE_EDGE = { l: 1400, s: 640 } as const;
export type ImageVariant = keyof typeof IMAGE_EDGE;
/** Content types of an uploaded variant and their file extension (E04-REQ-87). */
export const UPLOAD_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' } as const;
export type UploadType = keyof typeof UPLOAD_TYPES;
/** Content type of an extension (inverse of UPLOAD_TYPES). */
export const EXT_TYPES: Record<ImageExt, UploadType> = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
/** Image types as sniffImage names them; equal to the ext of a stored image except jpeg/jpg. */
export type SniffedType = 'jpeg' | 'png' | 'webp';
export const SNIFFED_EXT: Record<SniffedType, ImageExt> = { jpeg: 'jpg', png: 'png', webp: 'webp' };

/**
 * Type and (when the header shows it) size of an image from its first bytes (magic bytes, «Dateiinhalt
 * zählt»): PNG (IHDR), WebP (VP8, VP8L, VP8X) and JPEG (first SOF marker within the given bytes, the API
 * reads 64 KB). undefined for anything else (PDF, HTML, SVG, GIF …). Runs in the API and in the browser.
 */
export function sniffImage(bytes: Uint8Array): { type: SniffedType; width?: number; height?: number } | undefined {
  const at = (i: number) => bytes[i] ?? 0;
  const ascii = (from: number, text: string) => Array.from(text).every((c, i) => at(from + i) === c.charCodeAt(0));
  const be16 = (i: number) => (at(i) << 8) | at(i + 1);
  const be32 = (i: number) => ((at(i) << 24) >>> 0) + ((at(i + 1) << 16) | (at(i + 2) << 8) | at(i + 3));
  const le16 = (i: number) => at(i) | (at(i + 1) << 8);
  const le24 = (i: number) => at(i) | (at(i + 1) << 8) | (at(i + 2) << 16);
  const sized = (type: SniffedType, width: number, height: number, enough: boolean) =>
    enough && width > 0 && height > 0 ? { type, width, height } : { type };

  if (bytes.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => at(i) === b)) {
    return sized('png', be32(16), be32(20), bytes.length >= 24 && ascii(12, 'IHDR'));
  }
  if (bytes.length >= 12 && ascii(0, 'RIFF') && ascii(8, 'WEBP')) {
    if (ascii(12, 'VP8 ')) {
      const ok = bytes.length >= 30 && at(23) === 0x9d && at(24) === 0x01 && at(25) === 0x2a;
      return sized('webp', le16(26) & 0x3fff, le16(28) & 0x3fff, ok);
    }
    if (ascii(12, 'VP8L')) {
      const bits = (at(21) | (at(22) << 8) | (at(23) << 16) | (at(24) << 24)) >>> 0;
      return sized('webp', 1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff), bytes.length >= 25 && at(20) === 0x2f);
    }
    if (ascii(12, 'VP8X')) return sized('webp', 1 + le24(24), 1 + le24(27), bytes.length >= 30);
    return { type: 'webp' };
  }
  if (bytes.length >= 3 && at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) {
    let i = 2;
    while (i + 3 < bytes.length) {
      if (at(i) !== 0xff) break;
      const marker = at(i + 1);
      if (marker === 0xff) {
        i += 1; // fill byte
        continue;
      }
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
        i += 2; // standalone marker without length
        continue;
      }
      if (marker === 0xd9 || marker === 0xda) break; // end of image or start of scan: no frame header before
      const length = be16(i + 2);
      const sof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (sof) return sized('jpeg', be16(i + 7), be16(i + 5), i + 9 <= bytes.length);
      if (length < 2) break;
      i += 2 + length;
    }
    return { type: 'jpeg' };
  }
  return undefined;
}

export interface StoredImage {
  readonly id: string;
  readonly ext: ImageExt;
  /** Size of the variant l (seed images: original size). */
  readonly width: number;
  readonly height: number;
  readonly alt: Record<Lang, string>;
  /** 3D rendering, not a photo (blocks listing on www). Left out for photos. */
  readonly rendering?: true;
}

/** The form of the page «Artikel» (contract ProductInput), checked. */
export interface ProductInput {
  readonly order?: number;
  readonly status: ProductStatus;
  /** Rappen without shipping (Story 2.6); null = no price yet (only allowed while not visible). */
  readonly price: number | null;
  /**
   * Shipping in Rappen (Story 2.6); null = none yet (only allowed while hidden). A record stored before 2.6
   * lacks the attribute until the seed migration sets DEFAULT_SHIPPING: read it with shippingOf.
   */
  readonly shipping: number | null;
  readonly name: Record<Lang, string>;
  readonly short: Record<Lang, string>;
  readonly description: Record<Lang, readonly string[]>;
  readonly images: readonly StoredImage[];
  /**
   * Artikelgruppen: sorted group slugs. Optional in the form (left out: a PUT keeps the stored groups, a create
   * starts without); a record stored before the groups lacks it until the migration (read it with groupsOf).
   */
  readonly groups?: readonly string[];
}

/** A product record PRODUCT/<slug> (contract ProductAdmin). */
export interface StoredProduct extends ProductInput {
  readonly slug: string;
  readonly order: number;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** Cognito user name (access token claim username, fallback sub) or "seed". */
  readonly updatedBy: string;
}

export type InputCheck =
  | {
      readonly ok: true;
      readonly value: ProductInput;
      /** Ids of images the stored product does not have (all ids without `stored`); the API checks their files. */
      readonly newImageIds: readonly string[];
      /** Stored images the form no longer lists; the API deletes their objects after the commit. */
      readonly removedImages: readonly StoredImage[];
    }
  | { readonly ok: false; readonly code: 'invalid_request' | 'invalid_product'; readonly fields: string[] };

const INPUT_KEYS = ['slug', 'order', 'status', 'price', 'shipping', 'name', 'short', 'description', 'images', 'groups'];
const STORED_IMAGE_KEYS = ['id', 'ext', 'width', 'height', 'alt', 'rendering'];

function unknownKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).some((key) => !allowed.includes(key));
}

function positiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

/**
 * Checks the whole form of the page «Artikel» (POST and PUT body) against contract.yaml as cut by Stories
 * 2.4 and 2.5. Returns the field paths that fail (`price`, `name.de`, `images[1].alt.en`, `slug`, …) or
 * `invalid_request` for a body that is not a form (not an object, unknown key). Texts are trimmed.
 *
 * - `description`: 0 to 8 paragraphs per language, `images`: 0 to 3 (a hidden draft may lack both; listing
 *   needs them, see listingBlockers).
 * - Without `stored` (new product): a given `slug` must pass slugProblem; every image is checked in full.
 * - With `stored`: `slug`, when given, must be the stored one (Story 2.5 «Slug fest»). An image with a known id
 *   keeps ext, width and height of the stored image and takes alt and `rendering` from the form; an image with
 *   an unknown valid id is new (Story 2.5): checked in full, never marked as rendering, size provisional until
 *   the API reads it from the file. An id twice fails `images`.
 * Listing rules (price, image, description, PLATZHALTER, renderings) are a separate step: listingBlockers.
 */
export function checkProductInput(input: unknown, stored?: StoredProduct): InputCheck {
  const bad = (): InputCheck => ({ ok: false, code: 'invalid_request', fields: [] });
  if (!isRecord(input) || unknownKeys(input, INPUT_KEYS)) return bad();
  if (input.slug !== undefined && typeof input.slug !== 'string') return bad();
  for (const key of ['name', 'short', 'description'] as const) {
    const value = input[key];
    if (isRecord(value) && unknownKeys(value, langs)) return bad();
  }
  if (Array.isArray(input.images) && input.images.some((i) => isRecord(i) && unknownKeys(i, STORED_IMAGE_KEYS))) return bad();
  if (Array.isArray(input.images) && input.images.some((i) => isRecord(i) && isRecord(i.alt) && unknownKeys(i.alt, langs))) return bad();

  const fields: string[] = [];
  if (typeof input.slug === 'string' && (stored ? input.slug !== stored.slug : slugProblem(input.slug) !== undefined)) fields.push('slug');
  const { order, status, price } = input;
  if (order !== undefined && (typeof order !== 'number' || !Number.isInteger(order) || order < 0 || order > LIMITS.orderMax)) fields.push('order');
  if (!productStatuses.includes(status as ProductStatus)) fields.push('status');
  if (price !== null && (typeof price !== 'number' || !Number.isInteger(price) || price < LIMITS.priceMin || price > LIMITS.priceMax)) {
    fields.push('price');
  }
  // Story 2.6: the key is required (a form without it is an old client), null or 0..shippingMax Rappen.
  const shipping = input.shipping;
  if (shipping !== null && !isShippingAmount(shipping)) fields.push('shipping');
  // Artikelgruppen: optional; distinct slugs (whether the groups exist is the API's check).
  if (input.groups !== undefined && !isGroupList(input.groups)) fields.push('groups');

  const texts = (field: string, value: unknown, max: number): Record<Lang, string> => {
    const out = { de: '', en: '' };
    for (const lang of langs) {
      const text = isRecord(value) ? value[lang] : undefined;
      if (typeof text !== 'string' || text.trim() === '' || text.trim().length > max) fields.push(`${field}.${lang}`);
      else out[lang] = text.trim();
    }
    return out;
  };
  const name = texts('name', input.name, LIMITS.name);
  const short = texts('short', input.short, LIMITS.short);

  const description = { de: [] as string[], en: [] as string[] };
  for (const lang of langs) {
    const paragraphs = isRecord(input.description) ? input.description[lang] : undefined;
    if (
      !Array.isArray(paragraphs) ||
      paragraphs.length > LIMITS.paragraphs ||
      paragraphs.some((p) => typeof p !== 'string' || p.trim() === '' || p.trim().length > LIMITS.paragraph)
    ) {
      fields.push(`description.${lang}`);
    } else {
      description[lang] = paragraphs.map((p: string) => p.trim());
    }
  }

  const images: StoredImage[] = [];
  const newImageIds: string[] = [];
  if (!Array.isArray(input.images) || input.images.length > MAX_IMAGES) {
    fields.push('images');
  } else {
    input.images.forEach((entry, i) => {
      const path = `images[${i}]`;
      if (!isRecord(entry)) {
        fields.push(path);
        return;
      }
      const before = fields.length;
      const known = stored?.images.find((image) => image.id === entry.id);
      if (entry.rendering !== undefined && entry.rendering !== true && entry.rendering !== false) fields.push(`${path}.rendering`);
      if (known) {
        const alt = texts(`${path}.alt`, entry.alt, LIMITS.alt);
        if (fields.length === before) {
          const { rendering: _old, ...rest } = known;
          images.push({ ...rest, alt, ...(entry.rendering === true ? { rendering: true as const } : {}) });
        }
        return;
      }
      if (typeof entry.id !== 'string' || !IMAGE_ID.test(entry.id)) fields.push(`${path}.id`);
      if (!imageExts.includes(entry.ext as ImageExt)) fields.push(`${path}.ext`);
      if (!positiveInt(entry.width) || !positiveInt(entry.height)) fields.push(`${path}.size`);
      const alt = texts(`${path}.alt`, entry.alt, LIMITS.alt);
      if (fields.length === before) {
        newImageIds.push(entry.id as string);
        images.push({
          id: entry.id as string,
          ext: entry.ext as ImageExt,
          width: entry.width as number,
          height: entry.height as number,
          alt,
          // A new image is never marked as rendering (Story 2.5 «Neues Bild ohne Markierung»); without a stored
          // product (file check) the flag stays as given.
          ...(!stored && entry.rendering === true ? { rendering: true as const } : {}),
        });
      }
    });
    const ids = input.images.map((entry) => (isRecord(entry) ? entry.id : undefined)).filter((id) => typeof id === 'string');
    if (new Set(ids).size !== ids.length) fields.push('images');
  }

  if (fields.length > 0) return { ok: false, code: 'invalid_product', fields: [...new Set(fields)] };
  const kept = new Set(images.map((image) => image.id));
  return {
    ok: true,
    value: {
      ...(order !== undefined ? { order: order as number } : {}),
      status: status as ProductStatus,
      price: price as number | null,
      shipping: shipping as number | null,
      name,
      short,
      description,
      images,
      ...(input.groups !== undefined ? { groups: [...(input.groups as string[])].sort() } : {}),
    },
    newImageIds,
    removedImages: stored ? stored.images.filter((image) => !kept.has(image.id)) : [],
  };
}

/** What listingBlockers reads: a stored product, a public one or a product file. */
export interface ListingCandidate {
  readonly status: ProductStatus;
  readonly price: number | null;
  /** Story 2.6; left out counts as DEFAULT_SHIPPING (shippingOf). */
  readonly shipping?: number | null;
  readonly name: Record<Lang, string>;
  readonly short: Record<Lang, string>;
  readonly description: Record<Lang, readonly string[]>;
  readonly images: readonly { readonly alt: Record<Lang, string>; readonly rendering?: boolean }[];
}

/**
 * The placeholder marker of the release gate. Assembled at run time (reversed: minifiers fold a plain join)
 * so the literal never lands in a client bundle (site/dist/_astro/*.js): the gate scans every built file
 * for it and would otherwise block www for good.
 */
export const PLACEHOLDER_MARKER = Array.from('RETLAHZTALP').reverse().join('');

/**
 * Field paths that keep a product from being listed (status visible or sold-out, AD-38 as cut by Story 2.4):
 * - `price`: visible without price (a sold-out product may stay without price, the shop shows no amount);
 * - `shipping`: listed without shipping amount (Story 2.6, E04-REQ-104);
 * - `description.de` / `description.en` without a paragraph and `images` without an image (Story 2.5,
 *   E04-REQ-90: a hidden draft may lack both, a listed product may not);
 * - with wwwRules (stage prod only): the marker PLATZHALTER in a text or alt text (`name.de`,
 *   `description.en`, `images[0].alt.de`) and an image marked as 3D rendering (`images[0].rendering`).
 * A hidden product is never blocked.
 */
export function listingBlockers(product: ListingCandidate, options: { readonly wwwRules: boolean }): string[] {
  if (product.status === 'hidden') return [];
  const fields: string[] = [];
  if (product.status === 'visible' && product.price === null) fields.push('price');
  if (shippingOf(product) === null) fields.push('shipping');
  for (const lang of langs) if (product.description[lang].length === 0) fields.push(`description.${lang}`);
  if (product.images.length === 0) fields.push('images');
  if (!options.wwwRules) return fields;
  const marked = (text: string) => text.includes(PLACEHOLDER_MARKER);
  for (const lang of langs) {
    if (marked(product.name[lang])) fields.push(`name.${lang}`);
    if (marked(product.short[lang])) fields.push(`short.${lang}`);
    if (product.description[lang].some(marked)) fields.push(`description.${lang}`);
  }
  product.images.forEach((image, i) => {
    for (const lang of langs) if (marked(image.alt[lang])) fields.push(`images[${i}].alt.${lang}`);
    if (image.rendering === true) fields.push(`images[${i}].rendering`);
  });
  return fields;
}

/** Orderable on a stage: visible with price, and (www) no listing blocker (E04-REQ-76). */
export function isOrderableOn(product: ListingCandidate, options: { readonly wwwRules: boolean }): boolean {
  return isOrderable(product) && listingBlockers(product, options).length === 0;
}

/** Object key of an image variant in the shop bucket: data/shop/img/<slug>/<id>-l.<ext>. */
export function imageKey(slug: string, image: { readonly id: string; readonly ext: string }, variant: 'l' | 's'): string {
  return `data/shop/img/${slug}/${image.id}-${variant}.${image.ext}`;
}

/** Public URL of an image variant: /data/shop/img/<slug>/<id>-s.<ext>. */
export function imageUrl(slug: string, image: { readonly id: string; readonly ext: string }, variant: 'l' | 's'): string {
  return `/${imageKey(slug, image, variant)}`;
}

export interface PublicImage {
  readonly src: string;
  readonly srcSmall: string;
  readonly width: number;
  readonly height: number;
  readonly alt: Record<Lang, string>;
}

/** A listed product of the public catalogue (contract PublicCatalog). */
export interface PublicProduct {
  readonly slug: string;
  readonly order: number;
  readonly status: 'visible' | 'sold-out';
  /** Rappen without shipping, or null for a sold-out product without price (Story 2.4 deviation 2). */
  readonly price: number | null;
  /** Shipping in Rappen (Story 2.6), always a number for a listed product. */
  readonly shipping: number;
  readonly name: Record<Lang, string>;
  readonly short: Record<Lang, string>;
  readonly description: Record<Lang, readonly string[]>;
  readonly images: readonly PublicImage[];
  /**
   * Artikelgruppen: slugs of the visible groups of the product, in group order. A catalogue published before the
   * groups has none: parsePublicCatalog then counts every product in INITIAL_GROUP (like the migration).
   */
  readonly groups: readonly string[];
}

/** Artikelgruppen: a visible group of the public catalogue (hidden groups are left out). */
export interface PublicGroup {
  readonly slug: string;
  readonly order: number;
  readonly name: Record<Lang, string>;
  /** Text of the tile on /<lang>/shop/. */
  readonly short: Record<Lang, string>;
  /** Paragraphs of the group page, none allowed. */
  readonly description: Record<Lang, readonly string[]>;
  /** Optional ('' = from the name). */
  readonly seoTitle: Record<Lang, string>;
  /** Optional ('' = from the short text). */
  readonly seoDescription: Record<Lang, string>;
  readonly image: PublicImage | null;
}

/**
 * /data/shop/products.json. `hidden` lists hidden slugs only (checkout «Nicht mehr im Shop.», deviation 3).
 * Artikelgruppen extend the file without a new schema: `groups` (visible groups by order) and `groups` per
 * product. Readers before the groups ignore both; a file without `groups` (published before) parses with
 * groups undefined, and the build then takes the groups of content/groups/.
 */
export interface PublicCatalog {
  readonly schema: 1;
  readonly revision: number;
  readonly generatedAt: string;
  readonly products: readonly PublicProduct[];
  readonly hidden: readonly string[];
  readonly groups?: readonly PublicGroup[];
}

export function byOrder(a: { order: number; slug: string }, b: { order: number; slug: string }): number {
  return a.order - b.order || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0);
}

/** The public image of a stored image of a product or group (both live below data/shop/img/<slug>/). */
function publicImage(slug: string, image: StoredImage): PublicImage {
  return {
    src: imageUrl(slug, image, 'l'),
    srcSmall: imageUrl(slug, image, 's'),
    width: image.width,
    height: image.height,
    alt: { de: image.alt.de, en: image.alt.en },
  };
}

/** Artikelgruppen: the visible groups of the records by order, never version, log data or hidden groups. */
export function toPublicGroups(groups: readonly StoredGroup[]): PublicGroup[] {
  return groups
    .filter((g) => g.status === 'visible')
    .slice()
    .sort(byOrder)
    .map((g) => ({
      slug: g.slug,
      order: g.order,
      name: { de: g.name.de, en: g.name.en },
      short: { de: g.short.de, en: g.short.en },
      description: { de: [...g.description.de], en: [...g.description.en] },
      seoTitle: { de: g.seoTitle.de, en: g.seoTitle.en },
      seoDescription: { de: g.seoDescription.de, en: g.seoDescription.en },
      image: g.image ? publicImage(g.slug, g.image) : null,
    }));
}

/**
 * The public catalogue of all records: only visible and sold-out, by order, image URLs instead of keys,
 * never version, updatedBy, createdAt, rendering or the log; hidden products only as slug.
 */
export function toPublicCatalog(products: readonly StoredProduct[], revision: number, now: Date, groups?: readonly StoredGroup[]): PublicCatalog {
  const publicGroups = groups ? toPublicGroups(groups) : undefined;
  // A product names only visible groups, in group order (a hidden or deleted group drops out).
  const groupRank = new Map((publicGroups ?? []).map((g, i) => [g.slug, i]));
  const productGroups = (p: StoredProduct) =>
    groupsOf(p)
      .filter((slug) => groupRank.has(slug))
      .sort((a, b) => groupRank.get(a)! - groupRank.get(b)!);
  const listed = products
    .filter((p): p is StoredProduct & { status: 'visible' | 'sold-out' } => p.status !== 'hidden')
    .slice()
    .sort(byOrder)
    .map(
      (p): PublicProduct => ({
        slug: p.slug,
        order: p.order,
        status: p.status,
        price: p.price,
        shipping: shippingOf(p) ?? DEFAULT_SHIPPING,
        name: { de: p.name.de, en: p.name.en },
        short: { de: p.short.de, en: p.short.en },
        description: { de: [...p.description.de], en: [...p.description.en] },
        images: p.images.map((image) => publicImage(p.slug, image)),
        groups: publicGroups ? productGroups(p) : [],
      }),
    );
  const hidden = products
    .filter((p) => p.status === 'hidden')
    .map((p) => p.slug)
    .sort();
  return { schema: 1, revision, generatedAt: now.toISOString(), products: listed, hidden, ...(publicGroups ? { groups: publicGroups } : {}) };
}

const IMAGE_SRC = /^\/data\/shop\/img\/[a-z0-9-]+\/[0-9A-Za-z_-]+\.(?:webp|jpg|png)$/;

function textPair(value: unknown): value is Record<Lang, string> {
  return isRecord(value) && langs.every((lang) => typeof value[lang] === 'string');
}

function paragraphPair(value: unknown): value is Record<Lang, string[]> {
  return isRecord(value) && langs.every((lang) => Array.isArray(value[lang]) && (value[lang] as unknown[]).every((x) => typeof x === 'string'));
}

function parsePublicImage(i: unknown): PublicImage | undefined {
  if (!isRecord(i) || typeof i.src !== 'string' || typeof i.srcSmall !== 'string') return undefined;
  if (!IMAGE_SRC.test(i.src) || !IMAGE_SRC.test(i.srcSmall)) return undefined;
  if (!positiveInt(i.width) || !positiveInt(i.height) || !textPair(i.alt)) return undefined;
  return { src: i.src, srcSmall: i.srcSmall, width: i.width, height: i.height, alt: { de: i.alt.de, en: i.alt.en } };
}

/** Artikelgruppen: the groups of a catalogue file; undefined when one of them is not a valid group. */
export function parsePublicGroups(json: unknown): PublicGroup[] | undefined {
  if (!Array.isArray(json)) return undefined;
  const groups: PublicGroup[] = [];
  for (const g of json as unknown[]) {
    if (!isRecord(g) || typeof g.slug !== 'string' || !SLUG.test(g.slug)) return undefined;
    if (typeof g.order !== 'number' || !Number.isInteger(g.order)) return undefined;
    if (!textPair(g.name) || !textPair(g.short) || !paragraphPair(g.description)) return undefined;
    const seoTitle = g.seoTitle === undefined ? { de: '', en: '' } : g.seoTitle;
    const seoDescription = g.seoDescription === undefined ? { de: '', en: '' } : g.seoDescription;
    if (!textPair(seoTitle) || !textPair(seoDescription)) return undefined;
    let image: PublicImage | null = null;
    if (g.image !== undefined && g.image !== null) {
      const parsed = parsePublicImage(g.image);
      if (!parsed) return undefined;
      image = parsed;
    }
    groups.push({
      slug: g.slug,
      order: g.order,
      name: { de: g.name.de, en: g.name.en },
      short: { de: g.short.de, en: g.short.en },
      description: { de: [...g.description.de], en: [...g.description.en] },
      seoTitle: { de: seoTitle.de, en: seoTitle.en },
      seoDescription: { de: seoDescription.de, en: seoDescription.en },
      image,
    });
  }
  if (new Set(groups.map((g) => g.slug)).size !== groups.length) return undefined;
  return groups;
}

/**
 * Checks a parsed /data/shop/products.json (build and browser). Returns undefined when the file is not a
 * catalogue of schema 1, so a page keeps its built state rather than showing half a catalogue.
 */
export function parsePublicCatalog(json: unknown): PublicCatalog | undefined {
  if (!isRecord(json) || json.schema !== 1 || !Number.isInteger(json.revision) || typeof json.generatedAt !== 'string') return undefined;
  if (!Array.isArray(json.products)) return undefined;
  const groups = json.groups === undefined ? undefined : parsePublicGroups(json.groups);
  if (json.groups !== undefined && !groups) return undefined;
  const hidden = json.hidden === undefined ? [] : json.hidden;
  if (!Array.isArray(hidden) || hidden.some((s) => typeof s !== 'string' || !SLUG.test(s))) return undefined;
  const products: PublicProduct[] = [];
  for (const p of json.products as unknown[]) {
    if (!isRecord(p) || typeof p.slug !== 'string' || !SLUG.test(p.slug)) return undefined;
    if (typeof p.order !== 'number' || !Number.isInteger(p.order)) return undefined;
    if (p.status !== 'visible' && p.status !== 'sold-out') return undefined;
    if (p.price !== null && !(typeof p.price === 'number' && Number.isInteger(p.price) && p.price > 0)) return undefined;
    // Story 2.6: a catalogue published before 2.6 has no shipping; it counts as DEFAULT_SHIPPING.
    if (p.shipping !== undefined && !isShippingAmount(p.shipping)) return undefined;
    if (!textPair(p.name) || !textPair(p.short)) return undefined;
    const d = p.description;
    if (!isRecord(d) || !langs.every((lang) => Array.isArray(d[lang]) && (d[lang] as unknown[]).every((x) => typeof x === 'string'))) {
      return undefined;
    }
    if (!Array.isArray(p.images) || p.images.length === 0 || p.images.length > MAX_IMAGES) return undefined;
    const images: PublicImage[] = [];
    for (const i of p.images as unknown[]) {
      const image = parsePublicImage(i);
      if (!image) return undefined;
      images.push(image);
    }
    // Artikelgruppen: a file with groups names them per product (unknown slugs drop out); a file published before
    // the groups counts every product in INITIAL_GROUP, like the migration groups-outdoor-initial.
    if (p.groups !== undefined && !(Array.isArray(p.groups) && p.groups.every((s) => typeof s === 'string'))) return undefined;
    const known = groups ? new Set(groups.map((g) => g.slug)) : undefined;
    const productGroups = known ? ((p.groups ?? []) as string[]).filter((s) => known.has(s)) : ((p.groups as string[] | undefined) ?? [INITIAL_GROUP]);
    products.push({
      slug: p.slug,
      order: p.order,
      status: p.status,
      price: p.price as number | null,
      shipping: p.shipping === undefined ? DEFAULT_SHIPPING : p.shipping,
      name: { de: p.name.de, en: p.name.en },
      short: { de: p.short.de, en: p.short.en },
      description: { de: [...(d.de as string[])], en: [...(d.en as string[])] },
      images,
      groups: [...new Set(productGroups)],
    });
  }
  return {
    schema: 1,
    revision: json.revision as number,
    generatedAt: json.generatedAt,
    products,
    hidden: [...hidden] as string[],
    ...(groups ? { groups } : {}),
  };
}
