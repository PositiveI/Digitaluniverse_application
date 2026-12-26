// Story 2.4, AD-35 «Gebauter Stand»: the catalogue the site is built from, written to site/.build/catalog.json
// (not into site/dist; check:release and the CDK prod guard read it).
// - DU_CATALOG_URL set and 200: the published catalogue /data/shop/products.json of the stage (checked).
// - DU_CATALOG_URL unset (local, tests) or 404 (first deploy): content/products/ mapped like the seed
//   (shared/src/seed.ts, www rules when DU_STAGE=prod), with a warning.
// - Any other answer (5xx, network error, invalid JSON or schema): exit 1, the build stops.
// Artikelgruppen: a published catalogue without groups (published before them) gets the groups of content/groups/
// (seed rules), with a warning; its products count in the group outdoor, like the migration groups-outdoor-initial.
// Usage: node scripts/fetch-catalog.mjs (run by "npm run build" before astro build).
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePublicCatalog } from '../../shared/src/products.ts';
import { fallbackCatalog, withSeedGroups } from '../../shared/src/seed.ts';

export const CATALOG_FILE = fileURLToPath(new URL('../.build/catalog.json', import.meta.url));
const CONTENT_DIR = fileURLToPath(new URL('../../content', import.meta.url));
const TIMEOUT_MS = 15_000;

/** true on the prod stage: the fallback hides what may not be listed on www. */
export function wwwRules(stage = process.env.DU_STAGE) {
  return (stage ?? '').trim().toLowerCase() === 'prod';
}

/**
 * The catalogue to build from. Returns { catalog, source: 'url' | 'fallback', warning? }; throws on any
 * failure other than 404.
 */
export async function loadCatalog({ url = process.env.DU_CATALOG_URL, stage = process.env.DU_STAGE, fetchImpl = fetch, contentDir = CONTENT_DIR, now = new Date() } = {}) {
  const fallback = (reason) => ({
    catalog: fallbackCatalog(contentDir, { wwwRules: wwwRules(stage), now }),
    source: 'fallback',
    warning: `fetch-catalog: ${reason}; building from content/products/ with the seed rules (products hidden until set in /admin/artikel).`,
  });
  if (!url || !url.trim()) return fallback('DU_CATALOG_URL is not set');
  let response;
  try {
    response = await fetchImpl(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    throw new Error(`fetch-catalog: ${url} could not be read (${error instanceof Error ? error.message : String(error)})`);
  }
  if (response.status === 404) return fallback(`${url} answered 404 (no catalogue published yet)`);
  if (!response.ok) throw new Error(`fetch-catalog: ${url} answered ${response.status}`);
  let json;
  try {
    json = await response.json();
  } catch {
    throw new Error(`fetch-catalog: ${url} is not JSON`);
  }
  const catalog = parsePublicCatalog(json);
  if (!catalog) throw new Error(`fetch-catalog: ${url} is not a product catalogue (schema 1)`);
  if (!catalog.groups) {
    return {
      catalog: withSeedGroups(catalog, contentDir, { wwwRules: wwwRules(stage), now }),
      source: 'url',
      warning: `fetch-catalog: ${url} has no groups yet; building with the groups of content/groups/ (every product in outdoor).`,
    };
  }
  return { catalog, source: 'url', warning: undefined };
}

export function writeCatalog(catalog, file = CATALOG_FILE) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(catalog, null, 2)}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const { catalog, source, warning } = await loadCatalog();
    if (warning) console.warn(warning);
    writeCatalog(catalog);
    console.log(`fetch-catalog: ${catalog.products.length} listed product(s), ${catalog.groups?.length ?? 0} group(s) from ${source === 'url' ? process.env.DU_CATALOG_URL : 'content/products/'} -> site/.build/catalog.json`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
