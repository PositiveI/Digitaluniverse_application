// E01-REQ-13, E03-REQ-14, Story 2.3 «Release-Sperre»: release gate for www. Fails (exit 1) while
// - the built site still contains the marker PLATZHALTER (operator data in src/imprint.ts, consulting
//   facts and portrait, shop texts, VAT note, Twint QR placeholder, AGB and privacy approval), or
// - a visible product has no price, or a listed product shows an image marked as 3D rendering,
// and names the files. The rules live in shared/src/release-check.ts (also used by the CDK prod guard).
// Usage: npm run check:release -w site (after npm run build).
import { fileURLToPath } from 'node:url';
import { filesWithPlaceholder, formatBlocker, MARKER, releaseBlockers } from '../../shared/src/release-check.ts';

export { filesWithPlaceholder, MARKER, releaseBlockers };

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const dist = fileURLToPath(new URL('../dist', import.meta.url));
  const content = fileURLToPath(new URL('../../content', import.meta.url));
  const blockers = releaseBlockers(dist, content);
  if (blockers.length > 0) {
    console.error(`check:release: ${blockers.length} release blocker(s):`);
    for (const blocker of blockers) console.error(`  - ${formatBlocker(blocker)}`);
    console.error(
      'Fill in the missing data before releasing to www (operator data: site/src/imprint.ts; ' +
        'consulting microsite texts and portrait: site/src/consulting.ts, site/src/assets/portrait-placeholder.svg; ' +
        'shop: prices and photos in content/products/*.json, VAT note in content/shop.json, content/shop/twint-qr.png; ' +
        'approval of AGB and privacy: site/src/components/shop/TermsPage.astro, site/src/pages/de/datenschutz.astro, ' +
        'site/src/pages/en/privacy.astro). See README «Release to www».',
    );
    process.exit(1);
  }
  console.log('check:release: no release blocker, ready for www.');
}
