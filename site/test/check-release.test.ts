// E01-REQ-13, E03-REQ-14/17: the release gate finds PLATZHALTER in any text file of the build and
// names the files, including the consulting microsite while its facts or the portrait are missing,
// and the shop pages while the shop is built (not on prod until Story 2.3) and its content has placeholders.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { filesWithPlaceholder } from '../scripts/check-release.mjs';
import { consulting, portraitPending, references } from '../src/consulting';
import { operator } from '../src/imprint';
import { products, shopEnabled, shopSettings } from '../src/shop';

const hasMarker = (value: unknown) => JSON.stringify(value).includes('PLATZHALTER');

function site(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'du-release-'));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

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

  it('blocks the release while the operator data or the consulting microsite has placeholders', () => {
    const operatorPending = Object.values(operator).some((v) => typeof v === 'string' && v.includes('PLATZHALTER'));
    const consultingPending = portraitPending || hasMarker(consulting) || hasMarker(references);
    const shopPending = shopEnabled() && (hasMarker(products) || hasMarker(shopSettings));
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/check-release.mjs', import.meta.url))], {
      encoding: 'utf8',
    });
    if (operatorPending) {
      expect(result.stderr).toContain('site/dist/de/impressum/index.html');
      expect(result.stderr).toContain('site/dist/en/imprint/index.html');
    }
    if (consultingPending) {
      expect(result.stderr).toContain('site/dist/de/enterprise-architektur/index.html');
      expect(result.stderr).toContain('site/dist/en/enterprise-architecture/index.html');
    }
    if (shopPending) {
      expect(result.stderr).toContain('site/dist/de/shop/');
      expect(result.stderr).toContain('site/dist/en/shop/');
    } else {
      expect(result.stderr).not.toContain('site/dist/de/shop/');
      expect(result.stderr).not.toContain('site/dist/en/shop/');
    }
    if (operatorPending || consultingPending || shopPending) {
      expect(result.status).toBe(1);
    } else {
      expect(result.status, result.stderr).toBe(0);
    }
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
