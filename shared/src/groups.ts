// Artikelgruppen: products are sorted into groups (a product may be in several groups or in none). Each visible
// group has its own entry page /<lang>/shop/<slug>/ (same slug in both languages, fixed after creation); the shop
// start page /<lang>/shop/ shows only the group tiles. Groups are records GROUP/<slug> in the orders table, edited
// in /admin/gruppen, published with the products in /data/shop/products.json (see PublicCatalog). Seed files:
// content/groups/<slug>.json. One check for API, seed, build fallback and the admin pre-check, like products.ts.
// No Astro, no Node API: this module also runs in the browser (admin).
import {
  IMAGE_ID,
  imageExts,
  isRecord,
  langs,
  LIMITS,
  PLACEHOLDER_MARKER,
  SLUG,
  slugProblem,
  type ImageExt,
  type Lang,
  type StoredImage,
} from './products.ts';

/** Code values in English; the admin shows «Sichtbar» / «Verborgen». */
export const groupStatuses = ['visible', 'hidden'] as const;
export type GroupStatus = (typeof groupStatuses)[number];

/** Limits of the group form (name and short text like a product; SEO texts as search engines show them). */
export const GROUP_LIMITS = {
  name: LIMITS.name,
  short: LIMITS.short,
  paragraphs: LIMITS.paragraphs,
  paragraph: LIMITS.paragraph,
  seoTitle: 70,
  seoDescription: 160,
  alt: LIMITS.alt,
  orderMax: LIMITS.orderMax,
  groups: LIMITS.groups,
} as const;

/** The form of the admin page «Gruppe» (POST and PUT body), checked. */
export interface GroupInput {
  readonly order?: number;
  readonly status: GroupStatus;
  readonly name: Record<Lang, string>;
  /** Text of the tile on the shop start page. */
  readonly short: Record<Lang, string>;
  /** Paragraphs of the group page (0 to 8). */
  readonly description: Record<Lang, readonly string[]>;
  /** '' = the page title comes from the name. */
  readonly seoTitle: Record<Lang, string>;
  /** '' = the meta description comes from the short text. */
  readonly seoDescription: Record<Lang, string>;
  /** The one group image (same upload pipeline as product images), or null. */
  readonly image: StoredImage | null;
}

/** A group record GROUP/<slug>. */
export interface StoredGroup extends GroupInput {
  readonly slug: string;
  readonly order: number;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** Cognito user name or "seed". */
  readonly updatedBy: string;
}

export type GroupInputCheck =
  | {
      readonly ok: true;
      readonly value: GroupInput;
      /** Id of a new image (not the stored one); the API checks its files. */
      readonly newImageId?: string;
      /** The stored image the form no longer names (removed or replaced); deleted after the commit. */
      readonly removedImage?: StoredImage;
    }
  | { readonly ok: false; readonly code: 'invalid_request' | 'invalid_group'; readonly fields: string[] };

const GROUP_INPUT_KEYS = ['slug', 'order', 'status', 'name', 'short', 'description', 'seoTitle', 'seoDescription', 'image'];
const GROUP_IMAGE_KEYS = ['id', 'ext', 'width', 'height', 'alt'];

const unknownKeys = (value: Record<string, unknown>, allowed: readonly string[]) => Object.keys(value).some((key) => !allowed.includes(key));
const positiveInt = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1;

/**
 * Checks the whole group form against the limits. Returns the field paths that fail (`name.de`, `seoTitle.en`,
 * `image.alt.de`, `slug`, …) or invalid_request for a body that is not a form. Texts are trimmed.
 * - name and short: required in both languages; description: 0 to 8 paragraphs; seoTitle / seoDescription:
 *   optional (left out or '' = derived), at most 70 / 160 characters.
 * - Without `stored` (new group): a given slug must pass slugProblem (format, reserved pages, «neu»); a given
 *   image is checked in full. With `stored`: the slug, when given, must be the stored one; the stored image (same
 *   id) keeps ext and size and takes the alt texts; another valid id is a new upload, checked in full.
 */
