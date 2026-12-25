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

// ---------------------------------------------------------------------------------------------------
// Story 2.4 «Artikelpflege» (AD-33, AD-34, AD-38): products are records PRODUCT/<slug> in the orders table,
// edited in /admin/artikel; the public catalogue /data/shop/products.json is what the build, the shop
// pages, the checkout and the Windsports teaser read. One check for API, seed, build fallback,
// check:release, checkout and the admin pre-check.
// ---------------------------------------------------------------------------------------------------

/** Limits from contract.yaml (ProductInput, ProductImage). Price in Rappen: CHF 1.00 to 10'000.00. */
export const LIMITS = {
  name: 80,
  short: 200,
  alt: 200,
  paragraphs: 8,
  paragraph: 1500,
  priceMin: 100,
  priceMax: 1_000_000,
  orderMax: 100_000,
  products: 50,
} as const;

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
  /** Rappen incl. shipping in Switzerland; null = no price yet (only allowed while not visible). */
  readonly price: number | null;
  readonly name: Record<Lang, string>;
  readonly short: Record<Lang, string>;
  readonly description: Record<Lang, readonly string[]>;
  readonly images: readonly StoredImage[];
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
  | { readonly ok: true; readonly value: ProductInput }
  | { readonly ok: false; readonly code: 'invalid_request' | 'invalid_product'; readonly fields: string[] };

const INPUT_KEYS = ['slug', 'order', 'status', 'price', 'name', 'short', 'description', 'images'];
const STORED_IMAGE_KEYS = ['id', 'ext', 'width', 'height', 'alt', 'rendering'];

function unknownKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).some((key) => !allowed.includes(key));
}

function positiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

/**
 * Checks the whole form of the page «Artikel» (PUT body) against contract.yaml. Returns the field paths
 * that fail (`price`, `name.de`, `images[1].alt.en`, …) or `invalid_request` for a body that is not a
 * form (not an object, unknown key, slug not the stored one). With `stored` (Story 2.4: no image upload
 * yet) the images must be the stored ones in the same order; only `rendering` may change. Texts are
 * trimmed. Listing rules (price, PLATZHALTER, renderings) are a separate step: listingBlockers.
 */
