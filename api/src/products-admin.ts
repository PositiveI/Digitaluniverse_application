// Artikelpflege (Story 2.4, AD-33 to AD-39, contract.yaml /api/admin/products*, /api/admin/catalog/*):
// list, read, change, delete and reorder product records PRODUCT/<slug> and publish the public catalogue.
// API Gateway checks the Cognito JWT before the Lambda runs (E04-REQ-79); this core trusts the route.
// Core without AWS: store, bucket and clock are injected, so tests call it directly; products-admin-lambda.ts
// wires it to DynamoDB, S3 and API Gateway. Error, body and routing patterns are copied from admin.ts on
// purpose (separate functions, AD-39).
// Deviations of the story from arch/contract: 409 version_conflict instead of 412, 400 invalid_product /
// product_not_listable instead of 422; no create, no image upload (Story 2.5).
// Logs hold only slug, action, versions and error code, never product texts.
import { isRecord, LIMITS, listingBlockers, SLUG, checkProductInput, type StoredProduct } from '../../shared/src/products.ts';
import { publishCatalog, type CatalogBucket, type CatalogSource, type PublishResult } from './catalog.ts';
import { respond, type HttpResponse } from './orders.ts';

/** Larger than the order body: a whole form with 2 × 8 paragraphs of up to 1500 characters. */
export const MAX_PRODUCT_BODY_BYTES = 64 * 1024;
/** Entries of GET …/history (newest first). */
export const HISTORY_LIMIT = 50;

export type ProductErrorCode =
  | 'invalid_request'
  | 'not_found'
  | 'version_conflict'
  | 'precondition_required'
  | 'invalid_product'
  | 'product_not_listable'
  | 'publish_failed'
  | 'internal';

const MESSAGES: Record<ProductErrorCode, string> = {
  invalid_request: 'The request is malformed: JSON body with the documented keys only.',
  not_found: 'No product with this slug.',
  version_conflict: 'The product has changed since it was loaded (If-Match): reload it.',
  precondition_required: 'If-Match with the version of the product is required.',
  invalid_product: 'The product fails the checks, see fields.',
  product_not_listable: 'The product may not be listed with this status, see fields.',
  publish_failed: 'The public catalogue could not be written, try again.',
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

/** One product of a reorder transaction: changed ones are written, the others only checked. */
export interface ReorderItem {
  readonly product: StoredProduct;
  readonly expectedVersion: number;
  readonly changed: boolean;
}

export interface ProductStore extends CatalogSource {
  getProduct(slug: string): Promise<StoredProduct | undefined>;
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

export interface ShopBucket extends CatalogBucket {
  /** Deletes every object below data/shop/img/<slug>/. */
  deleteImages(slug: string): Promise<void>;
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

const PRODUCT_FIELDS = ['order', 'status', 'price', 'name', 'short', 'description', 'images'] as const;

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
  return PRODUCT_FIELDS.filter((field) => canonical(before[field]) !== canonical(after[field]));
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

  const publish = (): Promise<PublishResult> =>
    publishCatalog({ store: deps.store, bucket: deps.bucket, now: deps.now, log: (e) => log({ ...e }) });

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
    const next: StoredProduct = {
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
    const result = await publish();
    return withEtag(respond(200, { product: next, publish: result }), next.version);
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

  async function handle(request: ProductsRequest): Promise<HttpResponse> {
    try {
      const slug = request.pathParameters?.slug;
      switch (request.routeKey) {
        case 'GET /api/admin/products':
          return await list();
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