export function checkGroupInput(input: unknown, stored?: StoredGroup): GroupInputCheck {
  const bad = (): GroupInputCheck => ({ ok: false, code: 'invalid_request', fields: [] });
  if (!isRecord(input) || unknownKeys(input, GROUP_INPUT_KEYS)) return bad();
  if (input.slug !== undefined && typeof input.slug !== 'string') return bad();
  for (const key of ['name', 'short', 'description', 'seoTitle', 'seoDescription'] as const) {
    const value = input[key];
    if (isRecord(value) && unknownKeys(value, langs)) return bad();
  }
  if (isRecord(input.image) && (unknownKeys(input.image, GROUP_IMAGE_KEYS) || (isRecord(input.image.alt) && unknownKeys(input.image.alt, langs)))) return bad();

  const fields: string[] = [];
  if (typeof input.slug === 'string' && (stored ? input.slug !== stored.slug : slugProblem(input.slug) !== undefined)) fields.push('slug');
  const { order, status } = input;
  if (order !== undefined && (typeof order !== 'number' || !Number.isInteger(order) || order < 0 || order > GROUP_LIMITS.orderMax)) fields.push('order');
  if (!groupStatuses.includes(status as GroupStatus)) fields.push('status');

  const texts = (field: string, value: unknown, max: number, optional = false): Record<Lang, string> => {
    const out = { de: '', en: '' };
    for (const lang of langs) {
      const text = isRecord(value) ? value[lang] : optional && value === undefined ? '' : undefined;
      const ok = typeof text === 'string' && (optional || text.trim() !== '') && text.trim().length <= max;
      if (!ok) fields.push(`${field}.${lang}`);
      else out[lang] = text.trim();
    }
    return out;
  };
  const name = texts('name', input.name, GROUP_LIMITS.name);
  const short = texts('short', input.short, GROUP_LIMITS.short);
  const seoTitle = texts('seoTitle', input.seoTitle, GROUP_LIMITS.seoTitle, true);
  const seoDescription = texts('seoDescription', input.seoDescription, GROUP_LIMITS.seoDescription, true);

  const description = { de: [] as string[], en: [] as string[] };
  for (const lang of langs) {
    const paragraphs = isRecord(input.description) ? input.description[lang] : input.description === undefined ? [] : undefined;
    if (
      !Array.isArray(paragraphs) ||
      paragraphs.length > GROUP_LIMITS.paragraphs ||
      paragraphs.some((p) => typeof p !== 'string' || p.trim() === '' || p.trim().length > GROUP_LIMITS.paragraph)
    ) {
      fields.push(`description.${lang}`);
    } else {
      description[lang] = paragraphs.map((p: string) => p.trim());
    }
  }

  let image: StoredImage | null = null;
  let newImageId: string | undefined;
  const entry = input.image ?? null;
  if (entry !== null) {
    if (!isRecord(entry)) fields.push('image');
    else {
      const before = fields.length;
      const known = stored?.image && stored.image.id === entry.id ? stored.image : undefined;
      const alt = texts('image.alt', entry.alt, GROUP_LIMITS.alt);
      if (known) {
        if (fields.length === before) image = { ...known, alt };
      } else {
        if (typeof entry.id !== 'string' || !IMAGE_ID.test(entry.id)) fields.push('image.id');
        if (!imageExts.includes(entry.ext as ImageExt)) fields.push('image.ext');
        if (!positiveInt(entry.width) || !positiveInt(entry.height)) fields.push('image.size');
        if (fields.length === before) {
          newImageId = entry.id as string;
          image = { id: entry.id as string, ext: entry.ext as ImageExt, width: entry.width as number, height: entry.height as number, alt };
        }
      }
    }
  }

  if (fields.length > 0) return { ok: false, code: 'invalid_group', fields: [...new Set(fields)] };
  const removed = stored?.image && stored.image.id !== image?.id ? stored.image : undefined;
  return {
    ok: true,
    value: {
      ...(order !== undefined ? { order: order as number } : {}),
      status: status as GroupStatus,
      name,
      short,
      description,
      seoTitle,
      seoDescription,
      image,
    },
    ...(newImageId ? { newImageId } : {}),
    ...(removed ? { removedImage: removed } : {}),
  };
}

/**
 * Field paths that keep a group from being visible on www (stage prod): the marker PLATZHALTER in a text or the
 * alt text of the image (like listingBlockers of a product). A hidden group, or any group without wwwRules, is
 * never blocked: a group needs neither image nor description (the tile has a designed fallback).
 */
export function groupListingBlockers(group: Pick<GroupInput, 'status' | 'name' | 'short' | 'description' | 'seoTitle' | 'seoDescription' | 'image'>, options: { readonly wwwRules: boolean }): string[] {
  if (group.status === 'hidden' || !options.wwwRules) return [];
  const marked = (text: string) => text.includes(PLACEHOLDER_MARKER);
  const fields: string[] = [];
  for (const lang of langs) {
    for (const field of ['name', 'short', 'seoTitle', 'seoDescription'] as const) if (marked(group[field][lang])) fields.push(`${field}.${lang}`);
    if (group.description[lang].some(marked)) fields.push(`description.${lang}`);
    if (group.image && marked(group.image.alt[lang])) fields.push(`image.alt.${lang}`);
  }
  return fields;
}

// --- Seed files content/groups/<slug>.json -------------------------------------------------------------------

/** Keys of a group file; any other key fails the build. Groups of the seed have no image. */
export const GROUP_FILE_KEYS = ['slug', 'order', 'status', 'name', 'short', 'description', 'seoTitle', 'seoDescription'];

function groupFail(file: string, message: string): never {
  throw new Error(`content/groups/${file}: ${message}`);
}

/** Checks one group file (file name = slug, not reserved, known keys, the form rules of checkGroupInput). */
export function validateGroupData(fileName: string, data: unknown): Omit<StoredGroup, 'version' | 'createdAt' | 'updatedAt' | 'updatedBy'> {
  const file = `${fileName}.json`;
  if (!isRecord(data)) groupFail(file, 'must be a JSON object');
  const unknown = Object.keys(data).filter((key) => !GROUP_FILE_KEYS.includes(key));
  if (unknown.length > 0) groupFail(file, `unknown key(s) ${unknown.map((k) => `"${k}"`).join(', ')}, allowed: ${GROUP_FILE_KEYS.join(', ')}`);
  if (typeof data.slug !== 'string' || !SLUG.test(data.slug)) groupFail(file, 'slug must be lower case letters, digits and dashes');
  if (data.slug !== fileName) groupFail(file, `slug "${data.slug}" must equal the file name "${fileName}"`);
  if (slugProblem(data.slug) === 'reserved') groupFail(file, `slug "${data.slug}" is reserved for a page`);
  if (typeof data.order !== 'number' || !Number.isInteger(data.order)) groupFail(file, 'order must be an integer');
  const { slug: _slug, ...form } = data;
  const checked = checkGroupInput({ ...form, image: null });
  if (!checked.ok) groupFail(file, `fails the group checks: ${checked.fields.join(', ') || 'unknown key'}`);
  return { ...checked.value, slug: data.slug, order: data.order };
}
