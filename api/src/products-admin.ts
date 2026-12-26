// Artikelpflege (Stories 2.4 and 2.5, AD-33 to AD-39, contract.yaml /api/admin/products*, /api/admin/catalog/*):
// list, read, create, change, delete and reorder product records PRODUCT/<slug>, hand out presigned POSTs for
// image uploads straight into the shop bucket (AD-36) and publish the public catalogue.
// API Gateway checks the Cognito JWT before the Lambda runs (E04-REQ-79); this core trusts the route.
// Core without AWS: store, bucket and clock are injected, so tests call it directly; products-admin-lambda.ts
// wires it to DynamoDB, S3 and API Gateway. Error, body and routing patterns are copied from admin.ts on
// purpose (separate functions, AD-39).
// Deviations of the stories from arch/contract (the stories win):
// - 409 version_conflict instead of 412, 400 invalid_product / product_not_listable instead of 422 (2.4);
// - create and images (2.5): 400 product_exists [slug] and 400 catalog_full instead of 409/422, new codes
//   invalid_image_type, image_too_large, too_many_images, invalid_image;
// - the upload request carries `bytes` (size of the original file, at most 10 MB, E04-REQ-88) and `replaces`
//   (replace an image of a product with 3 images, E04-REQ-89); `contentType` is the type of the variants;
// - variant l has a long edge of 1400 px (not 1600); width/height of a new image come from the file l;
// - a hidden product may have no image and no description; listed needs both (product_not_listable);
// - create only with status hidden and no images (an upload needs the product);
// - a new image is always stored without rendering;
// - orphaned uploads (not named by any product, older than 24 h) are deleted after every publish here;
// - Story 2.6: `price` is Rappen without shipping; new field `shipping` (Rappen 0..1'000'000, null only while
//   hidden) in ProductInput/ProductAdmin, required key of the form (else invalid_product [shipping]), listed
//   without it → product_not_listable [shipping]; the log names `shipping` in `changed`.
// Artikelgruppen (same Lambda, same table and bucket): /api/admin/groups* lists, reads, creates, changes and
// deletes group records GROUP/<slug> (If-Match, 409 version_conflict, log GROUPLOG#<slug>, revision + 1, publish),
// hands out presigned POSTs for the one group image (same pipeline and checks as product images, objects below
// data/shop/img/<slug>/: group and product slugs never collide), and checks the `groups` of a product form against
// the stored groups. Codes: 400 slug_taken (a group slug equal to a product slug or the other way round),
// group_exists, groups_full, invalid_group, group_not_listable (PLATZHALTER on www), group_not_empty (delete while
// products still name the group, with the products in the answer).
// Logs hold only slug, action, versions and error code, never product texts.
import { checkGroupInput, groupListingBlockers, type StoredGroup } from '../../shared/src/groups.ts';
import {
  byOrder as catalogOrder,
  checkProductInput,
  groupsOf,
  EXT_TYPES,
  IMAGE_EDGE,
  imageExts,
  imageKey,
  isRecord,
  LIMITS,
  listingBlockers,
  MAX_IMAGES,
  MAX_UPLOAD_BYTES,
  MAX_VARIANT_BYTES,
  SLUG,
  SNIFFED_EXT,
  sniffImage,
  UPLOAD_TYPES,
  type ImageVariant,
  type StoredImage,
  type StoredProduct,
  type UploadType,
} from '../../shared/src/products.ts';
import { publishCatalog, type CatalogBucket, type CatalogSource, type PublishResult } from './catalog.ts';
import { respond, type HttpResponse } from './orders.ts';
import { ulid } from './ulid.ts';

/** Larger than the order body: a whole form with 2 × 8 paragraphs of up to 1500 characters. */
export const MAX_PRODUCT_BODY_BYTES = 64 * 1024;
/** Entries of GET …/history (newest first). */
export const HISTORY_LIMIT = 50;
/** A presigned upload is valid for 5 minutes (AD-36). */
export const UPLOAD_EXPIRES_SECONDS = 300;
/** Uploaded objects no product names are deleted after this age (AD-36). */
export const ORPHAN_AGE_MS = 24 * 60 * 60 * 1000;
/** Prefix of all image objects in the shop bucket. */
export const IMAGE_PREFIX = 'data/shop/img/';

export type ProductErrorCode =
  | 'invalid_request'
  | 'not_found'
  | 'version_conflict'
  | 'precondition_required'
  | 'invalid_product'
  | 'product_not_listable'
  | 'product_exists'
  | 'catalog_full'
  | 'invalid_image_type'
  | 'image_too_large'
  | 'too_many_images'
  | 'invalid_image'
  | 'publish_failed'
  | 'slug_taken'
  | 'group_exists'
  | 'groups_full'
  | 'invalid_group'
  | 'group_not_listable'
  | 'group_not_empty'
  | 'internal';

const MESSAGES: Record<ProductErrorCode, string> = {
  invalid_request: 'The request is malformed: JSON body with the documented keys only.',
  not_found: 'No product with this slug.',
  version_conflict: 'The product has changed since it was loaded (If-Match): reload it.',
  precondition_required: 'If-Match with the version of the product is required.',
  invalid_product: 'The product fails the checks, see fields.',
  product_not_listable: 'The product may not be listed with this status, see fields.',
  product_exists: 'A product with this slug exists already (the slug of a deleted product can be used again).',
  catalog_full: `The shop holds at most ${LIMITS.products} products.`,
  invalid_image_type: 'Only image/jpeg, image/png and image/webp can be uploaded.',
  image_too_large: `The original file may have at most ${MAX_UPLOAD_BYTES} bytes.`,
  too_many_images: 'The product has 3 images already: replace one (replaces) or remove one first.',
  invalid_image: 'An uploaded image is missing, incomplete or not the image type it claims, see fields.',
  publish_failed: 'The public catalogue could not be written, try again.',
  slug_taken: 'The slug is the address of a product or a group already (/<lang>/shop/<slug>/ is shared).',
  group_exists: 'A group with this slug exists already (the slug of a deleted group can be used again).',
  groups_full: `The shop holds at most ${LIMITS.groups} groups.`,
  invalid_group: 'The group fails the checks, see fields.',
  group_not_listable: 'The group may not be visible with these texts, see fields.',
  group_not_empty: 'Products are still assigned to the group: remove it from them first, see products.',
  internal: 'Internal error, try again.',
};

