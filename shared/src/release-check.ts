// Release gate for www (E01-REQ-13, E03-REQ-14, Story 2.3 «Release-Sperre», Story 2.4 AD-38): the only check,
// used by site/scripts/check-release.mjs (npm run check:release -w site, before the AWS login in
// deploy-prod.yml) and by the CDK prod guard (infra/lib/du-app.ts, assertReleaseReady). A release is blocked while
// - a file of the built site contains the marker PLATZHALTER (texts, and PNG files byte-wise), or
// - content/shop.json (VAT note, absence) or the Twint QR content/shop/twint-qr.png contains the marker, or
// - the catalogue the site was built with (site/.build/catalog.json) is missing or lists a product that may
//   not be listed on www (listingBlockers with wwwRules: visible without price, PLATZHALTER in a text).
// Since Story 2.4 products are records edited in the admin; the www rules apply when saving there
// (products-admin with WWW_RULES), the gate only sees the built catalogue. Node only (fs).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { listingBlockers, parsePublicCatalog, PLACEHOLDER_MARKER } from './products.ts';

export const MARKER = PLACEHOLDER_MARKER;
const TEXT_FILE = /\.(html?|css|js|mjs|json|xml|txt|svg|webmanifest)$/i;
/** Images searched byte-wise (marker in a text chunk), e.g. the Twint QR placeholder content/shop/twint-qr.png. */
const BYTE_FILE = /\.png$/i;
/** Operator data below content/ that goes into the shop and the mails without passing site/dist. */
export const CONTENT_FILES = ['shop.json', 'shop/twint-qr.png'];

export interface ReleaseBlocker {
  /**
   * dist: a file of the built site (path relative to it); content: a file below content/ (path from content/);
   * catalog: the catalogue the build used (file empty, the product slug in the reason).
   */
  readonly source: 'dist' | 'content' | 'catalog';
  readonly file: string;
  readonly reason: string;
}

function hasMarker(full: string, name: string): boolean {
  return (
    (TEXT_FILE.test(name) && readFileSync(full, 'utf8').includes(MARKER)) ||
    (BYTE_FILE.test(name) && readFileSync(full).includes(MARKER, 0, 'latin1'))
  );
}

/** Files below dir (relative, with /) whose content contains the marker. */
export function filesWithPlaceholder(dir: string): string[] {
  const hits: string[] = [];
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (hasMarker(full, entry.name)) hits.push(relative(dir, full).split(sep).join('/'));
    }
  };
  walk(dir);
  return hits.sort();
}

/** content/shop.json and the Twint QR while they still contain the marker. */
export function contentBlockers(contentDir: string): ReleaseBlocker[] {
  return CONTENT_FILES.filter((file) => {
    const full = join(contentDir, file);
    return existsSync(full) && hasMarker(full, file);
  }).map((file) => ({ source: 'content', file, reason: `contains ${MARKER}` }));
}

/** The build catalogue: missing or unreadable, or a listed product that may not be listed on www. */
export function catalogBlockers(catalogFile: string): ReleaseBlocker[] {
  if (!existsSync(catalogFile)) {
    return [{ source: 'catalog', file: '', reason: 'the build catalogue is missing, run "npm run build" first' }];
  }
  let catalog;
  try {
    catalog = parsePublicCatalog(JSON.parse(readFileSync(catalogFile, 'utf8')) as unknown);
  } catch {
    catalog = undefined;
  }
  if (!catalog) return [{ source: 'catalog', file: '', reason: 'is not a product catalogue (schema 1)' }];
  return catalog.products.flatMap((product) => {
    const fields = listingBlockers({ ...product, images: product.images }, { wwwRules: true });
    return fields.length === 0
      ? []
      : [{ source: 'catalog' as const, file: '', reason: `product ${product.slug} may not be listed on www (${fields.join(', ')}), fix it in /admin/artikel` }];
  });
}

/** Every release blocker of the built site (distDir), of content/ (contentDir) and of the build catalogue. */
export function releaseBlockers(distDir: string, contentDir: string, catalogFile: string): ReleaseBlocker[] {
  const dist = existsSync(distDir)
    ? filesWithPlaceholder(distDir).map((file): ReleaseBlocker => ({ source: 'dist', file, reason: `contains ${MARKER}` }))
    : [{ source: 'dist' as const, file: '', reason: 'the site build is missing, run "npm run build" first' }];
  return [...dist, ...contentBlockers(contentDir), ...catalogBlockers(catalogFile)];
}

/**
 * One line per blocker: «site/dist/de/agb/index.html: contains PLATZHALTER», «content/shop/twint-qr.png: …»,
 * «site/.build/catalog.json: product x may not be listed …».
 */
export function formatBlocker(blocker: ReleaseBlocker, distLabel = 'site/dist', catalogLabel = 'site/.build/catalog.json'): string {
  const where =
    blocker.source === 'dist'
      ? blocker.file
        ? `${distLabel}/${blocker.file}`
        : distLabel
      : blocker.source === 'content'
        ? `content/${blocker.file}`
        : catalogLabel;
  return `${where}: ${blocker.reason}`;
}
