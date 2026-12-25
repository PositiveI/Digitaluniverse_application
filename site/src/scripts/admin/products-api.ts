// Calls of the product API (Story 2.4, contract.yaml /api/admin/products*, /api/admin/catalog/*) with the
// access token as Bearer, same origin. Writes carry If-Match "<version>" (ETag of GET); a stale version
// answers 409 version_conflict with the current product, a missing one 428.
import type { ImageExt, StoredProduct, UploadType } from '../../../../shared/src/products.ts';
import type { ProductBody, ProductList, ProductLogEntry, PublishInfo } from '../../admin';
import { request } from './api';

/** Saving waits at most this long, then counts as «Speichern fehlgeschlagen» (EXPERIENCE «Wird gespeichert»). */
export const SAVE_TIMEOUT_MS = 15_000;

const productUrl = (slug: string) => `/api/admin/products/${encodeURIComponent(slug)}`;

/** If-Match value of a version: "3". */
export function ifMatch(version: number): string {
  return `"${version}"`;
}

/** Version of an ETag ("3" or W/"3"); falls back to the product's own version. */
export function versionFromEtag(etag: string | undefined, fallback: number): number {
  const m = etag ? /^(?:W\/)?"(\d+)"$/.exec(etag.trim()) : null;
  return m ? Number(m[1]) : fallback;
}

export function listProducts(token: string) {
  return request<ProductList>(token, 'GET', '/api/admin/products');
}

export function getProduct(token: string, slug: string) {
  return request<{ product: StoredProduct }>(token, 'GET', productUrl(slug));
}

export function updateProduct(token: string, slug: string, version: number, body: ProductBody) {
  return request<{ product: StoredProduct; publish: PublishInfo }>(token, 'PUT', productUrl(slug), {
    body,
    headers: { 'if-match': ifMatch(version) },
    timeoutMs: SAVE_TIMEOUT_MS,
  });
}

export function deleteProduct(token: string, slug: string, version: number) {
  return request<{ publish: PublishInfo }>(token, 'DELETE', productUrl(slug), { headers: { 'if-match': ifMatch(version) }, timeoutMs: SAVE_TIMEOUT_MS });
}

export function productHistory(token: string, slug: string) {
  return request<{ entries: ProductLogEntry[] }>(token, 'GET', `${productUrl(slug)}/history`);
}

/** «Reihenfolge speichern»: all products with their versions in the new order, one call. */
export function saveOrder(token: string, items: ReadonlyArray<{ slug: string; version: number }>) {
  return request<{ products: StoredProduct[]; publish: PublishInfo }>(token, 'PUT', '/api/admin/catalog/order', {
    body: { items },
    timeoutMs: SAVE_TIMEOUT_MS,
  });
}

/** «Erneut veröffentlichen»: writes /data/shop/products.json again (502 publish_failed). */
export function republishCatalog(token: string) {
  return request<{ publish: PublishInfo }>(token, 'POST', '/api/admin/catalog/publish', { timeoutMs: SAVE_TIMEOUT_MS });
}

/** «Als Entwurf speichern» of a new product (Story 2.5): 201 with the product and ETag "1". */
export function createProduct(token: string, body: ProductBody) {
  return request<{ product: StoredProduct; publish: PublishInfo }>(token, 'POST', '/api/admin/products', { body, timeoutMs: SAVE_TIMEOUT_MS });
}

/** One presigned POST of POST /api/admin/products/{slug}/images (variant l or s). */
export interface UploadTarget {
  readonly variant: 'l' | 's';
  readonly url: string;
  readonly fields: Record<string, string>;
}

export interface UploadGrant {
  readonly imageId: string;
  readonly ext: ImageExt;
  readonly maxBytes: number;
  readonly expiresAt: string;
  readonly uploads: readonly UploadTarget[];
}

/** Asks for the two upload targets of a new image; `bytes` = size of the original file, `replaces` see API. */
export function requestImageUpload(token: string, slug: string, body: { contentType: UploadType; bytes: number; replaces?: string }) {
  return request<UploadGrant>(token, 'POST', `${productUrl(slug)}/images`, { body, timeoutMs: SAVE_TIMEOUT_MS });
}

/** Result of one variant upload: done, aborted by the operator, or failed (network, S3 refused). */
export type UploadOutcome = 'done' | 'aborted' | 'failed';

/**
 * Uploads one variant straight to S3 with the presigned POST (AD-36): form fields first, the file last as
 * `file`, no token (the policy is the permission). XHR for the progress events.
 */
export function uploadVariant(url: string, fields: Record<string, string>, blob: Blob, onProgress: (loaded: number, total: number) => void, signal?: AbortSignal): Promise<UploadOutcome> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve('aborted');
      return;
    }
    const data = new FormData();
    for (const [key, value] of Object.entries(fields)) data.append(key, value);
    data.append('file', blob);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.upload.onprogress = (event) => onProgress(event.loaded, event.lengthComputable ? event.total : blob.size);
    xhr.onload = () => resolve(xhr.status >= 200 && xhr.status < 300 ? 'done' : 'failed');
    xhr.onerror = () => resolve('failed');
    xhr.ontimeout = () => resolve('failed');
    xhr.onabort = () => resolve('aborted');
    signal?.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.send(data);
  });
}
