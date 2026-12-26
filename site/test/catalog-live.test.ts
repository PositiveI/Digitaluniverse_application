// Story 2.4, AD-35, E04-REQ-66/77, INV-2: the live catalogue of the static shop pages. Pure functions only
// (the project has no DOM test environment): reading /data/shop/products.json, the live order, the price
// text and what a product page shows per state. Any error keeps the built state (undefined).
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CATALOG_PATH, parsePublicCatalog } from '../../shared/src/products.ts';
import {
  detailPath,
  detailState,
  fetchLiveCatalog,
  groupHref,
  groupLivePath,
  groupMembers,
  groupRouteState,
  groupTitle,
  missingTiles,
  liveOrder,
  missingCards,
  notFoundSlug,
  notFoundTarget,
  pageState,
  priceText,
  shippingNote,
  teaserHref,
  teaserPlan,
} from '../src/scripts/catalog-live';
import { fixtureCatalog } from './fixtures';

const json = (body: unknown, ok = true) => async () => ({ ok, json: async () => body });

describe('fetchLiveCatalog', () => {
  it('reads /data/shop/products.json without cache and returns the checked catalogue', async () => {
    const calls: { input: string; init?: RequestInit }[] = [];
    const catalog = await fetchLiveCatalog(async (input, init) => {
      calls.push({ input, init });
      return { ok: true, json: async () => JSON.parse(JSON.stringify(fixtureCatalog)) };
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].input).toBe(CATALOG_PATH);
    expect(calls[0].init?.cache).toBe('no-cache');
    expect(calls[0].init?.signal).toBeDefined();
    expect(catalog?.products.map((p) => p.slug)).toEqual(fixtureCatalog.products.map((p) => p.slug));
  });

  it('keeps the built state (undefined) on an error answer, a network error, invalid JSON or schema', async () => {
    expect(await fetchLiveCatalog(json(fixtureCatalog, false))).toBeUndefined();
    expect(await fetchLiveCatalog(async () => Promise.reject(new TypeError('offline')))).toBeUndefined();
    expect(
      await fetchLiveCatalog(async () => ({ ok: true, json: async () => Promise.reject(new SyntaxError('bad')) })),
    ).toBeUndefined();
    expect(await fetchLiveCatalog(json({ schema: 2, products: [] }))).toBeUndefined();
    // An image outside the shop bucket path is not accepted (no foreign sources in the page).
    const [first] = fixtureCatalog.products;
    const foreign = { ...fixtureCatalog, products: [{ ...first, images: [{ ...first.images[0], src: 'https://evil.example/x.png' }] }] };
    expect(await fetchLiveCatalog(json(foreign))).toBeUndefined();
  });

  it('gives up after the timeout', async () => {
    const never = (_input: string, init?: RequestInit) =>
      new Promise<never>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    expect(await fetchLiveCatalog(never, 10)).toBeUndefined();
  });
});

describe('overlay rules', () => {
  it('priceText: CHF amount, empty without price', () => {
    expect(priceText(4250)).toBe('CHF 42.50');
    expect(priceText(null)).toBe('');
  });

  it('liveOrder: built cards in the live order, unlisted ones drop out', () => {
    const [a, b, c] = fixtureCatalog.products;
    const live = { ...fixtureCatalog, products: [c, a] };
    expect(liveOrder(live, [a.slug, b.slug, c.slug])).toEqual([c.slug, a.slug]);
    expect(liveOrder({ ...fixtureCatalog, products: [] }, [a.slug])).toEqual([]);
  });

  it('pageState, INV-2, E04-REQ-77: visible with price orderable with delivery promise; sold out without; gone = not found', () => {
    const [p] = fixtureCatalog.products;
    expect(pageState({ ...p, status: 'visible', price: 3900 })).toEqual({ notFound: false, soldOut: false, orderable: true, delivery: true });
    expect(pageState({ ...p, status: 'sold-out', price: null })).toEqual({ notFound: false, soldOut: true, orderable: false, delivery: false });
    expect(pageState(undefined)).toEqual({ notFound: true, soldOut: false, orderable: false, delivery: false });
  });
});

