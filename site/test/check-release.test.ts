// E01-REQ-13: the release gate finds PLATZHALTER in any text file of the build and names the files.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { filesWithPlaceholder } from '../scripts/check-release.mjs';
import { operator } from '../src/imprint';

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

  it('blocks the release while the operator data has placeholders', () => {
    const pending = Object.values(operator).some((v) => typeof v === 'string' && v.includes('PLATZHALTER'));
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/check-release.mjs', import.meta.url))], {
      encoding: 'utf8',
    });
    if (pending) {
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('site/dist/de/impressum/index.html');
      expect(result.stderr).toContain('site/dist/en/imprint/index.html');
    } else {
      expect(result.status, result.stderr).toBe(0);
    }
  });
});