/** contract ProductLogEntry, plus the new order of a reorder (PRODUCTLOG#_catalog). */
export interface ProductLogEntry {
  readonly at: string;
  readonly action: 'create' | 'update' | 'delete' | 'reorder' | 'seed';
  readonly by: string;
  readonly fromVersion?: number;
  readonly toVersion?: number;
  readonly changed?: readonly string[];
  readonly before?: StoredProduct;
  readonly order?: readonly string[];
}

/** A deleted product as the list shows it (PRODUCTLOG#_deleted, Story 2.4 «Gelöschte sichtbar»). */
export interface DeletedProduct {
  readonly slug: string;
  readonly by: string;
  readonly at: string;
}

export type WriteResult = 'ok' | 'conflict';
export type CreateResult = 'ok' | 'exists';

/** One product of a reorder transaction: changed ones are written, the others only checked. */
export interface ReorderItem {
  readonly product: StoredProduct;
  readonly expectedVersion: number;
  readonly changed: boolean;
}

/** One entry of GROUPLOG#<slug> (Artikelgruppen, like ProductLogEntry). */
export interface GroupLogEntry {
  readonly at: string;
  readonly action: 'create' | 'update' | 'delete' | 'seed';
  readonly by: string;
  readonly fromVersion?: number;
  readonly toVersion?: number;
  readonly changed?: readonly string[];
  readonly before?: StoredGroup;
}

/** A deleted group (GROUPLOG#_deleted). */
export interface DeletedGroup {
  readonly slug: string;
  readonly by: string;
  readonly at: string;
}

/** Group records GROUP/<slug> (Artikelgruppen); every write with its log entry and revision + 1. */
export interface GroupStore {
  getGroup(slug: string): Promise<StoredGroup | undefined>;
  createGroup(group: StoredGroup, entry: GroupLogEntry): Promise<CreateResult>;
  updateGroup(next: StoredGroup, expectedVersion: number, entry: GroupLogEntry): Promise<WriteResult>;
  deleteGroup(slug: string, expectedVersion: number, entry: GroupLogEntry): Promise<WriteResult>;
  /** Newest first. */
  groupHistory(slug: string, limit: number): Promise<GroupLogEntry[]>;
  deletedGroups(): Promise<DeletedGroup[]>;
}

export interface ProductStore extends CatalogSource, GroupStore {
  getProduct(slug: string): Promise<StoredProduct | undefined>;
  /** Writes a new product under the condition attribute_not_exists(PK), with the log entry and revision + 1. */
  createProduct(product: StoredProduct, entry: ProductLogEntry): Promise<CreateResult>;
  /** Writes the product under the condition version = expectedVersion, with the log entry and revision + 1. */
  updateProduct(next: StoredProduct, expectedVersion: number, entry: ProductLogEntry): Promise<WriteResult>;
  /** Deletes under the condition version = expectedVersion, logs (with before), notes it in PRODUCTLOG#_deleted. */
  deleteProduct(slug: string, expectedVersion: number, entry: ProductLogEntry): Promise<WriteResult>;
  /** One transaction over all products, one log entry under PRODUCTLOG#_catalog. */
  reorder(items: readonly ReorderItem[], entry: ProductLogEntry): Promise<WriteResult>;
  /** Newest first. */
  history(slug: string, limit: number): Promise<ProductLogEntry[]>;
  deletedProducts(): Promise<DeletedProduct[]>;
}

/** What HeadObject and the first 64 KB (GetObject with Range) tell about an uploaded object. */
export interface ImageObject {
  readonly contentType: string;
  readonly size: number;
  readonly head: Uint8Array;
}

export interface ShopBucket extends CatalogBucket {
  /** Deletes every object below data/shop/img/<slug>/. */
  deleteImages(slug: string): Promise<void>;
  /** Presigned POST for exactly this key and type, 1 to MAX_VARIANT_BYTES bytes, IMAGE_CACHE_CONTROL, 5 minutes. */
  presignImageUpload(key: string, contentType: UploadType): Promise<{ url: string; fields: Record<string, string> }>;
  /** undefined when the object does not exist. */
  inspectImage(key: string): Promise<ImageObject | undefined>;
  deleteObjects(keys: readonly string[]): Promise<void>;
  /** Every object below data/shop/img/ with its last change. */
  listImages(): Promise<{ key: string; lastModified: Date }[]>;
}

export interface ProductLog {
  readonly level: 'info' | 'warn' | 'error';
  readonly event: string;
  readonly slug?: string;
  readonly action?: string;
  readonly fromVersion?: number;
  readonly toVersion?: number;
  readonly code?: string;
  readonly status?: number;
  readonly revision?: number;
}

export interface ProductsDeps {
  readonly store: ProductStore;
  readonly bucket: ShopBucket;
  readonly now: () => Date;
  /** Stage prod: PLATZHALTER and renderings keep a product from being listed (Story 2.4, E04-REQ-75). */
  readonly wwwRules: boolean;
  readonly log?: (entry: ProductLog) => void;
}