describe('Story 2.5: products without a static page (E04-REQ-82, AD-35)', () => {
  const [a, b, c] = fixtureCatalog.products;
  const fresh = { ...a, slug: 'test-halter', order: 15 };
  const live = { ...fixtureCatalog, products: [a, fresh, b, c] };

  it('detailPath: /de/shop/artikel/?id=<slug>, /en/shop/item/?id=<slug>', () => {
    expect(detailPath('de', 'test-halter')).toBe('/de/shop/artikel/?id=test-halter');
    expect(detailPath('en', 'test-halter')).toBe('/en/shop/item/?id=test-halter');
    expect(teaserHref('de', 'test-halter', 'windsports')).toBe('/de/shop/artikel/?id=test-halter&src=windsports');
  });

  it('missingCards: listed live without a card, in catalogue order', () => {
    expect(missingCards(live, [a.slug, b.slug, c.slug]).map((p) => p.slug)).toEqual(['test-halter']);
    expect(missingCards(live, [a.slug, 'test-halter', b.slug, c.slug])).toEqual([]);
    expect(liveOrder(live, [a.slug, b.slug, c.slug, 'test-halter'])).toEqual([a.slug, 'test-halter', b.slug, c.slug]);
  });

  it('teaserPlan: TEASER_SLUGS order, only listed with image, create for those without teaser', () => {
    const slugs = ['windsurf-nose-guard', 'sup-board-lock'];
    const nose = fixtureCatalog.products.find((p) => p.slug === 'windsurf-nose-guard')!;
    const lock = fixtureCatalog.products.find((p) => p.slug === 'sup-board-lock')!;
    const withBoth = { ...fixtureCatalog, products: [lock, nose] };
    expect(teaserPlan(withBoth, slugs, ['sup-board-lock']).map((e) => [e.slug, e.create])).toEqual([
      ['windsurf-nose-guard', true],
      ['sup-board-lock', false],
    ]);
    expect(teaserPlan({ ...fixtureCatalog, products: [lock] }, slugs, ['windsurf-nose-guard', 'sup-board-lock']).map((e) => e.slug)).toEqual(['sup-board-lock']);
    expect(teaserPlan({ ...fixtureCatalog, products: [] }, slugs, [])).toEqual([]);
  });

  it('detailState: listed and not built renders; built goes on to the static page; hidden, unknown, no or bad id is gone; catalogue error', () => {
    const built = [a.slug, b.slug, c.slug];
    expect(detailState('de', 'test-halter', built, live)).toEqual({ kind: 'show', product: fresh });
    expect(detailState('de', a.slug, built, 'pending')).toEqual({ kind: 'redirect', to: `/de/shop/${a.slug}/` });
    expect(detailState('en', a.slug, built, undefined)).toEqual({ kind: 'redirect', to: `/en/shop/${a.slug}/` });
    expect(detailState('de', 'test-halter', built, 'pending')).toBeUndefined();
    expect(detailState('de', 'gibt-es-nicht', built, live)).toEqual({ kind: 'gone' });
    expect(detailState('de', 'test-halter', built, { ...live, products: [a], hidden: ['test-halter'] })).toEqual({ kind: 'gone' });
    for (const id of [null, '', 'Test_Halter', 'kasse', '../x']) expect(detailState('de', id, built, 'pending')).toEqual({ kind: 'gone' });
    expect(detailState('de', 'test-halter', built, undefined)).toEqual({ kind: 'error', slug: 'test-halter' });
  });

  it('notFoundTarget: only /<lang>/shop/<slug>/ of a listed product; reserved, unknown, other paths and no catalogue stay 404', () => {
    expect(notFoundTarget('/de/shop/test-halter/', live)).toBe('/de/shop/artikel/?id=test-halter');
    expect(notFoundTarget('/en/shop/test-halter', live)).toBe('/en/shop/item/?id=test-halter');
    expect(notFoundTarget('/de/shop/gibt-es-nicht/', live)).toBeUndefined();
    expect(notFoundTarget('/de/shop/test-halter/', undefined)).toBeUndefined();
    for (const path of ['/de/shop/kasse/', '/de/shop/Test_Halter/', '/fr/shop/test-halter/', '/de/test-halter/', '/de/shop/test-halter/x/', '/de/shop/']) {
      expect(notFoundSlug(path), path).toBeUndefined();
    }
    expect(notFoundSlug('/de/shop/test-halter/')).toBe('test-halter');
  });
});

describe('Sicherheit: shop scripts never insert catalogue data as HTML', () => {
  const dir = fileURLToPath(new URL('../src/scripts/', import.meta.url));
  const files = readdirSync(dir).filter((f) => f.endsWith('.ts'));

  it('catalog-live, cart and checkout use textContent, setAttribute and createElement / template clones only', () => {
    expect(files).toEqual(expect.arrayContaining(['catalog-live.ts', 'cart.ts', 'checkout.ts']));
    for (const file of files) {
      const text = readFileSync(dir + file, 'utf8');
      for (const banned of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'createContextualFragment', 'DOMParser']) {
        expect(text.includes(banned), `${file}: ${banned}`).toBe(false);
      }
    }
  });
});

describe('Story 2.6: live shipping note (E04-REQ-108)', () => {
  const live = (shipping?: number) => {
    const [first] = fixtureCatalog.products;
    const { shipping: _s, ...rest } = first;
    return parsePublicCatalog({ ...fixtureCatalog, products: [shipping === undefined ? rest : { ...rest, shipping }] })!.products[0];
  };

  it('a live product with shipping 600 shows «zzgl. Versand CHF 6.00» / «plus shipping CHF 6.00»; no note without price', () => {
    const p = live(600);
    expect(shippingNote('de', p.price, p.shipping)).toBe('zzgl. Versand CHF 6.00');
    expect(shippingNote('en', p.price, p.shipping)).toBe('plus shipping CHF 6.00');
    expect(shippingNote('de', null, p.shipping)).toBe('');
  });

  it('a live catalogue without shipping means 500; the note follows the live value', () => {
    const old = live();
    expect(old.shipping).toBe(500);
    expect(shippingNote('de', old.price ?? 3900, old.shipping)).toBe('zzgl. Versand CHF 5.00');
    expect(live(600).shipping).toBe(600);
  });
});

