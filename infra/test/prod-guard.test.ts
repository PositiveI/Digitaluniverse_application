// E04 Decision prod: a prod deploy (DU_STAGE=prod, set on the job in deploy-prod.yml) refuses a site
// build that contains shop pages; test deploys and local synth synthesise the whole app unguarded.
import { App } from 'aws-cdk-lib';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { assertNoShopPages, buildDuApp } from '../lib/du-app.ts';

function site(withShop: 'de' | 'en' | null): string {
  const dir = mkdtempSync(join(tmpdir(), 'du-site-guard-'));
  writeFileSync(join(dir, '404.html'), '<!doctype html>');
  if (withShop) {
    mkdirSync(join(dir, withShop, 'shop'), { recursive: true });
    writeFileSync(join(dir, withShop, 'shop', 'index.html'), '<!doctype html>');
  }
  return dir;
}

describe('prod shop guard (E04 Decision prod)', () => {
  it.each(['de', 'en'] as const)('blocks the prod synth when site/dist/%s/shop exists', (lang) => {
    expect(() => buildDuApp(new App(), { siteDir: site(lang), prodRelease: true })).toThrow(/Prod release blocked.*shop/);
  });

  it('lets a prod synth pass with a prod build (no shop directory)', () => {
    expect(() => buildDuApp(new App(), { siteDir: site(null), prodRelease: true })).not.toThrow();
  });

  it('does not block test deploys or local synth with a test build (the whole app is synthesised)', () => {
    expect(() => buildDuApp(new App(), { siteDir: site('de') })).not.toThrow();
    expect(() => buildDuApp(new App(), { siteDir: site('en'), prodRelease: false })).not.toThrow();
    // Two whole apps with Lambda bundling (orders API, usage figures) take longer than the default 5 s.
  }, 60_000);

  it.each([
    ['dist/shop (Twint QR)', ['shop']],
    ['dist/de/agb', ['de', 'agb']],
    ['dist/en/terms', ['en', 'terms']],
  ])('Story 2.2: blocks the prod synth when %s exists', (_, parts) => {
    const dir = site(null);
    mkdirSync(join(dir, ...parts), { recursive: true });
    expect(() => assertNoShopPages(dir)).toThrow(join(dir, ...parts));
  });

  it('assertNoShopPages names the shop directory', () => {
    const dir = site('en');
    expect(() => assertNoShopPages(dir)).toThrow(join(dir, 'en', 'shop'));
  });
});
