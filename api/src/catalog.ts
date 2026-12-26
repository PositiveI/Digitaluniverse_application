// Publishing the public catalogue /data/shop/products.json (AD-34, arch «Artikel speichern und
// veröffentlichen»): after every product change products-admin (and the seed) writes the file from a
// consistent read of all records. The revision on CATALOG/META is read before and after; when another
// change landed in between, the file is written again (at most 3 rounds), so the last file holds the
// newest state. A failure here never undoes the change: the answer carries publish.ok = false and the
// admin offers «Erneut veröffentlichen».
// Artikelgruppen: the same file carries the visible groups (GROUP/<slug>) and the groups of each product; a group
// change counts on the same revision, so products and groups are always published together.
import type { StoredGroup } from '../../shared/src/groups.ts';
import { toPublicCatalog, type StoredProduct } from '../../shared/src/products.ts';

export interface CatalogMeta {
  /** +1 with every product or group change (ADD in the change's transaction). */
  readonly revision: number;
  /** Revision of the last catalogue file written; smaller than revision = the shop shows an older state. */
  readonly publishedRevision: number;
}

export interface CatalogSource {
  getMeta(): Promise<CatalogMeta>;
  /** All product records (Query PK = PRODUCT, consistent). */
  listProducts(): Promise<StoredProduct[]>;
  /** All group records (Query PK = GROUP, consistent). */
  listGroups(): Promise<StoredGroup[]>;
  /** Sets publishedRevision (only upwards) and publishedAt. */
  setPublished(revision: number, at: string): Promise<void>;
}

export interface CatalogBucket {
  /** Writes data/shop/products.json with CATALOG_CACHE_CONTROL. */
  putCatalog(body: string): Promise<void>;
}

/** contract PublishResult. */
export interface PublishResult {
  readonly ok: boolean;
  readonly revision: number;
}

export interface PublishDeps {
  readonly store: CatalogSource;
  readonly bucket: CatalogBucket;
  readonly now: () => Date;
  readonly log?: (entry: { level: 'info' | 'warn' | 'error'; event: string; code?: string; revision?: number }) => void;
}

export const PUBLISH_ROUNDS = 3;

export async function publishCatalog(deps: PublishDeps): Promise<PublishResult> {
  const log = deps.log ?? ((entry) => console.log(JSON.stringify(entry)));
  let revision = 0;
  try {
    revision = (await deps.store.getMeta()).revision;
    for (let round = 0; round < PUBLISH_ROUNDS; round++) {
      const [products, groups] = await Promise.all([deps.store.listProducts(), deps.store.listGroups()]);
      const now = deps.now();
      await deps.bucket.putCatalog(JSON.stringify(toPublicCatalog(products, revision, now, groups)));
      const after = (await deps.store.getMeta()).revision;
      if (after === revision || round === PUBLISH_ROUNDS - 1) {
        // After the last round a newer change keeps publishedRevision below revision; its own publish follows.
        await deps.store.setPublished(revision, now.toISOString());
        log({ level: 'info', event: 'catalog_published', revision });
        return { ok: true, revision };
      }
      revision = after;
    }
    return { ok: true, revision };
  } catch (error) {
    log({ level: 'error', event: 'catalog_publish_failed', code: error instanceof Error ? error.name : 'Error', revision });
    return { ok: false, revision };
  }
}