export function checkProductInput(input: unknown, stored?: StoredProduct): InputCheck {
  const bad = (): InputCheck => ({ ok: false, code: 'invalid_request', fields: [] });
  if (!isRecord(input) || unknownKeys(input, INPUT_KEYS)) return bad();
  if (input.slug !== undefined && (typeof input.slug !== 'string' || (stored && input.slug !== stored.slug))) return bad();
  for (const key of ['name', 'short', 'description'] as const) {
    const value = input[key];
    if (isRecord(value) && unknownKeys(value, langs)) return bad();
  }
  if (Array.isArray(input.images) && input.images.some((i) => isRecord(i) && unknownKeys(i, STORED_IMAGE_KEYS))) return bad();
  if (Array.isArray(input.images) && input.images.some((i) => isRecord(i) && isRecord(i.alt) && unknownKeys(i.alt, langs))) return bad();

  const fields: string[] = [];
  const { order, status, price } = input;
  if (order !== undefined && (typeof order !== 'number' || !Number.isInteger(order) || order < 0 || order > LIMITS.orderMax)) fields.push('order');
  if (!productStatuses.includes(status as ProductStatus)) fields.push('status');
  if (price !== null && (typeof price !== 'number' || !Number.isInteger(price) || price < LIMITS.priceMin || price > LIMITS.priceMax)) {
    fields.push('price');
  }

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
      paragraphs.length === 0 ||
      paragraphs.length > LIMITS.paragraphs ||
      paragraphs.some((p) => typeof p !== 'string' || p.trim() === '' || p.trim().length > LIMITS.paragraph)
    ) {
      fields.push(`description.${lang}`);
    } else {
      description[lang] = paragraphs.map((p: string) => p.trim());
    }
  }

  const images: StoredImage[] = [];
  if (!Array.isArray(input.images) || input.images.length === 0 || input.images.length > MAX_IMAGES) {
    fields.push('images');
  } else if (stored) {
    // Story 2.4: same images, same order, same data; only the rendering flag may change.
    const same =
      input.images.length === stored.images.length &&
      input.images.every((entry, i) => {
        const old = stored.images[i];
        return (
          isRecord(entry) &&
          entry.id === old.id &&
          entry.ext === old.ext &&
          entry.width === old.width &&
          entry.height === old.height &&
          isRecord(entry.alt) &&
          entry.alt.de === old.alt.de &&
          entry.alt.en === old.alt.en &&
          (entry.rendering === undefined || entry.rendering === true || entry.rendering === false)
        );
      });
    if (!same) fields.push('images');
    else {
      input.images.forEach((entry, i) => {
        const { rendering: _old, ...rest } = stored.images[i];
        images.push({ ...rest, ...((entry as Record<string, unknown>).rendering === true ? { rendering: true as const } : {}) });
      });
    }
  } else {
    input.images.forEach((entry, i) => {
      const path = `images[${i}]`;
      if (!isRecord(entry)) {
        fields.push(path);
        return;
      }
      const before = fields.length;
      if (typeof entry.id !== 'string' || !IMAGE_ID.test(entry.id)) fields.push(`${path}.id`);
      if (!imageExts.includes(entry.ext as ImageExt)) fields.push(`${path}.ext`);
      if (!positiveInt(entry.width) || !positiveInt(entry.height)) fields.push(`${path}.size`);
      if (entry.rendering !== undefined && entry.rendering !== true && entry.rendering !== false) fields.push(`${path}.rendering`);
      const alt = texts(`${path}.alt`, entry.alt, LIMITS.alt);
      if (fields.length === before) {
        images.push({
          id: entry.id as string,
          ext: entry.ext as ImageExt,
          width: entry.width as number,
          height: entry.height as number,
          alt,
          ...(entry.rendering === true ? { rendering: true as const } : {}),
        });
      }
    });
    const ids = images.map((i) => i.id);
    if (new Set(ids).size !== ids.length) fields.push('images');
  }

  if (fields.length > 0) return { ok: false, code: 'invalid_product', fields: [...new Set(fields)] };
  return {
    ok: true,
    value: {
      ...(order !== undefined ? { order: order as number } : {}),
      status: status as ProductStatus,
      price: price as number | null,
      name,
      short,
      description,
      images,
    },
  };
}

/** What listingBlockers reads: a stored product, a public one or a product file. */
export interface ListingCandidate {
  readonly status: ProductStatus;
  readonly price: number | null;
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
 * - with wwwRules (stage prod only): the marker PLATZHALTER in a text or alt text (`name.de`,
 *   `description.en`, `images[0].alt.de`) and an image marked as 3D rendering (`images[0].rendering`).
 * A hidden product is never blocked.
 */
export function listingBlockers(product: ListingCandidate, options: { readonly wwwRules: boolean }): string[] {
  if (product.status === 'hidden') return [];
  const fields: string[] = [];
  if (product.status === 'visible' && product.price === null) fields.push('price');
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
  /** Rappen, or null for a sold-out product without price (Story 2.4 deviation 2). */
  readonly price: number | null;
  readonly name: Record<Lang, string>;
  readonly short: Record<Lang, string>;
  readonly description: Record<Lang, readonly string[]>;
  readonly images: readonly PublicImage[];
}

/** /data/shop/products.json. `hidden` lists hidden slugs only (checkout «Nicht mehr im Shop.», deviation 3). */
export interface PublicCatalog {
  readonly schema: 1;
  readonly revision: number;
  readonly generatedAt: string;
  readonly products: readonly PublicProduct[];
  readonly hidden: readonly string[];
}

function byOrder(a: { order: number; slug: string }, b: { order: number; slug: string }): number {
  return a.order - b.order || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0);
}

