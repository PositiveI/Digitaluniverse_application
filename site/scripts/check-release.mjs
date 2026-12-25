// E01-REQ-13, E03-REQ-14: release gate for www. Fails (exit 1) while the built site still contains
// the marker PLATZHALTER, e.g. undelivered operator data in src/imprint.ts or facts and portrait of
// the consulting microsite in src/consulting.ts, and names the files.
// Usage: npm run check:release -w site (after npm run build).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MARKER = 'PLATZHALTER';
const TEXT_FILE = /\.(html?|css|js|mjs|json|xml|txt|svg|webmanifest)$/i;
/** Images searched byte-wise (marker in a text chunk), e.g. the Twint QR placeholder content/shop/twint-qr.png. */
const BYTE_FILE = /\.png$/i;

/** Files below dir (relative, with /) whose content contains the marker. */
export function filesWithPlaceholder(dir) {
  const hits = [];
  const walk = (current) => {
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

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const dist = fileURLToPath(new URL('../dist', import.meta.url));
  if (!existsSync(dist)) {
    console.error('check:release: site/dist is missing, run "npm run build" first.');
    process.exit(1);
  }
  const hits = filesWithPlaceholder(dist);
  if (hits.length > 0) {
    console.error(`check:release: ${MARKER} found in ${hits.length} file(s) of site/dist:`);
    for (const file of hits) console.error(`  - site/dist/${file}`);
    console.error(
      'Fill in the missing data before releasing to www (operator data: site/src/imprint.ts; ' +
        'consulting microsite texts and portrait: site/src/consulting.ts, site/src/assets/portrait-placeholder.svg; ' +
        'shop: content/products/*.json, content/shop.json, content/shop/twint-qr.png, ' +
        'AGB text: site/src/components/shop/TermsPage.astro).',
    );
    process.exit(1);
  }
  console.log(`check:release: no ${MARKER} in site/dist, ready for www.`);
}
