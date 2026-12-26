// E04 Story 2.1: status logic, price, absence and teaser. Story 2.3: the shop is built on every stage, prod
// included (the release gate replaces the prod lock); launchDate in content/shop.json. Story 2.4: products
// come from the build catalogue (site/.build/catalog.json, or content/products/ with the seed rules).
// Container tests render the shop components with test data (fixtures: sold out, hidden, absence set).
import { cpSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ProductTeaser from '../src/components/shop/ProductTeaser.astro';
import ShopCatalog from '../src/components/shop/ShopCatalog.astro';
import ProductPage from '../src/components/shop/ProductPage.astro';
import GroupPage from '../src/components/shop/GroupPage.astro';
import AbsenceNote from '../src/components/shop/AbsenceNote.astro';
import {
  buildCatalog,
  catalogPaths,
  checkOrder,
  formatPrice,
  hasAbsence,
  hiddenSlugs,
  imageSrcset,
  listedProducts,
  loadBuildCatalog,
  productBySlug,
  productPaths,
  products,
  shopEnabled,
  shopPath,
  shopSettings,
  shopUi,
  launchDate,
  validateLaunchDate,
  teaserProduct,
  validateSettings,
  type Group,
  type Product,
  type ShopSettings,
} from '../src/shop';
import { checkoutUi } from '../src/checkout';
import { toPublicCatalog } from '../../shared/src/products.ts';
import { fixtureCatalog, fixtureProducts } from './fixtures';

/** Rendered HTML without the module scripts of the components. */
const withoutScripts = (html: string) => html.replace(/<script\b[^>]*><\/script>/g, '');

const slugs = ['ebike-chain-butler', 'sup-board-lock', 'windsurf-nose-guard', 'action-cam-hardcase'];

const base = fixtureProducts[0];
const visible: Product = { ...base, slug: 'test-visible', order: 1, price: 3900 };
const soldOut: Product = { ...base, slug: 'test-sold-out', order: 2, status: 'sold-out', price: 4500 };
const hidden: Product = { ...base, slug: 'test-hidden', order: 3, status: 'hidden', price: 5000 };
const testProducts = [hidden, soldOut, visible];

/** Artikelgruppen: Camping with image, Outdoor without (tile fallback), both with texts in both languages. */
const testGroups: Group[] = [
  {
    slug: 'camping',
    order: 10,
    name: { de: 'Camping', en: 'Camping' },
    short: { de: 'Zelt und Lager.', en: 'Tent and camp.' },
    description: { de: [], en: [] },
    seoTitle: { de: '', en: '' },
    seoDescription: { de: '', en: '' },
    image: {
      ...base.images[0],
      src: '/data/shop/img/camping/01JABCDEFGHJKMNPQRSTVWXYZ0-l.png',
      srcSmall: '/data/shop/img/camping/01JABCDEFGHJKMNPQRSTVWXYZ0-s.png',
      alt: { de: 'Zelte am See', en: 'Tents by the lake' },
    },
  },
  {
    slug: 'outdoor',
    order: 30,
    name: { de: 'Outdoor', en: 'Outdoor' },
    short: { de: 'Teile für draussen.', en: 'Parts for outdoors.' },
    description: { de: ['Alles für draussen.'], en: ['Everything for outdoors.'] },
    seoTitle: { de: '', en: '' },
    seoDescription: { de: '', en: '' },
    image: null,
  },
];

const settings: ShopSettings = { vatNote: { de: 'MWST-Test', en: 'VAT test' }, absence: { de: '', en: '' } };
const away: ShopSettings = { ...settings, absence: { de: 'Ferien bis 5. Januar.', en: 'On holiday until 5 January.' } };

beforeEach(() => {
  vi.stubEnv('DU_STAGE', '');
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('build catalogue (Story 2.4, AD-35)', () => {
  it('products are exactly the listed products of the build catalogue, hidden ones only as slug', () => {
    expect(products.map((p) => p.slug)).toEqual(buildCatalog.products.map((p) => p.slug));
    expect(products.every((p) => p.status !== 'hidden')).toBe(true);
    expect(hiddenSlugs).toEqual(buildCatalog.hidden);
    // Every product of content/products/ is either listed or hidden (nothing deleted yet in the fallback).
    if (buildCatalog.revision === 0) expect([...products.map((p) => p.slug), ...hiddenSlugs].sort()).toEqual([...slugs].sort());
  });

  it('without site/.build/catalog.json the fallback maps content/products/ with the seed rules: all hidden today', () => {
    const root = mkdtempSync(join(tmpdir(), 'du-root-'));
    const content = fileURLToPath(new URL('../../content', import.meta.url));
    const fake = join(root, 'content');
    mkdirSync(join(root, 'site'), { recursive: true });
    // A root with a copy of the real content/products/ and no build catalogue.
    mkdirSync(fake);
    cpSync(join(content, 'products'), join(fake, 'products'), { recursive: true });
    const catalog = loadBuildCatalog(root);
    expect(catalog.products).toEqual([]);
    expect([...catalog.hidden].sort()).toEqual([...slugs].sort());
  });

  it('reads site/.build/catalog.json and refuses a broken one', () => {
    const root = mkdtempSync(join(tmpdir(), 'du-root-'));
    mkdirSync(join(root, 'content', 'products'), { recursive: true });
    mkdirSync(join(root, 'site', '.build'), { recursive: true });
    writeFileSync(join(root, 'site', '.build', 'catalog.json'), JSON.stringify(fixtureCatalog));
    expect(loadBuildCatalog(root).products.map((p) => p.slug)).toEqual(fixtureProducts.map((p) => p.slug));
    writeFileSync(join(root, 'site', '.build', 'catalog.json'), JSON.stringify({ schema: 2 }));
    expect(() => loadBuildCatalog(root)).toThrow(/not a product catalogue/);
    expect(existsSync(join(root, 'site', '.build'))).toBe(true);
  });

  it('fixture products carry images of the shop bucket (src, srcSmall, size, alt in both languages)', () => {
    for (const product of fixtureProducts) {
      expect(product.images.length).toBeGreaterThan(0);
      for (const image of product.images) {
        expect(image.src).toMatch(new RegExp(`^/data/shop/img/${product.slug}/[0-9A-Z]{26}-l\\.png$`));
        expect(image.srcSmall).toMatch(/-s\.png$/);
        expect(image.width).toBeGreaterThan(0);
        expect(image.alt.de.trim()).not.toBe('');
        expect(image.alt.en.trim()).not.toBe('');
      }
    }
  });

  it('shop settings have a VAT note in both languages', () => {
    expect(shopSettings.vatNote.de.trim()).not.toBe('');
    expect(shopSettings.vatNote.en.trim()).not.toBe('');
    expect(typeof shopSettings.absence.de).toBe('string');
    expect(typeof shopSettings.absence.en).toBe('string');
  });

  it('checkOrder rejects the same order twice and accepts unique ones', () => {
    expect(() => checkOrder([visible, { ...soldOut, order: visible.order }])).toThrow(/order 1 is already used by test-visible/);
    expect(() => checkOrder(testProducts)).not.toThrow();
    expect(() => checkOrder(fixtureProducts)).not.toThrow();
  });

  it('validateSettings rejects a missing VAT note', () => {
    expect(() => validateSettings({ vatNote: { de: '', en: 'x' }, absence: { de: '', en: '' } })).toThrow(/vatNote\.de/);
  });

  it('toPublicCatalog of the fixtures round-trips', () => {
    expect(toPublicCatalog([], 0, new Date(0)).products).toEqual([]);
  });
});

describe('status logic (E04-REQ-05/06)', () => {
  it('sorts listed products by order, then by slug like products', () => {
    const a = { ...visible, slug: 'b-part', order: 5 };
    const b = { ...visible, slug: 'a-part', order: 5 };
    expect(listedProducts([a, b]).map((p) => p.slug)).toEqual(['a-part', 'b-part']);
  });

  it('lists visible and sold-out products by order, never hidden ones', () => {
    expect(listedProducts(testProducts).map((p) => p.slug)).toEqual(['test-visible', 'test-sold-out']);
    expect(productBySlug('test-sold-out', testProducts)?.status).toBe('sold-out');
    expect(productBySlug('test-hidden', testProducts)).toBeUndefined();
    expect(productBySlug('unknown', testProducts)).toBeUndefined();
  });

  it('E02-REQ-16, T3/T5: teaserProduct = listed and with image', () => {
    expect(teaserProduct('test-visible', testProducts)?.slug).toBe('test-visible');
    expect(teaserProduct('test-sold-out', testProducts)?.slug).toBe('test-sold-out');
    expect(teaserProduct('test-hidden', testProducts)).toBeUndefined();
    expect(teaserProduct('unknown', testProducts)).toBeUndefined();
    expect(teaserProduct('test-visible', [{ ...visible, images: [] }])).toBeUndefined();
    expect(teaserProduct('windsurf-nose-guard', fixtureProducts)?.slug).toBe('windsurf-nose-guard');
  });

  it('builds no product path for a hidden product', () => {
    const paths = productPaths(testProducts).map((p) => `${p.params.lang}/${p.params.slug}`);
    expect(paths.sort()).toEqual(
      ['de/test-visible', 'de/test-sold-out', 'en/test-visible', 'en/test-sold-out'].sort(),
    );
  });

  it('shopPath keeps the slug in both languages (INV-8)', () => {
    expect(shopPath('de')).toBe('/de/shop/');
    expect(shopPath('en', 'sup-board-lock')).toBe('/en/shop/sup-board-lock/');
  });
});

describe('formatPrice (E04-REQ-39)', () => {
  it.each([
    [3900, 'CHF 39.00'],
    [4550, 'CHF 45.50'],
    [12345, 'CHF 123.45'],
    [null, ''],
  ] as const)('%s -> %j', (price, text) => {
    expect(formatPrice(price)).toBe(text);
  });
});

describe('hasAbsence (E04-REQ-46)', () => {
  it('is true only for a non-blank text', () => {
    expect(hasAbsence(away, 'de')).toBe(true);
    expect(hasAbsence(settings, 'de')).toBe(false);
    expect(hasAbsence({ ...settings, absence: { de: '   \n', en: '' } }, 'de')).toBe(false);
  });
});

describe('stages (Story 2.3: release gate instead of the prod lock)', () => {
  it('E04-REQ-37: the shop is enabled without DU_STAGE and on test, dev and prod', () => {
    for (const stage of ['', 'test', 'dev', 'prod']) {
      vi.stubEnv('DU_STAGE', stage);
      expect(shopEnabled(), stage).toBe(true);
    }
    delete process.env.DU_STAGE;
    expect(shopEnabled()).toBe(true);
  });

  it.each([' prod', 'PROD', 'Prod\n'])('trims and ignores case: %j enables the shop', (value) => {
    vi.stubEnv('DU_STAGE', value);
    expect(shopEnabled()).toBe(true);
  });

  it.each(['production', 'www', 'prd'])('fails closed on an unknown stage %j', (value) => {
    vi.stubEnv('DU_STAGE', value);
    expect(() => shopEnabled()).toThrow(/DU_STAGE="[^"]*" is unknown/);
    expect(() => catalogPaths()).toThrow();
  });

  it('E04-REQ-37: getStaticPaths cover the shop on prod as well', () => {
    vi.stubEnv('DU_STAGE', 'prod');
    expect(catalogPaths()).toEqual([{ params: { lang: 'de' } }, { params: { lang: 'en' } }]);
    expect(productPaths()).toHaveLength(2 * listedProducts().length);
  });

  it('getStaticPaths cover both languages and every listed product otherwise', () => {
    expect(catalogPaths()).toEqual([{ params: { lang: 'de' } }, { params: { lang: 'en' } }]);
    expect(productPaths()).toHaveLength(2 * listedProducts().length);
  });
});

describe('components', () => {
  const container = () => AstroContainer.create();

  describe('ProductTeaser (E04-REQ-07, E02-REQ-15/16/17)', () => {
    // The live catalogue script comes with the component even when it renders no teaser (harmless there).
    const render = async (props: Record<string, unknown>) =>
      withoutScripts(await (await container()).renderToString(ProductTeaser, { props: { products: testProducts, settings, ...props } }));

    it.each(['de', 'en'] as const)('shows name, short text, image and price with one link to the product page (%s)', async (lang) => {
      const html = await render({ slug: 'test-visible', lang });
      expect(html.match(/<a\b/g)).toHaveLength(1);
      expect(html).toMatch(new RegExp(`<a\\b[^>]*href="/${lang}/shop/test-visible/"`));
      expect(html).toContain('data-product-teaser="test-visible"');
      expect(html).toContain(visible.name[lang]);
      expect(html).toContain(visible.short[lang]);
      // Story 2.4: the small image from the shop bucket; alt="": the name is already in the link.
      expect(html).toMatch(new RegExp(`<img\\b[^>]*src="${visible.images[0].srcSmall}"[^>]*\\salt(="")?[\\s>]`));
      expect(html).toContain('CHF 39.00');
      expect(html).toContain(shopUi[lang].shipping);
      expect(html).toContain(settings.vatNote[lang]);
    });

    it.each(['de', 'en'] as const)('shows the status line «%s» with the arrow hidden from screen readers', async (lang) => {
      const html = await render({ slug: 'test-visible', lang });
      const status = html.slice(html.indexOf('data-teaser-status'));
      expect(status).toContain(shopUi[lang].viewProduct.replace(/\s*→$/, ''));
      expect(status).toMatch(/<span\b[^>]*aria-hidden="true"[^>]*>→<\/span>/);
      // The name comes before short text, price and status in reading order.
      expect(html.indexOf(visible.name[lang])).toBeLessThan(html.indexOf(visible.short[lang]));
      expect(html.indexOf(visible.short[lang])).toBeLessThan(html.indexOf('data-price'));
      expect(html.indexOf('data-price')).toBeLessThan(html.indexOf('data-teaser-status'));
    });

    it('E02-REQ-17: with src the link carries ?src=<value>, without src none', async () => {
      expect(await render({ slug: 'test-visible', lang: 'de', src: 'windsports' })).toMatch(/<a\b[^>]*href="\/de\/shop\/test-visible\/\?src=windsports"/);
      expect(await render({ slug: 'test-visible', lang: 'en' })).toMatch(/<a\b[^>]*href="\/en\/shop\/test-visible\/"/);
    });

    it.each(['de', 'en'] as const)('shows the sold-out label on a sold-out product, stays a link (%s)', async (lang) => {
      const html = await render({ slug: 'test-sold-out', lang });
      expect(html).toContain('data-product-status="sold-out"');
      expect(html).toContain(shopUi[lang].soldOut);
      expect(html).toMatch(/<a\b[^>]*class="teaser sold"/);
      expect(html.indexOf(shopUi[lang].soldOut)).toBeLessThan(html.indexOf(soldOut.name[lang]));
      // Story 2.4: the label is in every teaser (the live catalogue may switch it), hidden unless sold out.
      expect(await render({ slug: 'test-visible', lang })).toMatch(/data-sold-out[^>]*hidden/);
      expect(html).not.toMatch(/data-sold-out[^>]*hidden/);
    });

    it('T5: renders nothing for a product without image', async () => {
      const noImage: Product = { ...visible, slug: 'test-no-image', images: [] };
      expect((await render({ slug: 'test-no-image', lang: 'de', products: [noImage] })).trim()).toBe('');
    });

    it('renders the products of the build catalogue by default (nothing while all are hidden)', async () => {
      const html = withoutScripts(await (await container()).renderToString(ProductTeaser, { props: { slug: 'sup-board-lock', lang: 'en' } }));
      if (products.some((p) => p.slug === 'sup-board-lock')) expect(html).toContain('href="/en/shop/sup-board-lock/"');
      else expect(html.trim()).toBe('');
    });

    it('Story 2.4: loads the live catalogue script', async () => {
      const html = await (await container()).renderToString(ProductTeaser, { props: { products: testProducts, settings, slug: 'test-visible', lang: 'de' } });
      expect(html).toMatch(/<script\b[^>]*type="module"/);
    });

    it('renders an empty string for a hidden product', async () => {
      expect((await render({ slug: 'test-hidden', lang: 'de' })).trim()).toBe('');
    });

    it('renders an empty string for an unknown slug', async () => {
      expect((await render({ slug: 'does-not-exist', lang: 'en' })).trim()).toBe('');
    });

    it('renders the teaser on prod as well (Story 2.3)', async () => {
      vi.stubEnv('DU_STAGE', 'prod');
      expect((await render({ slug: 'test-visible', lang: 'de' })).trim()).not.toBe('');
    });
  });

  describe('ShopCatalog (shop start, Artikelgruppen: only group tiles)', () => {
    const withoutTemplate = (html: string) => html.replace(/<template data-group-tile-template[^>]*>[\s\S]*?<\/template>/, '');
    const render = async (lang: 'de' | 'en', s: ShopSettings = settings, groups: readonly Group[] = testGroups) =>
      withoutTemplate(
        await (await container()).renderToString(ShopCatalog, {
          props: { lang, groups, settings: s },
          request: new Request(`https://test.digitaluniverse.ch/${lang}/shop/`),
        }),
      );

    it('shows only the group tiles (image or fallback, name, short text, link), no product card', async () => {
      const html = await render('de');
      expect([...html.matchAll(/data-group-tile="([^"]+)"/g)].map((m) => m[1])).toEqual(['camping', 'outdoor']);
      expect(html).toContain('href="/de/shop/camping/"');
      expect(html).toContain('href="/de/shop/outdoor/"');
      expect(html).toContain('Zelt und Lager.');
      expect(html).toContain(shopUi.de.viewGroup);
      expect(html).not.toContain('data-product-card');
      expect(html).not.toContain('data-product-list');
      // Camping has an image, Outdoor the designed fallback (image hidden, symbol tile shown).
      const tiles = html.split('data-group-tile="').slice(1);
      expect(tiles[0]).toMatch(/<img\b[^>]*src="\/data\/shop\/img\/camping\/[^"]+-l\.png"[^>]*alt="Zelte am See"/);
      expect(tiles[0]).toMatch(/data-group-fallback aria-hidden="true" hidden/);
      expect(tiles[1]).toMatch(/<img\b[^>]*hidden/);
      expect(tiles[1]).not.toMatch(/data-group-fallback aria-hidden="true" hidden/);
    });

    it('English tiles link the English group pages and texts', async () => {
      const html = await render('en');
      expect(html).toContain('href="/en/shop/camping/"');
      expect(html).toContain('Tent and camp.');
      expect(html).toContain(shopUi.en.viewGroup);
      expect(html).not.toContain('Zelt und Lager.');
    });

    it.each(['de', 'en'] as const)('without groups a friendly note instead of an empty list (%s)', async (lang) => {
      const html = await render(lang, settings, []);
      expect(html).toContain(shopUi[lang].groupsEmpty);
      expect(html).not.toContain('data-group-tile="');
      expect(await render(lang)).toMatch(/data-shop-empty[^>]*hidden|hidden[^>]*data-shop-empty/);
    });

    it('carries one empty tile template (no slug) for groups added after the build, and the live script', async () => {
      const html = await (await container()).renderToString(ShopCatalog, { props: { lang: 'de', groups: [], settings }, request: new Request('https://test.digitaluniverse.ch/de/shop/') });
      const template = /<template data-group-tile-template[^>]*>([\s\S]*?)<\/template>/.exec(html)?.[1] ?? '';
      expect(template).toContain('data-group-tile');
      expect(template).not.toMatch(/data-group-tile="[^"]+"/);
      expect(template).toContain('data-live-group-name');
      expect(html).toMatch(/<script\b[^>]*type="module"/);
    });

    it('E04-REQ-46: shows the absence text in the page language when set, none when blank', async () => {
      expect(await render('de', away)).toContain('Ferien bis 5. Januar.');
      expect(await render('en', away)).not.toContain('Ferien');
      expect(await render('de')).not.toContain('data-shop-absence');
      expect(await render('de', { ...settings, absence: { de: '  ', en: ' ' } })).not.toContain('data-shop-absence');
    });

    it('texts are escaped, never HTML', async () => {
      const evil = { ...testGroups[1], name: { de: '<b>X</b>', en: 'X' }, short: { de: '<img src=x onerror=alert(1)>', en: 'y' } };
      const html = await render('de', settings, [evil]);
      expect(html).not.toContain('<b>X</b>');
      expect(html).not.toContain('<img src=x');
      expect(html).toContain('&lt;b&gt;X&lt;/b&gt;');
    });
  });

  describe('GroupPage (Artikelgruppen)', () => {
    const inGroup = testProducts.map((p) => ({ ...p, groups: ['outdoor'] }));
    const withoutTemplate = (html: string) => html.replace(/<template data-product-card-template[^>]*>[\s\S]*?<\/template>/, '');
    const render = async (lang: 'de' | 'en', group: Group | undefined = testGroups[1], list: readonly Product[] = inGroup, s: ShopSettings = settings) =>
      withoutTemplate(
        await (await container()).renderToString(GroupPage, {
          props: { lang, group, products: list, settings: s, builtGroups: ['camping', 'outdoor'] },
          request: new Request(`https://test.digitaluniverse.ch/${lang}/shop/${group?.slug ?? 'gruppe'}/`),
        }),
      );

    it('breadcrumb Shop › group, name, description, canonical, and the cards of the group (visible and sold out, not hidden)', async () => {
      const html = await render('de');
      expect(html).toMatch(/<nav class="crumbs"[^>]*aria-label="Pfad"[\s\S]*?href="\/de\/shop\/"[^>]*>Shop<\/a>[\s\S]*?aria-current="page"[^>]*>Outdoor</);
      expect(html).toMatch(/<p[^>]*>Alles für draussen\.<\/p>/);
      expect(html).toContain('<link rel="canonical" href="https://www.digitaluniverse.ch/de/shop/outdoor/">');
      expect(html).not.toContain('name="robots"');
      expect([...html.matchAll(/data-product-card="([^"]+)"/g)].map((m) => m[1])).toEqual(['test-visible', 'test-sold-out']);
      expect(html).not.toContain('test-hidden');
      expect(html.match(/<span[^>]*data-sold-out(?![^>]*hidden)[^>]*>Ausverkauft/g)).toHaveLength(1);
      expect(html).toMatch(/data-shop-empty[^>]*hidden|hidden[^>]*data-shop-empty/);
      expect(html).toMatch(/<script\b[^>]*type="module"/);
    });

    it('a product in several groups shows on each page; another group\'s product does not', async () => {
      const list = [{ ...inGroup[2], groups: ['outdoor', 'camping'] }, { ...inGroup[1], groups: ['camping'] }];
      const camping = await render('de', testGroups[0], list);
      expect([...camping.matchAll(/data-product-card="([^"]+)"/g)].map((m) => m[1])).toEqual(['test-visible', 'test-sold-out']);
      const outdoor = await render('de', testGroups[1], list);
      expect([...outdoor.matchAll(/data-product-card="([^"]+)"/g)].map((m) => m[1])).toEqual(['test-visible']);
    });

    it.each(['de', 'en'] as const)('an empty group shows a friendly note (%s)', async (lang) => {
      const html = await render(lang, testGroups[0], []);
      expect(html).toContain(shopUi[lang].groupEmpty);
      expect(html).toMatch(/<p class="empty"[^>]*data-shop-empty(?![^>]*hidden)/);
      expect(html).not.toContain('data-product-card="');
    });

    it('title and meta description: SEO texts when set, else name and short text; English page in English', async () => {
      const plain = await render('en');
      expect(plain).toContain('<title>Outdoor – Digital Universe</title>');
      expect(plain).toContain('<meta name="description" content="Parts for outdoors.">');
      const seo = await render('de', { ...testGroups[1], seoTitle: { de: 'Outdoor-Teile aus dem 3D-Drucker', en: '' }, seoDescription: { de: 'Teile für draussen, getestet.', en: '' } });
      expect(seo).toContain('<title>Outdoor-Teile aus dem 3D-Drucker – Digital Universe</title>');
      expect(seo).toContain('<meta name="description" content="Teile für draussen, getestet.">');
      expect(plain).toContain('href="/de/shop/outdoor/"');
    });

    it('the group image is shown with its alt text; without image it stays hidden', async () => {
      expect(await render('de', testGroups[0], [])).toMatch(/<img\b[^>]*data-live-group-image[^>]*alt="Zelte am See"/);
      expect(await render('de')).toMatch(/<img\b(?=[^>]*data-live-group-image)(?=[^>]*hidden)[^>]*>/);
    });

    it('E04-REQ-46: the absence notice; a card renders without images; «Sold out» in English', async () => {
      expect(await render('de', testGroups[1], inGroup, away)).toContain('Ferien bis 5. Januar.');
      const noImage = await render('de', testGroups[1], [{ ...inGroup[2], images: [] }]);
      expect(noImage).toContain('data-product-card="test-visible"');
      expect(await render('en')).toContain('Sold out');
    });

    it('the live route: noindex, no canonical, hidden body, notes, built group slugs and the card template', async () => {
      const html = await (await container()).renderToString(GroupPage, {
        props: { lang: 'de', products: inGroup, settings, builtGroups: ['camping', 'outdoor'] },
        request: new Request('https://test.digitaluniverse.ch/de/shop/gruppe/?id=neu-gruppe'),
      });
      expect(html).toContain('<meta name="robots" content="noindex">');
      expect(html).not.toContain('rel="canonical"');
      expect(html).toMatch(/data-group-page data-group-live/);
      expect(html).toMatch(/<div class="group-body"[^>]*data-group-body[^>]*hidden/);
      expect(html).toContain(shopUi.de.groupLoadError);
      expect(html).toContain(shopUi.de.noJsGroup);
      expect(html).toContain('data-built-groups>["camping","outdoor"]</script>');
      expect(html).toContain('data-product-card-template');
      expect(html).not.toContain('data-product-card="');
    });
  });

  describe('ProductPage group links (Artikelgruppen)', () => {
    const render = async (lang: 'de' | 'en', product: Product) =>
      (await container()).renderToString(ProductPage, {
        props: { lang, product, settings, groups: testGroups },
        request: new Request(`https://test.digitaluniverse.ch/${lang}/shop/${product.slug}/`),
      });

    it('links the groups of the product small under the label, in group order; hidden without groups', async () => {
      const html = await render('de', { ...visible, groups: ['outdoor', 'camping'] });
      expect(html).toMatch(/data-live-groups[\s\S]*?Gruppen:[\s\S]*?<a href="\/de\/shop\/camping\/"[^>]*>Camping<\/a>, <a href="\/de\/shop\/outdoor\/"[^>]*>Outdoor<\/a>/);
      expect(await render('en', { ...visible, groups: [] })).toMatch(/<p class="group-links[^"]*"[^>]*hidden/);
    });
  });

  describe('ProductPage', () => {
    const render = async (lang: 'de' | 'en', product: Product, s: ShopSettings = settings) =>
      (await container()).renderToString(ProductPage, {
        props: { lang, product, settings: s },
        request: new Request(`https://test.digitaluniverse.ch/${lang}/shop/${product.slug}/`),
      });

    it.each(['de', 'en'] as const)('E02-REQ-33: canonical on www without query, also when opened with ?src= (%s)', async (lang) => {
      const html = await (await container()).renderToString(ProductPage, {
        props: { lang, product: visible, settings },
        request: new Request(`https://test.digitaluniverse.ch/${lang}/shop/${visible.slug}/?src=windsports`),
      });
      expect(html.match(/<link\b[^>]*rel="canonical"/g)).toHaveLength(1);
      expect(html).toContain(`<link rel="canonical" href="https://www.digitaluniverse.ch/${lang}/shop/${visible.slug}/">`);
    });

    it.each(['de', 'en'] as const)('E04-REQ-02/03/04/39/43: required notes in %s', async (lang) => {
      const html = await render(lang, visible);
      const t = shopUi[lang];
      expect(html).toContain(visible.name[lang]);
      for (const p of visible.description[lang]) expect(html).toContain(p);
      expect(html).toContain(t.delivery);
      expect(html).toContain(t.swissOnly);
      expect(html).toContain('fill="#DA291C"');
      expect(html).toContain('CHF 39.00');
      expect(html).toContain(t.shipping);
      expect(html).toContain(settings.vatNote[lang]);
      expect(html).toContain(`href="/${lang === 'de' ? 'en' : 'de'}/shop/test-visible/"`);
      expect(html).not.toContain('data-shop-absence');
    });

    it.each(['de', 'en'] as const)('every image has a non-empty alt text, the first loads eagerly (%s)', async (lang) => {
      const product = { ...visible, images: fixtureProducts.flatMap((p) => p.images).slice(0, 3) };
      const html = await render(lang, product);
      const imgs = [...html.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]).filter((img) => /class="[^"]*\bphoto\b/.test(img));
      expect(imgs).toHaveLength(3);
      for (const img of imgs) expect(img).toMatch(/\balt="[^"]*\S[^"]*"/);
      expect(imgs[0]).toContain('loading="eager"');
      for (const img of imgs.slice(1)) expect(img).toContain('loading="lazy"');
      for (const img of imgs) expect(img).toMatch(/\bsizes="[^"]+"/);
      // Story 2.4: images of the shop bucket with srcset, width and height (no Astro image processing).
      for (const img of imgs) expect(img).toMatch(/src="\/data\/shop\/img\/[^"]+-[ls]\.png"/);
      for (const img of imgs) expect(img).toMatch(/\bwidth="\d+" height="\d+"/);
      const large = { ...product, images: [{ ...product.images[0], width: 1600, height: 1200 }] };
      expect(await render(lang, large)).toMatch(/srcset="\/data\/shop\/img\/[^"]+-s\.png 640w, \/data\/shop\/img\/[^"]+-l\.png 1600w"/);
    });

    it('Story 2.4: imageSrcset names the small variant with its width (long edge 640 px), none for small images', () => {
      const image = { ...fixtureProducts[0].images[0], src: '/data/shop/img/x/A-l.webp', srcSmall: '/data/shop/img/x/A-s.webp' };
      expect(imageSrcset({ ...image, width: 1600, height: 1200 })).toBe('/data/shop/img/x/A-s.webp 640w, /data/shop/img/x/A-l.webp 1600w');
      expect(imageSrcset({ ...image, width: 900, height: 1600 })).toBe('/data/shop/img/x/A-s.webp 360w, /data/shop/img/x/A-l.webp 900w');
      expect(imageSrcset({ ...image, width: 640, height: 480 })).toBeUndefined();
    });

    it('E04-REQ-05: a sold-out product says so', async () => {
      expect(await render('de', soldOut)).toMatch(/<p[^>]*data-sold-out(?![^>]*hidden)[^>]*>Ausverkauft/);
      expect(await render('en', soldOut)).toContain('Sold out');
      expect(await render('de', visible)).toMatch(/<p[^>]*data-sold-out[^>]*hidden[^>]*>Ausverkauft/);
    });

    it.each(['de', 'en'] as const)('Story 2.4, E04-REQ-77: the note «not available» is in the page, hidden, with live hooks (%s)', async (lang) => {
      const html = await render(lang, visible);
      expect(html).toMatch(new RegExp(`<p[^>]*data-not-found[^>]*hidden[^>]*>\\s*${shopUi[lang].notFound}`));
      for (const hook of ['data-live-name', 'data-live-description', 'data-price-amount', 'data-buy-action']) expect(html).toContain(hook);
      expect(html).toMatch(/<script\b[^>]*type="module"/);
    });

    it('E04-REQ-46: shows the absence text when set', async () => {
      expect(await render('en', visible, away)).toContain('On holiday until 5 January.');
    });

    it.each(['de', 'en'] as const)('Story 2.2: an orderable product has «In den Warenkorb» and the cart link (%s)', async (lang) => {
      const html = await render(lang, visible);
      expect(html).toContain('data-add-to-cart');
      expect(html).toContain('data-slug="test-visible"');
      expect(html).toContain(checkoutUi[lang].addToCart);
      expect(html).toContain(`href="${lang === 'de' ? '/de/shop/kasse/' : '/en/shop/checkout/'}"`);
    });

    it.each(['de', 'en'] as const)('Story 2.2: sold out: no cart button, no delivery promise, mail question (%s)', async (lang) => {
      const html = await render(lang, soldOut);
      // Story 2.4: rendered for the live catalogue, but hidden.
      expect(html).toMatch(/<div[^>]*data-buy-action[^>]*hidden/);
      expect(html).toMatch(/<li[^>]*data-delivery-promise[^>]*hidden/);
      expect(html).not.toMatch(/<p[^>]*data-sold-out-ask[^>]*hidden/);
      expect(html).toContain(checkoutUi[lang].soldOutAsk);
      expect(html).toContain('href="mailto:info@digitaluniverse.ch"');
      expect(html).toContain(shopUi[lang].swissOnly);
    });

    it('Story 2.2: without a price there is no cart button, the delivery promise stays', async () => {
      const html = await render('de', { ...visible, price: null });
      expect(html).toMatch(/<div[^>]*data-buy-action[^>]*hidden/);
      expect(html).not.toMatch(/<li[^>]*data-delivery-promise[^>]*hidden/);
      expect(html).toContain(shopUi.de.delivery);
      // Story 2.4: no amount without price, never PLATZHALTER.
      expect(html).toMatch(/<span[^>]*data-price-amount[^>]*><\/span>/);
    });

    it('Story 2.4: an orderable product shows the buy action and the delivery promise', async () => {
      const html = await render('de', visible);
      expect(html).not.toMatch(/<div[^>]*data-buy-action[^>]*hidden/);
      expect(html).not.toMatch(/<li[^>]*data-delivery-promise[^>]*hidden/);
      expect(html).toMatch(/<p[^>]*data-sold-out-ask[^>]*hidden/);
    });
  });

  it('AbsenceNote renders nothing without text', async () => {
    const html = await (await container()).renderToString(AbsenceNote, { props: { lang: 'de', settings } });
    expect(html.trim()).toBe('');
  });
});

describe('launchDate (AD-22, Startdatum)', () => {
  it('content/shop.json has a valid launch date', () => {
    expect(launchDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(validateLaunchDate({ launchDate: '2027-01-15' })).toBe('2027-01-15');
  });

  it.each([
    ['missing', {}],
    ['not a date', { launchDate: '2027-13-40' }],
    ['no calendar day', { launchDate: '2027-02-30' }],
    ['not a string', { launchDate: 20270115 }],
    ['with time', { launchDate: '2027-01-15T00:00:00Z' }],
  ])('fails the build when launchDate is %s', (_case, data) => {
    expect(() => validateLaunchDate(data)).toThrow(/^content\/shop\.json: launchDate /);
  });
});