describe('Artikelgruppen: live groups', () => {
  const group = (slug: string, order: number) => ({
    slug,
    order,
    name: { de: `Gruppe ${slug}`, en: `Group ${slug}` },
    short: { de: 'Kurz', en: 'Short' },
    description: { de: [], en: [] },
    seoTitle: { de: '', en: '' },
    seoDescription: { de: '', en: '' },
    image: null,
  });
  const [a, b, c] = fixtureCatalog.products;
  const catalog = parsePublicCatalog({
    ...fixtureCatalog,
    groups: [group('camping', 10), group('neu-gruppe', 20), group('outdoor', 30)],
    products: [
      { ...a, groups: ['outdoor', 'camping'] },
      { ...b, groups: ['outdoor'] },
      { ...c, groups: ['gone'] },
    ],
  })!;

  it('parses groups; a product keeps only known groups', () => {
    expect(catalog.groups!.map((g) => g.slug)).toEqual(['camping', 'neu-gruppe', 'outdoor']);
    expect(catalog.products[2].groups).toEqual([]);
    // Without groups in the file (published before them): every product counts in outdoor.
    const old = parsePublicCatalog({ ...fixtureCatalog, products: fixtureCatalog.products.map(({ groups: _g, ...p }) => p) })!;
    expect(old.groups).toBeUndefined();
    expect(old.products.every((p) => p.groups.join() === 'outdoor')).toBe(true);
    // A broken group invalidates the file (the page keeps its built state).
    expect(parsePublicCatalog({ ...fixtureCatalog, groups: [{ slug: 'X' }] })).toBeUndefined();
  });

  it('groupMembers: the products of a group in catalogue order (a product in several groups counts in each)', () => {
    expect(groupMembers(catalog, 'outdoor').map((p) => p.slug)).toEqual([a.slug, b.slug]);
    expect(groupMembers(catalog, 'camping').map((p) => p.slug)).toEqual([a.slug]);
    expect(groupMembers(catalog, 'neu-gruppe')).toEqual([]);
  });

  it('links: static page for a built group, live route (noindex, ?id=) for a new one; missing tiles in group order', () => {
    expect(groupHref('de', 'outdoor', ['outdoor'])).toBe('/de/shop/outdoor/');
    expect(groupHref('de', 'neu-gruppe', ['outdoor'])).toBe('/de/shop/gruppe/?id=neu-gruppe');
    expect(groupLivePath('en', 'neu-gruppe')).toBe('/en/shop/group/?id=neu-gruppe');
    expect(missingTiles(catalog.groups!, ['outdoor']).map((g) => g.slug)).toEqual(['camping', 'neu-gruppe']);
  });

  it('groupRouteState: gone without or with a bad id, redirect for a built group, error without catalogue, show or gone', () => {
    expect(groupRouteState('de', null, [], catalog)).toEqual({ kind: 'gone' });
    expect(groupRouteState('de', 'kasse', [], catalog)).toEqual({ kind: 'gone' });
    expect(groupRouteState('de', 'outdoor', ['outdoor'], 'pending')).toEqual({ kind: 'redirect', to: '/de/shop/outdoor/' });
    expect(groupRouteState('de', 'neu-gruppe', ['outdoor'], 'pending')).toBeUndefined();
    expect(groupRouteState('de', 'neu-gruppe', ['outdoor'], undefined)).toEqual({ kind: 'error', slug: 'neu-gruppe' });
    const shown = groupRouteState('en', 'camping', [], catalog);
    expect(shown).toMatchObject({ kind: 'show', group: { slug: 'camping' } });
    expect(shown?.kind === 'show' && shown.products.map((p) => p.slug)).toEqual([a.slug]);
    expect(groupRouteState('de', 'unbekannt', [], catalog)).toEqual({ kind: 'gone' });
  });

  it('the 404 page sends /<lang>/shop/<slug>/ of a live group to its live route', () => {
    expect(notFoundTarget('/de/shop/neu-gruppe/', catalog)).toBe('/de/shop/gruppe/?id=neu-gruppe');
    expect(notFoundTarget('/en/shop/neu-gruppe/', catalog)).toBe('/en/shop/group/?id=neu-gruppe');
    expect(notFoundTarget('/de/shop/unbekannt/', catalog)).toBeUndefined();
    expect(notFoundTarget('/de/shop/gruppe/', catalog)).toBeUndefined();
  });

  it('page title of a group: SEO title when set, else the name', () => {
    expect(groupTitle(catalog.groups![0], 'de')).toBe('Gruppe camping');
    expect(groupTitle({ ...catalog.groups![0], seoTitle: { de: 'Camping-Teile', en: ' ' } }, 'de')).toBe('Camping-Teile');
    expect(groupTitle({ ...catalog.groups![0], seoTitle: { de: 'Camping-Teile', en: ' ' } }, 'en')).toBe('Group camping');
  });
});