/** API Gateway HTTP API event (payload 2.0), the part the core reads; actor from the JWT claims. */
export interface ProductsRequest {
  readonly routeKey: string;
  readonly pathParameters?: Readonly<Record<string, string | undefined>>;
  readonly headers?: Readonly<Record<string, string | undefined>>;
  readonly body?: string | null;
  readonly isBase64Encoded?: boolean;
  /** Cognito user name (access token claim username, fallback sub). */
  readonly actor: string;
}

/** Who changed something (log «by», record «updatedBy»): Cognito user name of the access token, else sub. */
export function actorOf(event: { readonly requestContext?: { readonly authorizer?: { readonly jwt?: { readonly claims?: Record<string, unknown> } } } }): string {
  const claims = event.requestContext?.authorizer?.jwt?.claims ?? {};
  for (const key of ['username', 'cognito:username', 'sub']) {
    const value = claims[key];
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
  }
  return 'unknown';
}

const PRODUCT_FIELDS = ['order', 'status', 'price', 'shipping', 'name', 'short', 'description', 'images', 'groups'] as const;
const GROUP_FIELDS = ['order', 'status', 'name', 'short', 'description', 'seoTitle', 'seoDescription', 'image'] as const;

/** Fields whose value differs between two versions (log «changed»). */
/** JSON with object keys sorted: maps read back from DynamoDB have no guaranteed key order. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)))
      : v,
  );
}

export function changedFields(before: StoredProduct, after: StoredProduct): string[] {
  // A record stored before the groups has no attribute: it counts as [] (groupsOf).
  const value = (p: StoredProduct, field: (typeof PRODUCT_FIELDS)[number]) => (field === 'groups' ? groupsOf(p) : p[field]);
  return PRODUCT_FIELDS.filter((field) => canonical(value(before, field)) !== canonical(value(after, field)));
}

/** Artikelgruppen: fields whose value differs between two versions of a group (log «changed»). */
export function changedGroupFields(before: StoredGroup, after: StoredGroup): string[] {
  return GROUP_FIELDS.filter((field) => canonical(before[field] ?? null) !== canonical(after[field] ?? null));
}

/** The group record without anything the table adds (PK, SK). */
export function groupView(group: StoredGroup): StoredGroup {
  const { PK: _pk, SK: _sk, ...rest } = group as StoredGroup & { PK?: unknown; SK?: unknown };
  return rest;
}

/** The record without anything the table adds (PK, SK). */
export function productView(product: StoredProduct): StoredProduct {
  const { PK: _pk, SK: _sk, ...rest } = product as StoredProduct & { PK?: unknown; SK?: unknown };
  return rest;
}

const etag = (version: number) => `"${version}"`;

function header(headers: ProductsRequest['headers'], name: string): string | undefined {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers ?? {})) if (key.toLowerCase() === wanted) return value;
  return undefined;
}

type IfMatch = { ok: true; version: number } | { ok: false; code: 'precondition_required' | 'invalid_request' };

function ifMatch(request: ProductsRequest): IfMatch {
  const value = header(request.headers, 'if-match')?.trim();
  if (!value) return { ok: false, code: 'precondition_required' };
  const match = /^(?:W\/)?"(\d{1,9})"$/.exec(value);
  return match ? { ok: true, version: Number(match[1]) } : { ok: false, code: 'invalid_request' };
}

type Parsed = { ok: true; value: Record<string, unknown> } | { ok: false };

function parseObject(request: ProductsRequest): Parsed {
  const raw = request.body ?? '';
  const text = request.isBase64Encoded ? Buffer.from(raw, 'base64').toString('utf8') : raw;
  if (Buffer.byteLength(text, 'utf8') > MAX_PRODUCT_BODY_BYTES) return { ok: false };
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? { ok: true, value } : { ok: false };
  } catch {
    return { ok: false };
  }
}

const byOrder = (a: StoredProduct, b: StoredProduct) => a.order - b.order || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0);

const defaultLog = (entry: ProductLog) => console.log(JSON.stringify(entry));

