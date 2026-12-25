// Story 2.4, AD-35 «Gebauter Stand»: the build reads the published catalogue of its stage
// (DU_CATALOG_URL); unset or 404 falls back to content/products/ with the seed rules; any other failure
// stops the build.
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadCatalog, wwwRules, writeCatalog } from '../scripts/fetch-catalog.mjs';
import { parsePublicCatalog } from '../../shared/src/products.ts';
import { fixtureCatalog } from './fixtures';

const URL_ = 'https://test.digitaluniverse.ch/data/shop/products.json';
const answer = (status: number, body?: unknown) => async () =>
  new Response(body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body), { status });
const now = new Date('2026-12-25T10:00:00Z');

describe('fetch-catalog', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('reads the catalogue of DU_CATALOG_URL (200) and checks it', async () => {
    const urls: string[] = [];
    const result = await loadCatalog({
      url: URL_,
      fetchImpl: async (url: RequestInfo | URL) => {
        urls.push(String(url));
        return new Response(JSON.stringify(fixtureCatalog));
      },
    });
    expect(urls).toEqual([URL_]);
    expect(result.source).toBe('url');
    expect(result.warning).toBeUndefined();
    expect(result.catalog).toEqual(parsePublicCatalog(JSON.parse(JSON.stringify(fixtureCatalog))));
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
