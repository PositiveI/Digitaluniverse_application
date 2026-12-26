// One-time seed of the product records from content/products/ (AD-40, Story 2.4 «Übernahme»), run by the
// custom resource ProductsSeed (CDK Provider, onEvent) in du-<stage>-api. Never overwrites: with the marker
// SEED/products at the same or a higher seedVersion nothing happens; otherwise each product is written only
// if absent (attribute_not_exists), so edited products stay and deleted ones do not come back after the
// marker exists. Images are uploaded as variants l and s (the same PNG). Delete does nothing.
// Story 2.6 (AD-40 extended): after the seed part, every Create/Update runs the migrations; the custom resource
// property `migrations` (infra/lib/api-stage.ts SEED_MIGRATIONS) triggers the one Update that delivers them.
// «shipping-default-500» sets DEFAULT_SHIPPING on every record without the attribute `shipping` (version + 1,
// updatedBy seed, log entry update changed [shipping] with before), under the condition version = as read;
// a stored value (also null) is never overwritten and a second run writes nothing.
// Artikelgruppen: before the products, the groups of content/groups/ are seeded once (own marker SEED/groups,
// each group only if absent and never over a product with the same slug); the migration «groups-outdoor-initial»
// puts every product record without the attribute `groups` into INITIAL_GROUP (outdoor), logged like a save, only
// while that group exists; a stored value (also []) is never overwritten, so it runs once in effect.
// Core without AWS; products-seed-lambda.ts wires it to DynamoDB and S3 with the data bundled at synth time.
import type { StoredGroup } from '../../shared/src/groups.ts';
import { DEFAULT_SHIPPING, IMAGE_CACHE_CONTROL, INITIAL_GROUP, type StoredProduct } from '../../shared/src/products.ts';
import { SEED_ACTOR } from '../../shared/src/seed.ts';
import { publishCatalog, type CatalogSource, type PublishResult } from './catalog.ts';
import { productView, type GroupLogEntry, type ProductLogEntry } from './products-admin.ts';

/** What infra/lib/api-data.ts bundles as __DU_SEED_DATA__ (shared/src/seed.ts seedProducts, images base64). */
export interface SeedBundle {
  readonly seedVersion: number;
  readonly products: StoredProduct[];
  readonly images: { readonly keys: readonly [string, string]; readonly base64: string }[];
  /** Artikelgruppen: version of the group seed (marker SEED/groups) and the groups of content/groups/. */
  readonly groupSeedVersion?: number;
  readonly groups?: StoredGroup[];
}

export interface SeedStore extends CatalogSource {
  getProduct(slug: string): Promise<StoredProduct | undefined>;
  /** seedVersion of the marker SEED/products, undefined without marker. */
  getMarker(): Promise<number | undefined>;
  /** Writes the product only if absent, with its log entry and revision + 1; 'exists' when it is there. */
  putProductIfAbsent(product: StoredProduct, entry: ProductLogEntry): Promise<'ok' | 'exists'>;
  putMarker(seedVersion: number, at: string, slugs: readonly string[]): Promise<void>;
  /** Writes the product under the condition version = expectedVersion, with the log entry and revision + 1. */
  updateProduct(next: StoredProduct, expectedVersion: number, entry: ProductLogEntry): Promise<'ok' | 'conflict'>;
  getGroup(slug: string): Promise<StoredGroup | undefined>;
  /** seedVersion of the marker SEED/groups, undefined without marker. */
  getGroupMarker(): Promise<number | undefined>;
  /** Writes the group only if absent, with its log entry and revision + 1; 'exists' when it is there. */
  putGroupIfAbsent(group: StoredGroup, entry: GroupLogEntry): Promise<'ok' | 'exists'>;
  putGroupMarker(seedVersion: number, at: string, slugs: readonly string[]): Promise<void>;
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
  /** Slugs the shipping migration wrote (Story 2.6). */
  readonly migrated: string[];
  /** Artikelgruppen: groups seeded now, and products the migration groups-outdoor-initial put into outdoor. */
  readonly groupsSeeded: string[];
  readonly grouped: string[];
  readonly publish?: PublishResult;
}

