// E01-REQ-13, E03-REQ-14/17, Story 2.3 «Release-Sperre», Story 2.4: the release gate finds PLATZHALTER in
// any text file of the build (and in PNG files byte-wise), in content/shop.json and the Twint QR, and checks
// the catalogue the build used (site/.build/catalog.json) with the www rules; it names every file.
// Products are no longer files in content/products/ (they live in the table, edited in /admin/artikel).
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { filesWithPlaceholder, releaseBlockers } from '../scripts/check-release.mjs';
import { formatBlocker } from '../../shared/src/release-check.ts';
import { consulting, portraitPending, references } from '../src/consulting';
import { eaEnabled } from '../src/features';
import { operator } from '../src/imprint';
import { fixtureCatalog } from './fixtures';

const hasMarker = (value: unknown) => JSON.stringify(value).includes('PLATZHALTER');

function site(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'du-release-'));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

// A clean public catalogue: the test products with texts free of the marker.
const clean = {
  ...fixtureCatalog,
  products: fixtureCatalog.products.map((p) => ({
    ...p,
    name: { de: 'Teil', en: 'Part' },
    short: { de: 'Kurz', en: 'Short' },
    description: { de: ['Absatz'], en: ['Paragraph'] },
    images: p.images.map((image) => ({ ...image, alt: { de: 'Bild', en: 'Image' } })),
  })),
};
const catalogFile = (catalog: unknown) => join(site({ 'catalog.json': JSON.stringify(catalog) }), 'catalog.json');
const cleanContent = () => site({ 'shop.json': '{"vatNote":"ok"}' });

