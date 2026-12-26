// Story 2.4, AD-35 «Gebauter Stand»: the build reads the published catalogue of its stage
// (DU_CATALOG_URL); unset or 404 falls back to content/products/ with the seed rules; any other failure
// stops the build. Artikelgruppen: a catalogue without groups (published before them) builds with the groups of
// content/groups/ and every product in outdoor; a catalogue with groups stays as published.
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadCatalog, wwwRules, writeCatalog } from '../scripts/fetch-catalog.mjs';
import { INITIAL_GROUP, parsePublicCatalog, toPublicCatalog } from '../../shared/src/products.ts';
import { seedProducts } from '../../shared/src/seed.ts';
import { fileURLToPath } from 'node:url';
import { fixtureCatalog } from './fixtures';

const URL_ = 'https://test.digitaluniverse.ch/data/shop/products.json';
const answer = (status: number, body?: unknown) => async () =>
  new Response(body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body), { status });
const now = new Date('2026-12-25T10:00:00Z');

describe('fetch-catalog', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('Artikelgruppen: a catalogue with groups is taken as it is (no warning)', async () => {
    const content = fileURLToPath(new URL('../../content', import.meta.url));
    const records = seedProducts(content, { wwwRules: false, now }).products.map((p) => ({ ...p, status: 'visible' as const, price: 1000, groups: ['zelt'] }));
    const zelt = { slug: 'zelt', order: 1, status: 'visible' as const, name: { de: 'Zelt', en: 'Tent' }, short: { de: 'Kurz', en: 'Short' }, description: { de: [], en: [] }, seoTitle: { de: '', en: '' }, seoDescription: { de: '', en: '' }, image: null, version: 1, createdAt: '', updatedAt: '', updatedBy: 'x' };
    const published = toPublicCatalog(records, 3, now, [zelt]);
    const result = await loadCatalog({ url: URL_, fetchImpl: answer(200, published) });
    expect(result.warning).toBeUndefined();
    expect(result.catalog.groups!.map((g) => g.slug)).toEqual(['zelt']);
    expect(result.catalog.products.every((p) => p.groups.join() === 'zelt')).toBe(true);
  });

  it('reads the catalogue of DU_CATALOG_URL (200) and checks it; without groups the groups of content/groups/', async () => {
    const urls: string[] = [];
    // A file as published before the groups: no key groups, neither in the file nor in a product.
    const old = { ...fixtureCatalog, products: fixtureCatalog.products.map(({ groups: _groups, ...p }) => p) };
    const result = await loadCatalog({
      url: URL_,
      fetchImpl: async (url: RequestInfo | URL) => {
        urls.push(String(url));
        return new Response(JSON.stringify(old));
      },
    });
    expect(urls).toEqual([URL_]);
    expect(result.source).toBe('url');
    expect(result.warning).toMatch(/has no groups yet/);
    const { groups, ...rest } = result.catalog;
    expect(rest).toEqual(parsePublicCatalog(JSON.parse(JSON.stringify(old))));
    expect(groups!.map((g) => g.slug)).toEqual(['camping', 'discgolf', 'outdoor']);
    // The fixture file has products without the key groups: they count in outdoor.
    expect(result.catalog.products.every((p) => p.groups.join() === INITIAL_GROUP)).toBe(true);
  });

  it('falls back to content/products/ with a warning when DU_CATALOG_URL is unset or answers 404', async () => {
    // The deploy workflows set DU_CATALOG_URL; the «unset» cases must not read it.
    vi.stubEnv('DU_CATALOG_URL', '');
    for (const options of [{ url: '' }, { url: undefined }, { url: URL_, fetchImpl: answer(404) }]) {
      const result = await loadCatalog({ stage: '', now, ...options });
      expect(result.source).toBe('fallback');
      expect(result.warning).toMatch(/^fetch-catalog: /);
      // Seed rules: no product has a price yet, so all are hidden (nothing listed, no invented price).
      expect(result.catalog.products).toEqual([]);
      expect([...result.catalog.hidden].sort()).toEqual(['action-cam-hardcase', 'ebike-chain-butler', 'sup-board-lock', 'windsurf-nose-guard']);
      expect(result.catalog.revision).toBe(0);
      expect(result.catalog.groups!.map((g) => g.slug)).toEqual(['camping', 'discgolf', 'outdoor']);
    }
  });

  it('stops the build on 5xx, network error, invalid JSON or schema', async () => {
    await expect(loadCatalog({ url: URL_, fetchImpl: answer(500) })).rejects.toThrow(/answered 500/);
    await expect(loadCatalog({ url: URL_, fetchImpl: answer(403) })).rejects.toThrow(/answered 403/);
    await expect(loadCatalog({ url: URL_, fetchImpl: async () => Promise.reject(new TypeError('offline')) })).rejects.toThrow(/could not be read \(offline\)/);
    await expect(loadCatalog({ url: URL_, fetchImpl: answer(200, '<html>') })).rejects.toThrow(/is not JSON/);
    await expect(loadCatalog({ url: URL_, fetchImpl: answer(200, { schema: 2 }) })).rejects.toThrow(/is not a product catalogue/);
  });

  it('applies the www rules only on prod', () => {
    expect(wwwRules('prod')).toBe(true);
    expect(wwwRules(' PROD ')).toBe(true);
    expect(wwwRules('test')).toBe(false);
    expect(wwwRules('')).toBe(false);
  });

  it('writes the catalogue as JSON, creating the folder', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'du-catalog-')), '.build', 'catalog.json');
    writeCatalog(fixtureCatalog, file);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(JSON.parse(JSON.stringify(fixtureCatalog)));
  });
});