type SeedLog = NonNullable<SeedDeps['log']>;

/** True when the record has no attribute shipping (stored before Story 2.6). */
const lacksShipping = (product: StoredProduct) => (product as { shipping?: unknown }).shipping === undefined;

/**
 * Migration «shipping-default-500» (Story 2.6, E04-REQ-106): DEFAULT_SHIPPING for every record without the
 * attribute shipping, logged like a save. Idempotent: records with shipping (a value or null) are skipped.
 * A version conflict (the operator saved meanwhile) reads the record once more: with shipping now it is
 * skipped, else written against the new version.
 */
export async function migrateShipping(store: SeedStore, at: string, log: SeedLog): Promise<string[]> {
  const migrated: string[] = [];
  for (const listed of await store.listProducts()) {
    let current: StoredProduct | undefined = productView(listed);
    for (let attempt = 0; current && lacksShipping(current) && attempt < 2; attempt++) {
      const before: StoredProduct = current;
      const next: StoredProduct = { ...before, shipping: DEFAULT_SHIPPING, version: before.version + 1, updatedAt: at, updatedBy: SEED_ACTOR };
      const entry: ProductLogEntry = {
        at,
        action: 'update',
        by: SEED_ACTOR,
        fromVersion: before.version,
        toVersion: next.version,
        changed: ['shipping'],
        before,
      };
      if ((await store.updateProduct(next, before.version, entry)) === 'ok') {
        migrated.push(before.slug);
        log({ level: 'info', event: 'product_migrated', slug: before.slug, code: 'shipping-default-500' });
        current = undefined;
      } else {
        const again = await store.getProduct(before.slug);
        current = again ? productView(again) : undefined;
        if (current && lacksShipping(current) && attempt === 1) {
          log({ level: 'warn', event: 'migration_conflict', slug: before.slug, code: 'shipping-default-500' });
        }
      }
    }
  }
  return migrated;
}

/** True when the record has no attribute groups (stored before Artikelgruppen). */
const lacksGroups = (product: StoredProduct) => (product as { groups?: unknown }).groups === undefined;

/**
 * Migration «groups-outdoor-initial» (Artikelgruppen): every record without the attribute groups goes into
 * INITIAL_GROUP, logged like a save (changed [groups]). Only while that group exists (else nothing, with a warning);
 * idempotent: a record with groups (also []) is skipped. A version conflict reads the record once more.
 */
export async function migrateGroups(store: SeedStore, at: string, log: SeedLog): Promise<string[]> {
  const pending = (await store.listProducts()).filter(lacksGroups);
  if (pending.length === 0) return [];
  if (!(await store.getGroup(INITIAL_GROUP))) {
    log({ level: 'warn', event: 'migration_skipped', code: 'groups-outdoor-initial' });
    return [];
  }
  const migrated: string[] = [];
  for (const listed of pending) {
    let current: StoredProduct | undefined = productView(listed);
    for (let attempt = 0; current && lacksGroups(current) && attempt < 2; attempt++) {
      const before: StoredProduct = current;
      const next: StoredProduct = { ...before, groups: [INITIAL_GROUP], version: before.version + 1, updatedAt: at, updatedBy: SEED_ACTOR };
      const entry: ProductLogEntry = { at, action: 'update', by: SEED_ACTOR, fromVersion: before.version, toVersion: next.version, changed: ['groups'], before };
      if ((await store.updateProduct(next, before.version, entry)) === 'ok') {
        migrated.push(before.slug);
        log({ level: 'info', event: 'product_migrated', slug: before.slug, code: 'groups-outdoor-initial' });
        current = undefined;
      } else {
        const again = await store.getProduct(before.slug);
        current = again ? productView(again) : undefined;
        if (current && lacksGroups(current) && attempt === 1) log({ level: 'warn', event: 'migration_conflict', slug: before.slug, code: 'groups-outdoor-initial' });
      }
    }
  }
  return migrated;
}

