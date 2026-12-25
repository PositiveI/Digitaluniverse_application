// E01-REQ-13, E03-REQ-14/17, Story 2.3 «Release-Sperre»: the release gate finds PLATZHALTER in any text
// file of the build (and in PNG files byte-wise), visible products without price and listed products with
// a 3D rendering, and names every file. The shop is built on every stage, so its blockers count for www.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { filesWithPlaceholder, releaseBlockers } from '../scripts/check-release.mjs';
import { formatBlocker, productBlockers } from '../../shared/src/release-check.ts';
import { consulting, portraitPending, references } from '../src/consulting';
import { eaEnabled } from '../src/features';
import { operator } from '../src/imprint';
import { products } from '../src/shop';

const hasMarker = (value: unknown) => JSON.stringify(value).includes('PLATZHALTER');

function site(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'du-release-'));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

const product = (slug: string, fields: Record<string, unknown>) =>
  JSON.stringify({
    slug,
    order: 1,
    status: 'visible',
    price: 3900,
    name: { de: 'Teil', en: 'Part' },
    short: { de: 'Kurz', en: 'Short' },
    description: { de: ['Absatz'], en: ['Paragraph'] },
    images: [{ file: `${slug}.png`, alt: { de: 'Bild', en: 'Image' } }],
    ...fields,
  });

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

  it('Story 2.3: blocks a visible product without price and a listed product with a rendering, not a hidden one', () => {
    const image = (file: string) => [{ file, rendering: true, alt: { de: 'Bild', en: 'Image' } }];
    const content = site({
      'products/a-ok.json': product('a-ok', {}),
      'products/b-no-price.json': product('b-no-price', { price: null }),
      'products/c-rendering.json': product('c-rendering', { images: image('c.png') }),
      'products/d-hidden.json': product('d-hidden', { status: 'hidden', price: null, images: image('d.png') }),
      'products/e-sold-out.json': product('e-sold-out', { status: 'sold-out', price: null }),
    });
    expect(productBlockers(content).map((b) => formatBlocker(b))).toEqual([
      'content/products/b-no-price.json: price is null (visible product without price)',
      'content/products/c-rendering.json: image c.png is a 3D rendering (rendering: true), deliver a photo or approve it',
    ]);
  });

  it('Story 2.3: releaseBlockers combines build and content; a missing build blocks', () => {
    const dist = site({ 'de/agb/index.html': '<p>PLATZHALTER: Entwurf</p>' });
    const content = site({ 'products/b.json': product('b', { price: null }) });
    expect(releaseBlockers(dist, content).map((b) => formatBlocker(b))).toEqual([
      'site/dist/de/agb/index.html: contains PLATZHALTER',
      'content/products/b.json: price is null (visible product without price)',
    ]);
    expect(formatBlocker(releaseBlockers(join(dist, 'missing'), content)[0])).toMatch(/^site\/dist: the site build is missing/);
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
    const expected = releaseBlockers(dist, content).map((b) => formatBlocker(b));
    if (products.some((p) => p.status === 'visible' && p.price === null)) expect(expected.join('\n')).toContain('price is null');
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
