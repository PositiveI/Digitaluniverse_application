// Story 2.3 «Release-Sperre» (replaces the shop lock of E04 Decision prod), Story 2.4: a prod deploy
// (DU_STAGE=prod, set on the job in deploy-prod.yml) refuses while a release blocker is left, with the same
// rules as check:release (PLATZHALTER in the build, in content/shop.json or the Twint QR; the build catalogue
// missing or listing a product that may not be listed on www). Test deploys and local synth synthesise the
// whole app unguarded.
import { App } from 'aws-cdk-lib';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { toPublicCatalog, type StoredProduct } from '../../shared/src/products.ts';
import { formatBlocker, releaseBlockers } from '../../shared/src/release-check.ts';
import { CATALOG_FILE, CONTENT_DIR } from '../lib/api-data.ts';
import { assertReleaseReady, buildDuApp } from '../lib/du-app.ts';

function site(files: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'du-site-guard-'));
  writeFileSync(join(dir, '404.html'), '<!doctype html>');
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

/** A content/ directory with a clean shop.json and QR, plus the given files. */
function content(files: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'du-content-guard-'));
  mkdirSync(join(dir, 'shop'));
  writeFileSync(join(dir, 'shop.json'), JSON.stringify({ vatNote: { de: 'Kein MWST-Ausweis.', en: 'No VAT.' } }));
  writeFileSync(join(dir, 'shop', 'twint-qr.png'), '\x89PNG\r\n\x1a\n..');
  for (const [path, text] of Object.entries(files)) writeFileSync(join(dir, path), text);
  return dir;
}

const product = (over: Partial<StoredProduct> = {}): StoredProduct => ({
  slug: 'sup-board-lock',
  order: 10,
  status: 'visible',
  price: 3900,
  shipping: 500,
  name: { de: 'SUP Board Lock', en: 'SUP Board Lock' },
  short: { de: 'Kurz', en: 'Short' },
  description: { de: ['Absatz'], en: ['Paragraph'] },
  images: [{ id: '01JABCDEFGHJKMNPQRSTVWXYZ0', ext: 'png', width: 10, height: 10, alt: { de: 'Bild', en: 'Image' } }],
  version: 1,
  createdAt: 'x',
  updatedAt: 'x',
  updatedBy: 'op',
  ...over,
});

/** A build catalogue file (site/.build/catalog.json) with the given products. */
function catalog(products: StoredProduct[] = [product()]): string {
  const file = join(mkdtempSync(join(tmpdir(), 'du-catalog-guard-')), 'catalog.json');
  writeFileSync(file, JSON.stringify(toPublicCatalog(products, 1, new Date())));
  return file;
}

describe('release gate of the prod synth (Story 2.3, 2.4)', () => {
  it('lets a clean build pass: the shop is allowed on www now', () => {
    const dir = site({ 'de/shop/index.html': '<p>Shop</p>', 'admin/index.html': '<p>Verwaltung</p>' });
    expect(() => assertReleaseReady(dir, content(), catalog())).not.toThrow();
  });

  it('blocks PLATZHALTER in the build and names the file', () => {
    const dir = site({ 'de/agb/index.html': '<p>PLATZHALTER: Entwurf</p>' });
    expect(() => assertReleaseReady(dir, content(), catalog())).toThrow(/Prod release blocked[\s\S]*de\/agb\/index\.html: contains PLATZHALTER/);
  });

  it('blocks a placeholder PNG in the build and the Twint QR and VAT note in content/', () => {
    const dir = site({ 'shop/twint-qr.png': '\x89PNG..tEXtComment\0PLATZHALTER' });
    expect(() => assertReleaseReady(dir, content(), catalog())).toThrow(/shop\/twint-qr\.png/);
    const marked = content({ 'shop.json': '{"vatNote":{"de":"PLATZHALTER","en":"x"}}', 'shop/twint-qr.png': 'PNG PLATZHALTER' });
    expect(() => assertReleaseReady(site(), marked, catalog())).toThrow(/content\/shop\.json: contains PLATZHALTER[\s\S]*content\/shop\/twint-qr\.png/);
  });

  it('blocks a listed product of the build catalogue that may not be listed on www, not a hidden or sold-out one', () => {
    const marked = product({ description: { de: ['PLATZHALTER: Masse'], en: ['x'] } });
    expect(() => assertReleaseReady(site(), content(), catalog([marked]))).toThrow(/catalog\.json: product sup-board-lock may not be listed on www \(description\.de\)/);
    expect(() => assertReleaseReady(site(), content(), catalog([product({ price: null })]))).toThrow(/\(price\)/);
    expect(() => assertReleaseReady(site(), content(), catalog([{ ...marked, status: 'hidden' }]))).not.toThrow();
    expect(() => assertReleaseReady(site(), content(), catalog([product({ price: null, status: 'sold-out' })]))).not.toThrow();
  });

  it('blocks a missing build and a missing build catalogue', () => {
    expect(() => assertReleaseReady(join(tmpdir(), 'du-no-such-dist'), content(), catalog())).toThrow(/site build is missing/);
    expect(() => assertReleaseReady(site(), content(), join(tmpdir(), 'du-no-such-catalog.json'))).toThrow(/build catalogue is missing/);
  });

  it('the prod synth runs the gate on the repository (blocks while a blocker is left)', () => {
    const real = releaseBlockers(site(), CONTENT_DIR, CATALOG_FILE);
    if (real.length > 0) {
      let message = '';
      try {
        buildDuApp(new App(), { siteDir: site(), prodRelease: true });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toMatch(/^Prod release blocked/);
      for (const blocker of real) expect(message).toContain(blocker.reason);
      expect(message).toContain('content/shop.json: contains PLATZHALTER');
    } else {
      expect(() => buildDuApp(new App(), { siteDir: site(), prodRelease: true })).not.toThrow();
    }
    expect(() => buildDuApp(new App(), { siteDir: site(), prodRelease: true, contentDir: content(), catalogFile: catalog() })).not.toThrow();
  }, 120_000);

  it('does not block test deploys or local synth (the whole app is synthesised)', () => {
    const dir = site({ 'de/agb/index.html': 'PLATZHALTER' });
    expect(() => buildDuApp(new App(), { siteDir: dir })).not.toThrow();
    expect(() => buildDuApp(new App(), { siteDir: dir, prodRelease: false })).not.toThrow();
    // Whole apps with Lambda bundling (orders API, admin, usage figures, products) take longer than the default 5 s.
  }, 120_000);
});
