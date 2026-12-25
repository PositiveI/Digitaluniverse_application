// Release gate for www (E01-REQ-13, E03-REQ-14, Story 2.3 «Release-Sperre»): the only check, used by
// site/scripts/check-release.mjs (npm run check:release -w site, before the AWS login in deploy-prod.yml)
// and by the CDK prod guard (infra/lib/du-app.ts, assertReleaseReady). A release is blocked while
// - a file of the built site contains the marker PLATZHALTER (texts, and PNG files byte-wise, e.g. the
//   placeholder Twint QR), or
// - a visible product has no price (price: null), or
// - a listed product (not hidden) shows an image marked as 3D rendering (rendering: true).
// The operator releases by delivering the data and removing the marker. Node only (fs).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { validateProductData } from './products.ts';

export const MARKER = 'PLATZHALTER';
const TEXT_FILE = /\.(html?|css|js|mjs|json|xml|txt|svg|webmanifest)$/i;
/** Images searched byte-wise (marker in a text chunk), e.g. the Twint QR placeholder content/shop/twint-qr.png. */
const BYTE_FILE = /\.png$/i;

export interface ReleaseBlocker {
  /** dist: a file of the built site (path relative to it); content: a file below content/ (path from content/). */
  readonly source: 'dist' | 'content';
  readonly file: string;
  readonly reason: string;
}

/** Files below dir (relative, with /) whose content contains the marker. */
export function filesWithPlaceholder(dir: string): string[] {
  const hits: string[] = [];
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (
        (TEXT_FILE.test(entry.name) && readFileSync(full, 'utf8').includes(MARKER)) ||
        (BYTE_FILE.test(entry.name) && readFileSync(full).includes(MARKER, 0, 'latin1'))
      ) {
        hits.push(relative(dir, full).split(sep).join('/'));
      }
    }
  };
  walk(dir);
  return hits.sort();
}

/** Product files that block the release: visible without price, listed with a rendering. */
export function productBlockers(contentDir: string): ReleaseBlocker[] {
  const dir = join(contentDir, 'products');
  if (!existsSync(dir)) return [];
  const blockers: ReleaseBlocker[] = [];
  for (const name of readdirSync(dir).filter((n) => n.endsWith('.json')).sort()) {
    const product = validateProductData(name.replace(/\.json$/, ''), JSON.parse(readFileSync(join(dir, name), 'utf8')) as unknown);
    const file = `products/${name}`;
    if (product.status === 'visible' && product.price === null) {
      blockers.push({ source: 'content', file, reason: 'price is null (visible product without price)' });
    }
    if (product.status !== 'hidden') {
      for (const image of product.images.filter((i) => i.rendering)) {
        blockers.push({ source: 'content', file, reason: `image ${image.file} is a 3D rendering (rendering: true), deliver a photo or approve it` });
      }
    }
  }
  return blockers;
}

/** Every release blocker of the built site (distDir) and of the content (contentDir). */
export function releaseBlockers(distDir: string, contentDir: string): ReleaseBlocker[] {
  const dist = existsSync(distDir)
    ? filesWithPlaceholder(distDir).map((file): ReleaseBlocker => ({ source: 'dist', file, reason: `contains ${MARKER}` }))
    : [{ source: 'dist' as const, file: '', reason: 'the site build is missing, run "npm run build" first' }];
  return [...dist, ...productBlockers(contentDir)];
}

/** One line per blocker: «site/dist/de/agb/index.html: contains PLATZHALTER», «content/products/x.json: …». */
export function formatBlocker(blocker: ReleaseBlocker, distLabel = 'site/dist'): string {
  const where = blocker.source === 'dist' ? (blocker.file ? `${distLabel}/${blocker.file}` : distLabel) : `content/${blocker.file}`;
  return `${where}: ${blocker.reason}`;
}