/** Creates the handler of the product routes below /api/admin/products and /api/admin/catalog. */
export function createProductsHandler(deps: ProductsDeps) {
  const log = deps.log ?? defaultLog;

  const fail = (status: number, code: ProductErrorCode, extra: { fields?: string[]; product?: StoredProduct; slug?: string } = {}) => {
    log({ level: 'info', event: 'product_rejected', code, status, ...(extra.slug ? { slug: extra.slug } : {}) });
    const { slug: _slug, ...body } = extra;
    return respond(status, { error: { code, message: MESSAGES[code], ...body } });
  };

  const withEtag = (response: HttpResponse, version: number): HttpResponse => ({ ...response, headers: { ...response.headers, etag: etag(version) } });

  /**
   * Writes the public catalogue, then (best effort, AD-36) deletes uploaded objects no product names that are
   * older than 24 hours: uploads never saved, or left by a rejected save.
   */
  const publish = async (): Promise<PublishResult> => {
    const result = await publishCatalog({ store: deps.store, bucket: deps.bucket, now: deps.now, log: (e) => log({ ...e }) });
    try {
      const [products, groups] = await Promise.all([deps.store.listProducts(), deps.store.listGroups()]);
      const named = new Set([
        ...products.flatMap((p) => p.images.flatMap((image) => [imageKey(p.slug, image, 'l'), imageKey(p.slug, image, 's')])),
        ...groups.flatMap((g) => (g.image ? [imageKey(g.slug, g.image, 'l'), imageKey(g.slug, g.image, 's')] : [])),
      ]);
      const limit = deps.now().getTime() - ORPHAN_AGE_MS;
      const orphans = (await deps.bucket.listImages())
        .filter((o) => o.key.startsWith(IMAGE_PREFIX) && !named.has(o.key) && o.lastModified.getTime() < limit)
        .map((o) => o.key);
      if (orphans.length > 0) await deps.bucket.deleteObjects(orphans);
    } catch (error) {
      log({ level: 'warn', event: 'images_cleanup_failed', code: error instanceof Error ? error.name : 'Error' });
    }
    return result;
  };

  /** Both variants of an image id in every type, so a rejected upload goes whatever type it was sent with. */
  const imageObjectKeys = (slug: string, id: string) =>
    imageExts.flatMap((ext) => (['l', 's'] as const).map((variant) => imageKey(slug, { id, ext }, variant)));

  /** Deletes objects after a commit or a rejection; a failure only logs (orphans go after 24 h). */
  async function deleteQuietly(slug: string, keys: readonly string[]) {
    if (keys.length === 0) return;
    try {
      await deps.bucket.deleteObjects(keys);
    } catch (error) {
      log({ level: 'warn', event: 'images_delete_failed', slug, code: error instanceof Error ? error.name : 'Error' });
    }
  }

  /**
   * Checks the files of a new image (Story 2.5 «Dateiinhalt zählt», arch «Prüfweg Bild beim PUT»): both variants
   * exist, the stored Content-Type is the type of ext, the magic bytes are that type, and the size from the
   * header fits (l at most 1400 px, s at most 640 px per edge). Returns the size of l, or undefined.
   */
  async function checkUploadedImage(slug: string, image: StoredImage): Promise<{ width: number; height: number } | undefined> {
    const sizes: Partial<Record<ImageVariant, { width: number; height: number }>> = {};
    for (const variant of ['l', 's'] as const) {
      const object = await deps.bucket.inspectImage(imageKey(slug, image, variant));
      if (!object || object.size < 1 || object.size > MAX_VARIANT_BYTES) return undefined;
      if (object.contentType.split(';')[0].trim().toLowerCase() !== EXT_TYPES[image.ext]) return undefined;
      const sniffed = sniffImage(object.head);
      if (!sniffed || SNIFFED_EXT[sniffed.type] !== image.ext || !sniffed.width || !sniffed.height) return undefined;
      if (Math.max(sniffed.width, sniffed.height) > IMAGE_EDGE[variant]) return undefined;
      sizes[variant] = { width: sniffed.width, height: sniffed.height };
    }
    return sizes.l;
  }

  /** After a failed condition: the current state decides between 404 and 409. */
  async function conflict(slug: string): Promise<HttpResponse> {
    const current = await deps.store.getProduct(slug);
    return current ? fail(409, 'version_conflict', { product: productView(current), slug }) : fail(404, 'not_found', { slug });
  }

  async function list(): Promise<HttpResponse> {
    const [products, meta, deleted] = await Promise.all([deps.store.listProducts(), deps.store.getMeta(), deps.store.deletedProducts()]);
    const live = new Set(products.map((p) => p.slug));
    return respond(200, {
      products: products.map(productView).sort(byOrder),
      revision: meta.revision,
      publishedRevision: meta.publishedRevision,
      deleted: deleted.filter((d) => !live.has(d.slug)),
    });
  }

  async function get(slug: string): Promise<HttpResponse> {
    const product = await deps.store.getProduct(slug);
    if (!product) return fail(404, 'not_found', { slug });
    return withEtag(respond(200, { product: productView(product) }), product.version);
  }

  async function update(slug: string, request: ProductsRequest): Promise<HttpResponse> {
    const match = ifMatch(request);
    if (!match.ok) return fail(match.code === 'precondition_required' ? 428 : 400, match.code, { slug });
    const parsed = parseObject(request);
    if (!parsed.ok) return fail(400, 'invalid_request', { slug });
    const stored = await deps.store.getProduct(slug);
    if (!stored) return fail(404, 'not_found', { slug });
    if (stored.version !== match.version) return fail(409, 'version_conflict', { product: productView(stored), slug });

    const checked = checkProductInput(parsed.value, stored);
    if (!checked.ok) return fail(400, checked.code, checked.code === 'invalid_product' ? { fields: checked.fields, slug } : { slug });
    const order = checked.value.order ?? stored.order;
    if (order !== stored.order) {
      const taken = (await deps.store.listProducts()).some((p) => p.slug !== slug && p.order === order);
      if (taken) return fail(400, 'invalid_product', { fields: ['order'], slug });
    }
    const { order: _order, ...value } = checked.value;
    let next: StoredProduct = {
      ...productView(stored),
      ...value,
      order,
      slug,
      version: stored.version + 1,
      updatedAt: deps.now().toISOString(),
      updatedBy: request.actor,
    };
    const blockers = listingBlockers(next, { wwwRules: deps.wwwRules });
    if (blockers.length > 0) return fail(400, 'product_not_listable', { fields: blockers, slug });
    // Artikelgruppen: only groups that exist (a group of the stored record that was deleted meanwhile drops out).
    if (checked.value.groups !== undefined && !(await groupsExist(checked.value.groups))) return fail(400, 'invalid_product', { fields: ['groups'], slug });

    // New images: the files decide (type, size); a rejected one leaves the product as it is and its objects go.
    if (checked.newImageIds.length > 0) {
      const bad: string[] = [];
      const rejected: string[] = [];
      const images: StoredImage[] = [];
      for (const [i, image] of next.images.entries()) {
        if (!checked.newImageIds.includes(image.id)) {
          images.push(image);
          continue;
        }
        const size = await checkUploadedImage(slug, image);
        if (size) images.push({ ...image, width: size.width, height: size.height });
        else {
          bad.push(`images[${i}]`);
          rejected.push(image.id);
        }
      }
      if (bad.length > 0) {
        await deleteQuietly(slug, rejected.flatMap((id) => imageObjectKeys(slug, id)));
        return fail(400, 'invalid_image', { fields: bad, slug });
      }
      next = { ...next, images };
    }

    const entry: ProductLogEntry = {
      at: next.updatedAt,
      action: 'update',
      by: request.actor,
      fromVersion: stored.version,
      toVersion: next.version,
      changed: changedFields(stored, next),
      before: productView(stored),
    };
    if ((await deps.store.updateProduct(next, stored.version, entry)) === 'conflict') return conflict(slug);
    log({ level: 'info', event: 'product_saved', slug, action: 'update', fromVersion: stored.version, toVersion: next.version });
    // AD-36: objects of removed (or replaced) images go only after products.json no longer names them; when
    // publishing fails they stay (the published catalogue still shows them) and the 24 h cleanup takes them later.
    const result = await publish();
    if (result.ok) {
      await deleteQuietly(
        slug,
        checked.removedImages.flatMap((image) => [imageKey(slug, image, 'l'), imageKey(slug, image, 's')]),
      );
    }
    return withEtag(respond(200, { product: next, publish: result }), next.version);
  }

  /** POST /api/admin/products (Story 2.5, E04-REQ-80/81): always hidden, without images, at the end. */
  async function create(request: ProductsRequest): Promise<HttpResponse> {
    const parsed = parseObject(request);
    if (!parsed.ok) return fail(400, 'invalid_request');
    const body = parsed.value;
    const checked = checkProductInput(body);
    if (!checked.ok && checked.code === 'invalid_request') return fail(400, 'invalid_request');
    const slug = typeof body.slug === 'string' ? body.slug : undefined;
    const fields = checked.ok ? [] : [...checked.fields];
    if (slug === undefined) fields.push('slug');
    // Deviation 5: a new product starts as a hidden draft; images follow after the first save.
    if (body.status !== 'hidden' && !fields.includes('status')) fields.push('status');
    if (!Array.isArray(body.images) || body.images.length > 0) fields.push('images');
    const known = slug && !fields.includes('slug') ? slug : undefined;
    if (fields.length > 0 || !checked.ok || !known) {
      return fail(400, 'invalid_product', { fields: [...new Set(fields)], ...(known ? { slug: known } : {}) });
    }
    const [products, groups] = await Promise.all([deps.store.listProducts(), deps.store.listGroups()]);
    if (products.some((p) => p.slug === known)) return fail(400, 'product_exists', { fields: ['slug'], slug: known });
    // Artikelgruppen: /<lang>/shop/<slug>/ is the page of a product or of a group, never of both.
    if (groups.some((g) => g.slug === known)) return fail(400, 'slug_taken', { fields: ['slug'], slug: known });
    const assigned = checked.value.groups ?? [];
    if (assigned.some((g) => !groups.some((group) => group.slug === g))) return fail(400, 'invalid_product', { fields: ['groups'], slug: known });
    if (products.length >= LIMITS.products) return fail(400, 'catalog_full', { slug: known });
    const order = checked.value.order ?? products.reduce((max, p) => Math.max(max, p.order), 0) + 10;
    if (order > LIMITS.orderMax || products.some((p) => p.order === order)) return fail(400, 'invalid_product', { fields: ['order'], slug: known });

    const at = deps.now().toISOString();
    const { order: _order, ...value } = checked.value;
    const product: StoredProduct = { ...value, groups: [...assigned], slug: known, order, version: 1, createdAt: at, updatedAt: at, updatedBy: request.actor };
    const entry: ProductLogEntry = { at, action: 'create', by: request.actor, toVersion: 1 };
    // A race (two tabs, same slug): the condition attribute_not_exists decides.
    if ((await deps.store.createProduct(product, entry)) === 'exists') return fail(400, 'product_exists', { fields: ['slug'], slug: known });
    log({ level: 'info', event: 'product_created', slug: known, action: 'create', toVersion: 1 });
    const result = await publish();
    return withEtag(respond(201, { product, publish: result }), 1);
  }

  /** POST /api/admin/products/{slug}/images (Story 2.5, E04-REQ-83, -87 to -89, AD-36). */
  async function imageUpload(slug: string, request: ProductsRequest): Promise<HttpResponse> {
    const parsed = parseObject(request);
    if (!parsed.ok) return fail(400, 'invalid_request', { slug });
    const body = parsed.value;
    if (Object.keys(body).some((k) => !['contentType', 'bytes', 'replaces'].includes(k))) return fail(400, 'invalid_request', { slug });
    const { contentType, bytes, replaces } = body;
    if (typeof bytes !== 'number' || !Number.isInteger(bytes) || bytes < 1) return fail(400, 'invalid_request', { slug });
    if (replaces !== undefined && typeof replaces !== 'string') return fail(400, 'invalid_request', { slug });
    if (typeof contentType !== 'string' || !Object.hasOwn(UPLOAD_TYPES, contentType)) {
      return fail(400, 'invalid_image_type', { fields: ['contentType'], slug });
    }
    if (bytes > MAX_UPLOAD_BYTES) return fail(400, 'image_too_large', { fields: ['bytes'], slug });
    const product = await deps.store.getProduct(slug);
    if (!product) return fail(404, 'not_found', { slug });
    if (replaces !== undefined && !product.images.some((image) => image.id === replaces)) return fail(400, 'invalid_request', { slug });
    if (replaces === undefined && product.images.length >= MAX_IMAGES) return fail(400, 'too_many_images', { slug });

    const type = contentType as UploadType;
    const now = deps.now();
    const image = { id: ulid(now.getTime()), ext: UPLOAD_TYPES[type] };
    const uploads = [];
    for (const variant of ['l', 's'] as const) {
      const target = await deps.bucket.presignImageUpload(imageKey(slug, image, variant), type);
      uploads.push({ variant, url: target.url, fields: target.fields });
    }
    log({ level: 'info', event: 'image_upload_issued', slug, action: 'upload' });
    return respond(201, {
      imageId: image.id,
      ext: image.ext,
      maxBytes: MAX_VARIANT_BYTES,
      expiresAt: new Date(now.getTime() + UPLOAD_EXPIRES_SECONDS * 1000).toISOString(),
      uploads,
    });
  }

  async function remove(slug: string, request: ProductsRequest): Promise<HttpResponse> {
    const match = ifMatch(request);
    if (!match.ok) return fail(match.code === 'precondition_required' ? 428 : 400, match.code, { slug });
    const stored = await deps.store.getProduct(slug);
    if (!stored) return fail(404, 'not_found', { slug });
    if (stored.version !== match.version) return fail(409, 'version_conflict', { product: productView(stored), slug });
    const entry: ProductLogEntry = {
      at: deps.now().toISOString(),
      action: 'delete',
      by: request.actor,
      fromVersion: stored.version,
      before: productView(stored),
    };
    if ((await deps.store.deleteProduct(slug, stored.version, entry)) === 'conflict') return conflict(slug);
    log({ level: 'info', event: 'product_deleted', slug, action: 'delete', fromVersion: stored.version });
    const result = await publish();
    // AD-36: the images go after the commit (and after the catalogue no longer names them).
    try {
      await deps.bucket.deleteImages(slug);
    } catch (error) {
      log({ level: 'warn', event: 'images_delete_failed', slug, code: error instanceof Error ? error.name : 'Error' });
    }
    return respond(200, { publish: result });
  }

  async function history(slug: string): Promise<HttpResponse> {
    return respond(200, { entries: await deps.store.history(slug, HISTORY_LIMIT) });
  }

  async function reorder(request: ProductsRequest): Promise<HttpResponse> {
    const parsed = parseObject(request);
    if (!parsed.ok) return fail(400, 'invalid_request');
    const body = parsed.value;
    const items = body.items;
    if (Object.keys(body).some((k) => k !== 'items') || !Array.isArray(items) || items.length === 0 || items.length > LIMITS.products) {
      return fail(400, 'invalid_request');
    }
    const wanted: { slug: string; version: number }[] = [];
    for (const item of items) {
      if (!isRecord(item) || Object.keys(item).some((k) => k !== 'slug' && k !== 'version')) return fail(400, 'invalid_request');
      const { slug, version } = item;
      if (typeof slug !== 'string' || !SLUG.test(slug) || typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
        return fail(400, 'invalid_request');
      }
      wanted.push({ slug, version });
    }
    const products = await deps.store.listProducts();
    const slugs = new Set(wanted.map((w) => w.slug));
    // Every product exactly once: no duplicate, none missing, none unknown.
    if (slugs.size !== wanted.length || slugs.size !== products.length || products.some((p) => !slugs.has(p.slug))) {
      return fail(400, 'invalid_request');
    }
    const bySlug = new Map(products.map((p) => [p.slug, p]));
    const stale = wanted.find((w) => bySlug.get(w.slug)!.version !== w.version);
    if (stale) return fail(409, 'version_conflict', { product: productView(bySlug.get(stale.slug)!), slug: stale.slug });

    const at = deps.now().toISOString();
    const reorderItems: ReorderItem[] = wanted.map((w, i) => {
      const current = productView(bySlug.get(w.slug)!);
      const order = (i + 1) * 10;
      if (current.order === order) return { product: current, expectedVersion: w.version, changed: false };
      return { product: { ...current, order, version: current.version + 1, updatedAt: at, updatedBy: request.actor }, expectedVersion: w.version, changed: true };
    });
    const entry: ProductLogEntry = { at, action: 'reorder', by: request.actor, changed: ['order'], order: wanted.map((w) => w.slug) };
    if ((await deps.store.reorder(reorderItems, entry)) === 'conflict') {
      // Which product changed is not known from the transaction; answer with the first one that differs now.
      const now = await deps.store.listProducts();
      const moved = now.find((p) => bySlug.get(p.slug)?.version !== p.version);
      return fail(409, 'version_conflict', moved ? { product: productView(moved), slug: moved.slug } : {});
    }
    log({ level: 'info', event: 'catalog_reordered', action: 'reorder' });
    const result = await publish();
    return respond(200, { products: reorderItems.map((i) => i.product), publish: result });
  }

  async function republish(): Promise<HttpResponse> {
    const result = await publish();
    return result.ok ? respond(200, { publish: result }) : fail(502, 'publish_failed');
  }

  // --- Artikelgruppen ----------------------------------------------------------------------------------------

  /** True when every slug names a stored group. */
  async function groupsExist(slugs: readonly string[]): Promise<boolean> {
    if (slugs.length === 0) return true;
    const known = new Set((await deps.store.listGroups()).map((g) => g.slug));
    return slugs.every((s) => known.has(s));
  }

  const failGroup = (status: number, code: ProductErrorCode, extra: { fields?: string[]; group?: StoredGroup; slug?: string; products?: { slug: string; name: string }[] } = {}) => {
    log({ level: 'info', event: 'group_rejected', code, status, ...(extra.slug ? { slug: extra.slug } : {}) });
    const { slug: _slug, ...body } = extra;
    return respond(status, { error: { code, message: MESSAGES[code], ...body } });
  };

  async function groupConflict(slug: string): Promise<HttpResponse> {
    const current = await deps.store.getGroup(slug);
    return current ? failGroup(409, 'version_conflict', { group: groupView(current), slug }) : failGroup(404, 'not_found', { slug });
  }

  /** GET /api/admin/groups: every group (incl. hidden) by order with the number of its products, deleted ones. */
  async function listGroupsRoute(): Promise<HttpResponse> {
    const [groups, products, meta, deleted] = await Promise.all([deps.store.listGroups(), deps.store.listProducts(), deps.store.getMeta(), deps.store.deletedGroups()]);
    const live = new Set(groups.map((g) => g.slug));
    return respond(200, {
      groups: groups
        .map(groupView)
        .sort(catalogOrder)
        .map((g) => ({ ...g, productCount: products.filter((p) => groupsOf(p).includes(g.slug)).length })),
      revision: meta.revision,
      publishedRevision: meta.publishedRevision,
      deleted: deleted.filter((d) => !live.has(d.slug)),
    });
  }

  async function getGroup(slug: string): Promise<HttpResponse> {
    const group = await deps.store.getGroup(slug);
    if (!group) return failGroup(404, 'not_found', { slug });
    return withEtag(respond(200, { group: groupView(group) }), group.version);
  }

  /** POST /api/admin/groups: any status, without image (an upload needs the group), at the end unless order is given. */
  async function createGroup(request: ProductsRequest): Promise<HttpResponse> {
    const parsed = parseObject(request);
    if (!parsed.ok) return failGroup(400, 'invalid_request');
    const body = parsed.value;
    const checked = checkGroupInput(body);
    if (!checked.ok && checked.code === 'invalid_request') return failGroup(400, 'invalid_request');
    const slug = typeof body.slug === 'string' ? body.slug : undefined;
    const fields = checked.ok ? [] : [...checked.fields];
    if (slug === undefined) fields.push('slug');
    if (body.image !== undefined && body.image !== null && !fields.includes('image')) fields.push('image');
    const known = slug && !fields.includes('slug') ? slug : undefined;
    if (fields.length > 0 || !checked.ok || !known) return failGroup(400, 'invalid_group', { fields: [...new Set(fields)], ...(known ? { slug: known } : {}) });
    const [groups, products] = await Promise.all([deps.store.listGroups(), deps.store.listProducts()]);
    if (groups.some((g) => g.slug === known)) return failGroup(400, 'group_exists', { fields: ['slug'], slug: known });
    if (products.some((p) => p.slug === known)) return failGroup(400, 'slug_taken', { fields: ['slug'], slug: known });
    if (groups.length >= LIMITS.groups) return failGroup(400, 'groups_full', { slug: known });
    const order = checked.value.order ?? groups.reduce((max, g) => Math.max(max, g.order), 0) + 10;
    if (order > LIMITS.orderMax) return failGroup(400, 'invalid_group', { fields: ['order'], slug: known });
    const at = deps.now().toISOString();
    const { order: _order, ...value } = checked.value;
    const group: StoredGroup = { ...value, image: null, slug: known, order, version: 1, createdAt: at, updatedAt: at, updatedBy: request.actor };
    const blockers = groupListingBlockers(group, { wwwRules: deps.wwwRules });
    if (blockers.length > 0) return failGroup(400, 'group_not_listable', { fields: blockers, slug: known });
    const entry: GroupLogEntry = { at, action: 'create', by: request.actor, toVersion: 1 };
    if ((await deps.store.createGroup(group, entry)) === 'exists') return failGroup(400, 'group_exists', { fields: ['slug'], slug: known });
    log({ level: 'info', event: 'group_created', slug: known, action: 'create', toVersion: 1 });
    const result = await publish();
    return withEtag(respond(201, { group, publish: result }), 1);
  }

  async function updateGroup(slug: string, request: ProductsRequest): Promise<HttpResponse> {
    const match = ifMatch(request);
    if (!match.ok) return failGroup(match.code === 'precondition_required' ? 428 : 400, match.code, { slug });
    const parsed = parseObject(request);
    if (!parsed.ok) return failGroup(400, 'invalid_request', { slug });
    const stored = await deps.store.getGroup(slug);
    if (!stored) return failGroup(404, 'not_found', { slug });
    if (stored.version !== match.version) return failGroup(409, 'version_conflict', { group: groupView(stored), slug });
    const checked = checkGroupInput(parsed.value, stored);
    if (!checked.ok) return failGroup(400, checked.code, checked.code === 'invalid_group' ? { fields: checked.fields, slug } : { slug });
    const { order: newOrder, ...value } = checked.value;
    let next: StoredGroup = {
      ...groupView(stored),
      ...value,
      order: newOrder ?? stored.order,
      slug,
      version: stored.version + 1,
      updatedAt: deps.now().toISOString(),
      updatedBy: request.actor,
    };
    const blockers = groupListingBlockers(next, { wwwRules: deps.wwwRules });
    if (blockers.length > 0) return failGroup(400, 'group_not_listable', { fields: blockers, slug });
    // A new image: the files decide (type, size), like a product image; a rejected one goes and the group stays.
    if (checked.newImageId && next.image) {
      const size = await checkUploadedImage(slug, next.image);
      if (!size) {
        await deleteQuietly(slug, imageObjectKeys(slug, checked.newImageId));
        return failGroup(400, 'invalid_image', { fields: ['image'], slug });
      }
      next = { ...next, image: { ...next.image, width: size.width, height: size.height } };
    }
    const entry: GroupLogEntry = {
      at: next.updatedAt,
      action: 'update',
      by: request.actor,
      fromVersion: stored.version,
      toVersion: next.version,
      changed: changedGroupFields(stored, next),
      before: groupView(stored),
    };
    if ((await deps.store.updateGroup(next, stored.version, entry)) === 'conflict') return groupConflict(slug);
    log({ level: 'info', event: 'group_saved', slug, action: 'update', fromVersion: stored.version, toVersion: next.version });
    const result = await publish();
    // The replaced or removed image goes only after the catalogue no longer names it (AD-36, like products).
    if (result.ok && checked.removedImage) {
      await deleteQuietly(slug, [imageKey(slug, checked.removedImage, 'l'), imageKey(slug, checked.removedImage, 's')]);
    }
    return withEtag(respond(200, { group: next, publish: result }), next.version);
  }

  /** POST /api/admin/groups/{slug}/image: presigned POSTs for the variants l and s of a new group image. */
  async function groupImageUpload(slug: string, request: ProductsRequest): Promise<HttpResponse> {
    const parsed = parseObject(request);
    if (!parsed.ok) return failGroup(400, 'invalid_request', { slug });
    const body = parsed.value;
    if (Object.keys(body).some((k) => !['contentType', 'bytes'].includes(k))) return failGroup(400, 'invalid_request', { slug });
    const { contentType, bytes } = body;
    if (typeof bytes !== 'number' || !Number.isInteger(bytes) || bytes < 1) return failGroup(400, 'invalid_request', { slug });
    if (typeof contentType !== 'string' || !Object.hasOwn(UPLOAD_TYPES, contentType)) return failGroup(400, 'invalid_image_type', { fields: ['contentType'], slug });
    if (bytes > MAX_UPLOAD_BYTES) return failGroup(400, 'image_too_large', { fields: ['bytes'], slug });
    if (!(await deps.store.getGroup(slug))) return failGroup(404, 'not_found', { slug });
    const type = contentType as UploadType;
    const now = deps.now();
    const image = { id: ulid(now.getTime()), ext: UPLOAD_TYPES[type] };
    const uploads = [];
    for (const variant of ['l', 's'] as const) {
      const target = await deps.bucket.presignImageUpload(imageKey(slug, image, variant), type);
      uploads.push({ variant, url: target.url, fields: target.fields });
    }
    log({ level: 'info', event: 'image_upload_issued', slug, action: 'group-upload' });
    return respond(201, {
      imageId: image.id,
      ext: image.ext,
      maxBytes: MAX_VARIANT_BYTES,
      expiresAt: new Date(now.getTime() + UPLOAD_EXPIRES_SECONDS * 1000).toISOString(),
      uploads,
    });
  }

  /** DELETE /api/admin/groups/{slug}: only while no product names the group (400 group_not_empty). */
  async function removeGroup(slug: string, request: ProductsRequest): Promise<HttpResponse> {
    const match = ifMatch(request);
    if (!match.ok) return failGroup(match.code === 'precondition_required' ? 428 : 400, match.code, { slug });
    const stored = await deps.store.getGroup(slug);
    if (!stored) return failGroup(404, 'not_found', { slug });
    if (stored.version !== match.version) return failGroup(409, 'version_conflict', { group: groupView(stored), slug });
    const members = (await deps.store.listProducts()).filter((p) => groupsOf(p).includes(slug)).sort(byOrder);
    if (members.length > 0) return failGroup(400, 'group_not_empty', { slug, products: members.map((p) => ({ slug: p.slug, name: p.name.de })) });
    const entry: GroupLogEntry = { at: deps.now().toISOString(), action: 'delete', by: request.actor, fromVersion: stored.version, before: groupView(stored) };
    if ((await deps.store.deleteGroup(slug, stored.version, entry)) === 'conflict') return groupConflict(slug);
    log({ level: 'info', event: 'group_deleted', slug, action: 'delete', fromVersion: stored.version });
    const result = await publish();
    try {
      await deps.bucket.deleteImages(slug);
    } catch (error) {
      log({ level: 'warn', event: 'images_delete_failed', slug, code: error instanceof Error ? error.name : 'Error' });
    }
    return respond(200, { publish: result });
  }

  async function handle(request: ProductsRequest): Promise<HttpResponse> {
    try {
      const slug = request.pathParameters?.slug;
      switch (request.routeKey) {
        case 'GET /api/admin/products':
          return await list();
        case 'POST /api/admin/products':
          return await create(request);
        case 'POST /api/admin/products/{slug}/images':
          if (!slug || !SLUG.test(slug)) return fail(404, 'not_found');
          return await imageUpload(slug, request);
        case 'GET /api/admin/products/{slug}':
        case 'PUT /api/admin/products/{slug}':
        case 'DELETE /api/admin/products/{slug}':
        case 'GET /api/admin/products/{slug}/history': {
          if (!slug || !SLUG.test(slug)) return fail(404, 'not_found');
          if (request.routeKey.endsWith('/history')) return await history(slug);
          if (request.routeKey.startsWith('GET')) return await get(slug);
          if (request.routeKey.startsWith('PUT')) return await update(slug, request);
          return await remove(slug, request);
        }
        case 'GET /api/admin/groups':
          return await listGroupsRoute();
        case 'POST /api/admin/groups':
          return await createGroup(request);
        case 'POST /api/admin/groups/{slug}/image':
          if (!slug || !SLUG.test(slug)) return fail(404, 'not_found');
          return await groupImageUpload(slug, request);
        case 'GET /api/admin/groups/{slug}':
        case 'PUT /api/admin/groups/{slug}':
        case 'DELETE /api/admin/groups/{slug}':
        case 'GET /api/admin/groups/{slug}/history': {
          if (!slug || !SLUG.test(slug)) return fail(404, 'not_found');
          if (request.routeKey.endsWith('/history')) return respond(200, { entries: await deps.store.groupHistory(slug, HISTORY_LIMIT) });
          if (request.routeKey.startsWith('GET')) return await getGroup(slug);
          if (request.routeKey.startsWith('PUT')) return await updateGroup(slug, request);
          return await removeGroup(slug, request);
        }
        case 'PUT /api/admin/catalog/order':
          return await reorder(request);
        case 'POST /api/admin/catalog/publish':
          return await republish();
        default:
          return fail(404, 'not_found');
      }
    } catch (error) {
      log({ level: 'error', event: 'internal_error', code: error instanceof Error ? error.name : 'Error', status: 500 });
      return respond(500, { error: { code: 'internal', message: MESSAGES.internal } });
    }
  }

  return handle;
}
