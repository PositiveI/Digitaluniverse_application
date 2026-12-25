// Calls of the product API (Story 2.4, contract.yaml /api/admin/products*, /api/admin/catalog/*) with the
// access token as Bearer, same origin. Writes carry If-Match "<version>" (ETag of GET); a stale version
// answers 409 version_conflict with the current product, a missing one 428.
import type { StoredProduct } from '../../../../shared/src/products.ts';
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
