// One-time seed of the product records from content/products/ (AD-40, Story 2.4 «Übernahme»), run by the
// custom resource ProductsSeed (CDK Provider, onEvent) in du-<stage>-api. Never overwrites: with the marker
// SEED/products at the same or a higher seedVersion nothing happens; otherwise each product is written only
// if absent (attribute_not_exists), so edited products stay and deleted ones do not come back after the
// marker exists. Images are uploaded as variants l and s (the same PNG). Delete does nothing.
// Core without AWS; products-seed-lambda.ts wires it to DynamoDB and S3 with the data bundled at synth time.
import { IMAGE_CACHE_CONTROL, type StoredProduct } from '../../shared/src/products.ts';
import { publishCatalog, type CatalogSource, type PublishResult } from './catalog.ts';
import type { ProductLogEntry } from './products-admin.ts';

/** What infra/lib/api-data.ts bundles as __DU_SEED_DATA__ (shared/src/seed.ts seedProducts, images base64). */
export interface SeedBundle {
  readonly seedVersion: number;
  readonly products: StoredProduct[];
  readonly images: { readonly keys: readonly [string, string]; readonly base64: string }[];
}

export interface SeedStore extends CatalogSource {
  getProduct(slug: string): Promise<StoredProduct | undefined>;
  /** seedVersion of the marker SEED/products, undefined without marker. */
  getMarker(): Promise<number | undefined>;
  /** Writes the product only if absent, with its log entry and revision + 1; 'exists' when it is there. */
  putProductIfAbsent(product: StoredProduct, entry: ProductLogEntry): Promise<'ok' | 'exists'>;
  putMarker(seedVersion: number, at: string, slugs: readonly string[]): Promise<void>;
}

export interface SeedBucket {
  putCatalog(body: string): Promise<void>;
  putImage(key: string, body: Uint8Array, contentType: string, cacheControl: string): Promise<void>;
}

export interface SeedDeps {
  readonly store: SeedStore;
  readonly bucket: SeedBucket;
  readonly data: SeedBundle;
  readonly now: () => Date;
  readonly log?: (entry: { level: 'info' | 'warn' | 'error'; event: string; slug?: string; code?: string; revision?: number }) => void;
}

/** CloudFormation custom resource event as the CDK Provider passes it to onEvent. */
export interface SeedEvent {
  readonly RequestType: 'Create' | 'Update' | 'Delete';
  readonly PhysicalResourceId?: string;
  readonly ResourceProperties?: Record<string, unknown>;
}

export const SEED_RESOURCE_ID = 'du-products-seed';

export interface SeedResult {
  readonly seeded: string[];
  readonly skipped: string[];
  readonly publish?: PublishResult;
}

/** Runs the seed (Create, Update with a higher seedVersion); returns what was written. */
export async function runSeed(deps: SeedDeps): Promise<SeedResult> {
  const log = deps.log ?? ((entry) => console.log(JSON.stringify(entry)));
  const marker = await deps.store.getMarker();
  if (marker !== undefined && marker >= deps.data.seedVersion) {
    log({ level: 'info', event: 'seed_skipped', code: 'marker' });
    return { seeded: [], skipped: deps.data.products.map((p) => p.slug) };
  }
  const at = deps.now().toISOString();
  const seeded: string[] = [];
  const skipped: string[] = [];
  for (const product of deps.data.products) {
    const known = await deps.store.getProduct(product.slug);
    if (known) {
      skipped.push(product.slug);
      continue;
    }
    // Images first, so the catalogue never names a missing object.
    const prefix = `data/shop/img/${product.slug}/`;
    for (const image of deps.data.images.filter((i) => i.keys[0].startsWith(prefix))) {
      const bytes = Buffer.from(image.base64, 'base64');
      for (const key of image.keys) await deps.bucket.putImage(key, bytes, 'image/png', IMAGE_CACHE_CONTROL);
    }
    const record: StoredProduct = { ...product, createdAt: at, updatedAt: at, version: 1 };
    const entry: ProductLogEntry = { at, action: 'seed', by: product.updatedBy, toVersion: 1 };
    if ((await deps.store.putProductIfAbsent(record, entry)) === 'ok') {
      seeded.push(product.slug);
      log({ level: 'info', event: 'product_seeded', slug: product.slug });
    } else {
      skipped.push(product.slug);
    }
  }
  await deps.store.putMarker(deps.data.seedVersion, at, seeded);
  const publish = await publishCatalog({ store: deps.store, bucket: deps.bucket, now: deps.now, log });
  return { seeded, skipped, publish };
}

/** Provider onEvent: Create and Update seed (runSeed skips on the marker), Delete does nothing. */
export function createSeedHandler(deps: SeedDeps) {
  return async (event: SeedEvent): Promise<{ PhysicalResourceId: string; Data?: Record<string, string> }> => {
    if (event.RequestType === 'Delete') return { PhysicalResourceId: event.PhysicalResourceId ?? SEED_RESOURCE_ID };
    const result = await runSeed(deps);
    return { PhysicalResourceId: SEED_RESOURCE_ID, Data: { seeded: result.seeded.join(','), published: String(result.publish?.ok ?? false) } };
  };
}
