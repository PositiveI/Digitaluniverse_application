// Seed mapping of content/products/ (AD-40, Story 2.4): the four product files become product records
// PRODUCT/<slug>. Used by the seed custom resource (data bundled by infra/lib/api-data.ts) and by the
// site build when no public catalogue is available (fallback, AD-35), so both use the same image URLs.
// Node only (fs, crypto).
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { groupListingBlockers, validateGroupData, type StoredGroup } from './groups.ts';
import { imageKey, listingBlockers, toPublicCatalog, toPublicGroups, validateProductData, type PublicCatalog, type StoredImage, type StoredProduct } from './products.ts';

/** Who wrote a seeded record (log entry «by», record «updatedBy»); the admin shows «Übernahme». */
export const SEED_ACTOR = 'seed';
/** Version of the seed data; the custom resource only seeds again when this grows (AD-40). */
export const SEED_VERSION = 1;
/**
 * Version of the group seed (Artikelgruppen, content/groups/): its own marker SEED/groups, so the groups are
 * seeded once on stages whose products were seeded long ago.
 */
export const GROUP_SEED_VERSION = 1;

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Width and height from the IHDR chunk of a PNG file. Throws for anything else. */
export function pngSize(bytes: Uint8Array): { width: number; height: number } {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const ihdr = String.fromCharCode(...bytes.subarray(12, 16));
  if (bytes.length < 24 || signature.some((b, i) => bytes[i] !== b) || ihdr !== 'IHDR') throw new Error('not a PNG file');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/**
 * Deterministic image id of a seed image: 26 characters of the Crockford alphabet (pattern of
 * ProductImage.id) from a hash of slug and file name, first character 0–7 like a ULID. Seed and build
 * fallback therefore name the same objects (Story 2.4 deviation 6).
 */
export function seedImageId(slug: string, file: string): string {
  const hash = createHash('sha256').update(`${slug}/${file}`).digest();
  let id = CROCKFORD[hash[0] & 7];
  for (let i = 1; i < 26; i++) id += CROCKFORD[hash[i] & 31];
  return id;
}

export interface SeedImage {
  /** Object key in the shop bucket (data/shop/img/<slug>/<id>-l.png and -s.png get the same file). */
  readonly keys: readonly [string, string];
  readonly bytes: Buffer;
}

export interface SeedData {
  readonly products: StoredProduct[];
  readonly images: SeedImage[];
}

/**
 * The product records of content/products/*.json: version 1, updatedBy «seed», images as PNG with the
 * size from the PNG header. A product that may not be listed (listingBlockers: visible without price; with
 * wwwRules also PLATZHALTER or renderings) is stored hidden (AD-38, «Übernahme verbirgt»).
 */
export function seedProducts(contentDir: string, options: { wwwRules: boolean; now: Date }): SeedData {
  const dir = join(contentDir, 'products');
  const at = options.now.toISOString();
  const products: StoredProduct[] = [];
  const images: SeedImage[] = [];
  for (const name of readdirSync(dir).filter((n) => n.endsWith('.json')).sort()) {
    const data = validateProductData(name.replace(/\.json$/, ''), JSON.parse(readFileSync(join(dir, name), 'utf8')) as unknown);
    const stored: StoredImage[] = data.images.map((image) => {
      const bytes = readFileSync(join(dir, 'images', image.file));
      const size = pngSize(bytes);
      const entry: StoredImage = {
        id: seedImageId(data.slug, image.file),
        ext: 'png',
        width: size.width,
        height: size.height,
        alt: { de: image.alt.de, en: image.alt.en },
        ...(image.rendering ? { rendering: true as const } : {}),
      };
      images.push({ keys: [imageKey(data.slug, entry, 'l'), imageKey(data.slug, entry, 's')], bytes });
      return entry;
    });
    const product: StoredProduct = {
      slug: data.slug,
      order: data.order,
      status: data.status,
      price: data.price,
      shipping: data.shipping,
      name: data.name,
      short: data.short,
      description: { de: [...data.description.de], en: [...data.description.en] },
      images: stored,
      groups: [...data.groups].sort(),
      version: 1,
      createdAt: at,
      updatedAt: at,
      updatedBy: SEED_ACTOR,
    };
    products.push(listingBlockers(product, { wwwRules: options.wwwRules }).length > 0 ? { ...product, status: 'hidden' } : product);
  }
  return { products, images };
}

/**
 * Artikelgruppen: the group records of content/groups/*.json, by order: version 1, updatedBy «seed», no image.
 * A group that may not be visible (www rules: PLATZHALTER) is stored hidden, like a product.
 */
export function seedGroups(contentDir: string, options: { wwwRules: boolean; now: Date }): StoredGroup[] {
  const dir = join(contentDir, 'groups');
  if (!existsSync(dir)) return [];
  const at = options.now.toISOString();
  return readdirSync(dir)
    .filter((n) => n.endsWith('.json'))
    .sort()
    .map((name) => {
      const data = validateGroupData(name.replace(/.json$/, ''), JSON.parse(readFileSync(join(dir, name), 'utf8')) as unknown);
      const group: StoredGroup = { ...data, version: 1, createdAt: at, updatedAt: at, updatedBy: SEED_ACTOR };
      return groupListingBlockers(group, { wwwRules: options.wwwRules }).length > 0 ? { ...group, status: 'hidden' as const } : group;
    })
    .sort((a, b) => a.order - b.order || (a.slug < b.slug ? -1 : 1));
}

/**
 * The public catalogue of the seed mapping (revision 0): what the site builds from when no published
 * catalogue is available (DU_CATALOG_URL unset or 404, AD-35). Today every product is hidden there.
 */
export function fallbackCatalog(contentDir: string, options: { wwwRules: boolean; now: Date }): PublicCatalog {
  return toPublicCatalog(seedProducts(contentDir, options).products, 0, options.now, seedGroups(contentDir, options));
}

/**
 * Artikelgruppen: a published catalogue without groups (published before the groups existed, e.g. the live test
 * catalogue until the first deploy with groups) gets the groups of content/groups/ with the seed rules; its products
 * count in INITIAL_GROUP already (parsePublicCatalog). A catalogue with groups stays as it is.
 */
export function withSeedGroups(catalog: PublicCatalog, contentDir: string, options: { wwwRules: boolean; now: Date }): PublicCatalog {
  return catalog.groups ? catalog : { ...catalog, groups: toPublicGroups(seedGroups(contentDir, options)) };
}