describe('check:release', () => {
  it('finds no placeholder in a clean build', () => {
    expect(filesWithPlaceholder(site({ 'de/index.html': '<p>ok</p>', '_astro/a.css': 'a{}' }))).toEqual([]);
  });

  it('names every text file that contains PLATZHALTER, ignoring binaries', () => {
    const dir = site({
      'de/impressum/index.html': '<p>PLATZHALTER Strasse</p>',
      'en/imprint/index.html': '<p>PLATZHALTER Street</p>',
      'de/index.html': '<p>ok</p>',
      '_astro/font.woff2': 'PLATZHALTER',
    });
    expect(filesWithPlaceholder(dir)).toEqual(['de/impressum/index.html', 'en/imprint/index.html']);
  });

  it('Story 2.2: finds PLATZHALTER inside a PNG (Twint QR placeholder), not in a clean PNG', () => {
    const dir = site({ 'shop/twint-qr.png': '\x89PNG\r\n\x1a\n..tEXtComment\0PLATZHALTER..', 'shop/ok.png': '\x89PNG\r\n\x1a\n..' });
    expect(filesWithPlaceholder(dir)).toEqual(['shop/twint-qr.png']);
  });

  it('Story 2.2: the committed Twint QR is still the PLATZHALTER image', () => {
    const png = readFileSync(fileURLToPath(new URL('../../content/shop/twint-qr.png', import.meta.url)));
    expect(png.includes('PLATZHALTER', 0, 'latin1')).toBe(true);
  });

  it('Story 2.4: a clean build, content and catalogue pass; hidden products do not count', () => {
    const dist = site({ 'de/index.html': '<p>ok</p>' });
    expect(releaseBlockers(dist, cleanContent(), catalogFile(clean))).toEqual([]);
    const hidden = { ...clean, products: [], hidden: ['x-hidden'] };
    expect(releaseBlockers(dist, cleanContent(), catalogFile(hidden))).toEqual([]);
  });

  it('Story 2.4: releaseBlockers combines build, content and catalogue; names each file', () => {
    const dist = site({ 'de/agb/index.html': '<p>PLATZHALTER: Entwurf</p>' });
    const content = site({ 'shop.json': '{"vatNote":"PLATZHALTER"}' });
    const [first, ...rest] = clean.products;
    const marked = { ...clean, products: [{ ...first, short: { de: 'PLATZHALTER kurz', en: 'Short' } }, ...rest] };
    const lines = releaseBlockers(dist, content, catalogFile(marked)).map((b) => formatBlocker(b));
    expect(lines.slice(0, 2)).toEqual(['site/dist/de/agb/index.html: contains PLATZHALTER', 'content/shop.json: contains PLATZHALTER']);
    expect(lines).toHaveLength(3);
    expect(lines[2]).toMatch(new RegExp(`^site/\\.build/catalog\\.json: product ${first.slug} may not be listed on www \\(short\\.de`));
    // Products in content/products/ are seed data only: they no longer block.
    expect(lines.join('\n')).not.toContain('content/products/');
  });

  it('Story 2.4: a missing build, a missing or invalid catalogue block', () => {
    const missing = releaseBlockers(join(tmpdir(), 'du-missing-dist'), cleanContent(), join(tmpdir(), 'du-missing.json'));
    expect(missing.map((b) => formatBlocker(b))).toEqual([
      'site/dist: the site build is missing, run "npm run build" first',
      'site/.build/catalog.json: the build catalogue is missing, run "npm run build" first',
    ]);
    const dist = site({ 'de/index.html': '<p>ok</p>' });
    expect(releaseBlockers(dist, cleanContent(), catalogFile({ schema: 2 })).map((b) => formatBlocker(b))).toEqual([
      'site/.build/catalog.json: is not a product catalogue (schema 1)',
    ]);
  });

  it('blocks the release while a blocker is left and names every one (prices, renderings, QR, terms, privacy, imprint)', () => {
    const operatorPending = Object.values(operator).some((v) => typeof v === 'string' && v.includes('PLATZHALTER'));
    const consultingPending = portraitPending || hasMarker(consulting) || hasMarker(references);
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/check-release.mjs', import.meta.url))], {
      encoding: 'utf8',
    });
    if (operatorPending) {
      expect(result.stderr).toContain('site/dist/de/impressum/index.html');
      expect(result.stderr).toContain('site/dist/en/imprint/index.html');
    }
    if (consultingPending && eaEnabled()) {
      expect(result.stderr).toContain('site/dist/de/enterprise-architektur/index.html');
      expect(result.stderr).toContain('site/dist/en/enterprise-architecture/index.html');
    }
    // E03-REQ-14: with DU_EA=off no file of the microsite is built, so none blocks the release.
    if (!eaEnabled()) {
      const blockerLines = result.stderr.split('\n').filter((line) => line.startsWith('  - '));
      for (const line of blockerLines) expect(line).not.toMatch(/enterprise-archite|portrait-placeholder|_consulting_/);
    }
    // Every blocker that is still present (prices, renderings, QR, terms and privacy release marks, …) is
    // named; once the operator has cleared them all, the gate passes (exit 0).
    const dist = fileURLToPath(new URL('../dist', import.meta.url));
    const content = fileURLToPath(new URL('../../content', import.meta.url));
    const catalog = fileURLToPath(new URL('../.build/catalog.json', import.meta.url));
    const expected = releaseBlockers(dist, content, catalog).map((b) => formatBlocker(b));
    // Story 2.2: the Twint QR is still the placeholder image.
    expect(expected).toContain('content/shop/twint-qr.png: contains PLATZHALTER');
    for (const line of expected) expect(result.stderr).toContain(line);
    expect(result.status, result.stderr).toBe(expected.length > 0 ? 1 : 0);
  });

  it('E03-REQ-17: the portrait stand-in is marked PLATZHALTER while the portrait is pending', () => {
    const svg = readFileSync(fileURLToPath(new URL('../src/assets/portrait-placeholder.svg', import.meta.url)), 'utf8');
    expect(svg).toContain('>PLATZHALTER<');
    for (const lang of ['de', 'en'] as const) {
      expect(consulting[lang].portraitAlt.trim()).not.toBe('');
      if (portraitPending) expect(consulting[lang].portraitAlt).toContain('PLATZHALTER');
    }
  });
});
