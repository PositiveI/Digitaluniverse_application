// Story 2.3 «Release-Sperre» (replaces the shop lock of E04 Decision prod): a prod deploy (DU_STAGE=prod,
// set on the job in deploy-prod.yml) refuses while a release blocker is left, with the same rules as
// check:release (PLATZHALTER in the build, visible product without price, listed product with a rendering).
// Test deploys and local synth synthesise the whole app unguarded.
import { App } from 'aws-cdk-lib';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { assertReleaseReady, buildDuApp } from '../lib/du-app.ts';
import { formatBlocker, productBlockers } from '../../shared/src/release-check.ts';

const realProduct = JSON.parse(readFileSync(fileURLToPath(new URL('../../content/products/sup-board-lock.json', import.meta.url)), 'utf8'));

function site(files: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'du-site-guard-'));
  writeFileSync(join(dir, '404.html'), '<!doctype html>');
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

/** A content/ directory with one product file. */
function content(product: Record<string, unknown> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'du-content-guard-'));
  mkdirSync(join(dir, 'products'));
  const images = (realProduct.images as Array<Record<string, unknown>>).map(({ rendering: _, ...image }) => image);
  writeFileSync(join(dir, 'products', 'sup-board-lock.json'), JSON.stringify({ ...realProduct, price: 3900, images, ...product }));
  return dir;
}

describe('release gate of the prod synth (Story 2.3)', () => {
  it('lets a clean build pass: the shop is allowed on www now', () => {
    const dir = site({ 'de/shop/index.html': '<p>Shop</p>', 'admin/index.html': '<p>Verwaltung</p>' });
    expect(() => assertReleaseReady(dir, content())).not.toThrow();
  });

  it('blocks PLATZHALTER in the build and names the file', () => {
    const dir = site({ 'de/agb/index.html': '<p>PLATZHALTER: Entwurf</p>' });
    expect(() => assertReleaseReady(dir, content())).toThrow(/Prod release blocked[\s\S]*de\/agb\/index\.html: contains PLATZHALTER/);
  });

  it('blocks a placeholder PNG (Twint QR)', () => {
    const dir = site({ 'shop/twint-qr.png': '\x89PNG..tEXtComment\0PLATZHALTER' });
    expect(() => assertReleaseReady(dir, content())).toThrow(/shop\/twint-qr\.png/);
  });

  it('blocks a visible product without price and names content/products/<slug>.json', () => {
    expect(() => assertReleaseReady(site(), content({ price: null }))).toThrow(/content\/products\/sup-board-lock\.json: price is null/);
    expect(() => assertReleaseReady(site(), content({ price: null, status: 'sold-out' }))).not.toThrow();
  });

  it('blocks a listed product with an image marked as rendering, not a hidden one', () => {
    const images = [{ ...realProduct.images[0], rendering: true }];
    expect(() => assertReleaseReady(site(), content({ images }))).toThrow(/sup-board-lock\.json: image sup-board-lock\.png is a 3D rendering/);
    expect(() => assertReleaseReady(site(), content({ images, status: 'hidden' }))).not.toThrow();
  });

  it('blocks a missing build', () => {
    expect(() => assertReleaseReady(join(tmpdir(), 'du-no-such-dist'), content())).toThrow(/site build is missing/);
  });

  it('the prod synth runs the gate on the repository content (blocks while a product blocker is left)', () => {
    const real = productBlockers(fileURLToPath(new URL('../../content', import.meta.url))).map((b) => formatBlocker(b));
    if (real.length > 0) {
      let message = '';
      try {
        buildDuApp(new App(), { siteDir: site(), prodRelease: true });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toMatch(/^Prod release blocked/);
      for (const line of real) expect(message).toContain(line);
    } else {
      expect(() => buildDuApp(new App(), { siteDir: site(), prodRelease: true })).not.toThrow();
    }
    expect(() => buildDuApp(new App(), { siteDir: site(), prodRelease: true, contentDir: content() })).not.toThrow();
  }, 120_000);

  it('does not block test deploys or local synth (the whole app is synthesised)', () => {
    const dir = site({ 'de/agb/index.html': 'PLATZHALTER' });
    expect(() => buildDuApp(new App(), { siteDir: dir })).not.toThrow();
    expect(() => buildDuApp(new App(), { siteDir: dir, prodRelease: false })).not.toThrow();
    // Whole apps with Lambda bundling (orders API, admin, usage figures) take longer than the default 5 s.
  }, 120_000);
});