/**
 * The group seed (no marker SEED/groups or a lower version): each group only if absent and only if no product has
 * its slug (the shop page /<lang>/shop/<slug>/ would be taken twice), then the marker.
 */
async function seedGroupRecords(deps: SeedDeps, at: string, log: SeedLog): Promise<string[]> {
  const version = deps.data.groupSeedVersion ?? 0;
  const groups = deps.data.groups ?? [];
  if (version === 0 || groups.length === 0) return [];
  const marker = await deps.store.getGroupMarker();
  if (marker !== undefined && marker >= version) return [];
  const productSlugs = new Set((await deps.store.listProducts()).map((p) => p.slug));
  const seeded: string[] = [];
  for (const group of groups) {
    if (productSlugs.has(group.slug)) {
      log({ level: 'warn', event: 'group_seed_skipped', slug: group.slug, code: 'slug_taken' });
      continue;
    }
    if (await deps.store.getGroup(group.slug)) continue;
    const record: StoredGroup = { ...group, createdAt: at, updatedAt: at, version: 1 };
    const entry: GroupLogEntry = { at, action: 'seed', by: group.updatedBy, toVersion: 1 };
    if ((await deps.store.putGroupIfAbsent(record, entry)) === 'ok') {
      seeded.push(group.slug);
      log({ level: 'info', event: 'group_seeded', slug: group.slug });
    }
  }
  await deps.store.putGroupMarker(version, at, seeded);
  return seeded;
}

/** Runs the seed (Create, Update with a higher seedVersion) and the migrations; returns what was written. */
export async function runSeed(deps: SeedDeps): Promise<SeedResult> {
  const log = deps.log ?? ((entry) => console.log(JSON.stringify(entry)));
  const at = deps.now().toISOString();
  const groupsSeeded = await seedGroupRecords(deps, at, log);
  const marker = await deps.store.getMarker();
  let seeded: string[] = [];
  let skipped: string[] = [];
  const seedDue = marker === undefined || marker < deps.data.seedVersion;
  if (seedDue) ({ seeded, skipped } = await seedProductRecords(deps, at, log));
  else {
    log({ level: 'info', event: 'seed_skipped', code: 'marker' });
    skipped = deps.data.products.map((p) => p.slug);
  }
  const migrated = await migrateShipping(deps.store, at, log);
  const grouped = await migrateGroups(deps.store, at, log);
  if (!seedDue && migrated.length === 0 && groupsSeeded.length === 0 && grouped.length === 0) return { seeded, skipped, migrated, groupsSeeded, grouped };
  const publish = await publishCatalog({ store: deps.store, bucket: deps.bucket, now: deps.now, log });
  return { seeded, skipped, migrated, groupsSeeded, grouped, publish };
}

/** The seed part (no marker or a lower seedVersion): each product only if absent, then the marker. */
async function seedProductRecords(deps: SeedDeps, at: string, log: SeedLog): Promise<{ seeded: string[]; skipped: string[] }> {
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
  return { seeded, skipped };
}

/** Provider onEvent: Create and Update seed (runSeed skips on the marker) and migrate, Delete does nothing. */
export function createSeedHandler(deps: SeedDeps) {
  return async (event: SeedEvent): Promise<{ PhysicalResourceId: string; Data?: Record<string, string> }> => {
    if (event.RequestType === 'Delete') return { PhysicalResourceId: event.PhysicalResourceId ?? SEED_RESOURCE_ID };
    const result = await runSeed(deps);
    return {
      PhysicalResourceId: SEED_RESOURCE_ID,
      Data: {
        seeded: result.seeded.join(','),
        migrated: result.migrated.join(','),
        groupsSeeded: result.groupsSeeded.join(','),
        grouped: result.grouped.join(','),
        published: String(result.publish?.ok ?? false),
      },
    };
  };
}