/**
 * The public catalogue of all records: only visible and sold-out, by order, image URLs instead of keys,
 * never version, updatedBy, createdAt, rendering or the log; hidden products only as slug.
 */
export function toPublicCatalog(products: readonly StoredProduct[], revision: number, now: Date): PublicCatalog {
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
        name: { de: p.name.de, en: p.name.en },
        short: { de: p.short.de, en: p.short.en },
        description: { de: [...p.description.de], en: [...p.description.en] },
        images: p.images.map((image) => ({
          src: imageUrl(p.slug, image, 'l'),
          srcSmall: imageUrl(p.slug, image, 's'),
          width: image.width,
          height: image.height,
          alt: { de: image.alt.de, en: image.alt.en },
        })),
      }),
    );
  const hidden = products
    .filter((p) => p.status === 'hidden')
    .map((p) => p.slug)
    .sort();
  return { schema: 1, revision, generatedAt: now.toISOString(), products: listed, hidden };
}

const IMAGE_SRC = /^\/data\/shop\/img\/[a-z0-9-]+\/[0-9A-Za-z_-]+\.(?:webp|jpg|png)$/;

function textPair(value: unknown): value is Record<Lang, string> {
  return isRecord(value) && langs.every((lang) => typeof value[lang] === 'string');
}

/**
 * Checks a parsed /data/shop/products.json (build and browser). Returns undefined when the file is not a
 * catalogue of schema 1, so a page keeps its built state rather than showing half a catalogue.
 */
export function parsePublicCatalog(json: unknown): PublicCatalog | undefined {
  if (!isRecord(json) || json.schema !== 1 || !Number.isInteger(json.revision) || typeof json.generatedAt !== 'string') return undefined;
  if (!Array.isArray(json.products)) return undefined;
  const hidden = json.hidden === undefined ? [] : json.hidden;
  if (!Array.isArray(hidden) || hidden.some((s) => typeof s !== 'string' || !SLUG.test(s))) return undefined;
  const products: PublicProduct[] = [];
  for (const p of json.products as unknown[]) {
    if (!isRecord(p) || typeof p.slug !== 'string' || !SLUG.test(p.slug)) return undefined;
    if (typeof p.order !== 'number' || !Number.isInteger(p.order)) return undefined;
    if (p.status !== 'visible' && p.status !== 'sold-out') return undefined;
    if (p.price !== null && !(typeof p.price === 'number' && Number.isInteger(p.price) && p.price > 0)) return undefined;
    if (!textPair(p.name) || !textPair(p.short)) return undefined;
    const d = p.description;
    if (!isRecord(d) || !langs.every((lang) => Array.isArray(d[lang]) && (d[lang] as unknown[]).every((x) => typeof x === 'string'))) {
      return undefined;
    }
    if (!Array.isArray(p.images) || p.images.length === 0 || p.images.length > MAX_IMAGES) return undefined;
    const images: PublicImage[] = [];
    for (const i of p.images as unknown[]) {
      if (!isRecord(i) || typeof i.src !== 'string' || typeof i.srcSmall !== 'string') return undefined;
      if (!IMAGE_SRC.test(i.src) || !IMAGE_SRC.test(i.srcSmall)) return undefined;
      if (!positiveInt(i.width) || !positiveInt(i.height) || !textPair(i.alt)) return undefined;
      images.push({ src: i.src, srcSmall: i.srcSmall, width: i.width, height: i.height, alt: { de: i.alt.de, en: i.alt.en } });
    }
    products.push({
      slug: p.slug,
      order: p.order,
      status: p.status,
      price: p.price as number | null,
      name: { de: p.name.de, en: p.name.en },
      short: { de: p.short.de, en: p.short.en },
      description: { de: [...(d.de as string[])], en: [...(d.en as string[])] },
      images,
    });
  }
  return { schema: 1, revision: json.revision as number, generatedAt: json.generatedAt, products, hidden: [...hidden] as string[] };
}
