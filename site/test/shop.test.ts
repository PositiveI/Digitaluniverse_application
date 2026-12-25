// E04 Story 2.1: product files, status logic, price, absence and teaser. Story 2.3: the shop is built on
// every stage, prod included (the release gate replaces the prod lock); launchDate in content/shop.json.
// Container tests render the shop components with test data (sold out, hidden, absence set).
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ProductTeaser from '../src/components/shop/ProductTeaser.astro';
import ShopCatalog from '../src/components/shop/ShopCatalog.astro';
import ProductPage from '../src/components/shop/ProductPage.astro';
import AbsenceNote from '../src/components/shop/AbsenceNote.astro';
import {
  catalogPaths,
  checkOrder,
  formatPrice,
  hasAbsence,
  listedProducts,
  productBySlug,
  productImages,
  productPaths,
  products,
  shopEnabled,
  shopPath,
  shopSettings,
  shopUi,
  launchDate,
  validateLaunchDate,
  teaserProduct,
  validateProduct,
  validateSettings,
  type Product,
  type ShopSettings,
} from '../src/shop';
import { checkoutUi } from '../src/checkout';

const slugs = ['ebike-chain-butler', 'sup-board-lock', 'windsurf-nose-guard', 'action-cam-hardcase'];

const base = products[0];
const visible: Product = { ...base, slug: 'test-visible', order: 1, price: 3900 };
const soldOut: Product = { ...base, slug: 'test-sold-out', order: 2, status: 'sold-out', price: 4500 };
const hidden: Product = { ...base, slug: 'test-hidden', order: 3, status: 'hidden', price: 5000 };
const testProducts = [hidden, soldOut, visible];

const settings: ShopSettings = { vatNote: { de: 'MWST-Test', en: 'VAT test' }, absence: { de: '', en: '' } };
const away: ShopSettings = { ...settings, absence: { de: 'Ferien bis 5. Januar.', en: 'On holiday until 5 January.' } };

/** A valid raw product file as JSON data. */
const raw = () => ({
  slug: 'my-part',
  order: 1,
  status: 'visible',
  price: 3900,
  name: { de: 'Teil', en: 'Part' },
  short: { de: 'Kurz', en: 'Short' },
  description: { de: ['Absatz'], en: ['Paragraph'] },
  images: [{ file: 'ebike-chain-butler.png', alt: { de: 'Bild', en: 'Image' } }],
});

beforeEach(() => {
  vi.stubEnv('DU_STAGE', '');
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('product files (content/products)', () => {
  it('holds a file for each of the 4 parts, slugs unique and equal to the file name', () => {
    expect(products.map((p) => p.slug)).toEqual(expect.arrayContaining(slugs));
    expect(new Set(products.map((p) => p.slug)).size).toBe(products.length);
    expect(products.map((p) => p.name.de)).toEqual(expect.arrayContaining([
      'EBike Chain Butler',
      'SUP Board Lock',
      'Windsurf Nose Guard',
      'Action Cam Hardcase',
    ]));
  });

  it('every product has texts in both languages and its images exist', () => {
    for (const product of products) {
      for (const lang of ['de', 'en'] as const) {
        expect(product.name[lang].trim()).not.toBe('');
        expect(product.short[lang].trim()).not.toBe('');
        expect(product.description[lang].length).toBeGreaterThan(0);
      }
      expect(product.images.length).toBeGreaterThan(0);
      for (const image of product.images) {
        const file = fileURLToPath(new URL(`../../content/products/images/${image.file}`, import.meta.url));
        expect(existsSync(file), image.file).toBe(true);
        expect(image.image.src).toBeTruthy();
      }
    }
  });

  it('shop settings have a VAT note in both languages', () => {
    expect(shopSettings.vatNote.de.trim()).not.toBe('');
    expect(shopSettings.vatNote.en.trim()).not.toBe('');
    expect(typeof shopSettings.absence.de).toBe('string');
    expect(typeof shopSettings.absence.en).toBe('string');
  });
});

describe('validateProduct', () => {
  it('accepts a valid file and resolves its images', () => {
    const product = validateProduct('my-part', raw(), productImages);
    expect(product.slug).toBe('my-part');
    expect(product.images[0].image).toBe(productImages['ebike-chain-butler.png']);
    expect(validateProduct('my-part', { ...raw(), price: null }, productImages).price).toBeNull();
  });

  it.each([
    ['file name differs from slug', 'other-name', {}, /must equal the file name/],
    ['unknown status', 'my-part', { status: 'sichtbar' }, /unknown status "sichtbar"/],
    ['empty name', 'my-part', { name: { de: ' ', en: 'Part' } }, /name\.de must not be empty/],
    ['missing short text', 'my-part', { short: { de: 'Kurz' } }, /short\.en must not be empty/],
    ['empty description', 'my-part', { description: { de: [], en: ['x'] } }, /description\.de/],
    ['missing image file', 'my-part', { images: [{ file: 'nope.jpg', alt: { de: 'a', en: 'b' } }] }, /"nope\.jpg" is missing/],
    ['no images', 'my-part', { images: [] }, /at least one image/],
    ['price in francs', 'my-part', { price: 39.5 }, /price must be a positive integer/],
    ['an empty alt text', 'my-part', { images: [{ file: 'ebike-chain-butler.png', alt: { de: ' ', en: 'Image' } }] }, /images\[0\]\.alt\.de must not be empty/],
    ['a slug with a dot', 'my.part', { slug: 'my.part' }, /slug must be lower case/],
    ['a slug with capitals', 'My-Part', { slug: 'My-Part' }, /slug must be lower case/],
    ['an unknown key (typo)', 'my-part', { prize: 3900 }, /unknown key\(s\) "prize"/],
    ['an unknown image key', 'my-part', { images: [{ file: 'ebike-chain-butler.png', alt: { de: 'a', en: 'b' }, title: 'x' }] }, /images\[0\] has unknown key\(s\) "title"/],
    ['more than 3 images', 'my-part', { images: Array.from({ length: 4 }, () => ({ file: 'ebike-chain-butler.png', alt: { de: 'a', en: 'b' } })) }, /at most 3 images/],
    ['an image name inherited from Object', 'my-part', { images: [{ file: 'constructor', alt: { de: 'a', en: 'b' } }] }, /"constructor" is missing/],
  ])('rejects %s', (_case, fileName, patch, message) => {
    expect(() => validateProduct(fileName, { ...raw(), ...patch }, productImages)).toThrow(message);
  });

  it('checkOrder rejects the same order in two files and accepts unique ones', () => {
    expect(() => checkOrder([visible, { ...soldOut, order: visible.order }])).toThrow(/order 1 is already used by test-visible\.json/);
    expect(() => checkOrder(testProducts)).not.toThrow();
    expect(() => checkOrder(products)).not.toThrow();
  });

  it('validateSettings rejects a missing VAT note', () => {
    expect(() => validateSettings({ vatNote: { de: '', en: 'x' }, absence: { de: '', en: '' } })).toThrow(/vatNote\.de/);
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
    expect(teaserProduct('windsurf-nose-guard')?.slug).toBe('windsurf-nose-guard');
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
    [null, 'CHF PLATZHALTER'],
  ] as const)('%s -> %s', (price, text) => {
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
    const render = async (props: Record<string, unknown>) =>
      (await container()).renderToString(ProductTeaser, { props: { products: testProducts, settings, ...props } });

    it.each(['de', 'en'] as const)('shows name, short text, image and price with one link to the product page (%s)', async (lang) => {
      const html = await render({ slug: 'test-visible', lang });
      expect(html.match(/<a\b/g)).toHaveLength(1);
      expect(html).toMatch(new RegExp(`<a\\b[^>]*href="/${lang}/shop/test-visible/"`));
      expect(html).toContain('data-product-teaser="test-visible"');
      expect(html).toContain(visible.name[lang]);
      expect(html).toContain(visible.short[lang]);
      // Dev renders /_image/?href=<file>…; the build output test checks the optimised /_astro/ file.
      // alt="": the name is already in the link (EXPERIENCE.md «Accessibility Floor»).
      const file = visible.images[0].file.replace('.', '\\.');
      expect(html).toMatch(new RegExp(`<img\\b[^>]*src="[^"]*${file}[^"]*"[^>]*\\salt(="")?[\\s>]`));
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
      expect(await render({ slug: 'test-visible', lang })).not.toContain(shopUi[lang].soldOut);
    });

    it('T5: renders nothing for a product without image', async () => {
      const noImage: Product = { ...visible, slug: 'test-no-image', images: [] };
      expect((await render({ slug: 'test-no-image', lang: 'de', products: [noImage] })).trim()).toBe('');
    });

    it('renders the real products by default', async () => {
      const html = await (await container()).renderToString(ProductTeaser, { props: { slug: 'sup-board-lock', lang: 'en' } });
      expect(html).toContain('href="/en/shop/sup-board-lock/"');
      expect(html).toContain('CHF PLATZHALTER');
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

  describe('ShopCatalog', () => {
    const render = async (lang: 'de' | 'en', s: ShopSettings = settings) =>
      (await container()).renderToString(ShopCatalog, {
        props: { lang, products: testProducts, settings: s },
        request: new Request(`https://test.digitaluniverse.ch/${lang}/shop/`),
      });

    it('E04-REQ-01/05/06: lists visible and sold-out cards, marks sold out, hides hidden', async () => {
      const html = await render('de');
      expect([...html.matchAll(/data-product-card="([^"]+)"/g)].map((m) => m[1])).toEqual(['test-visible', 'test-sold-out']);
      expect(html).not.toContain('test-hidden');
      expect(html).toContain('data-product-status="sold-out"');
      expect(html.match(/Ausverkauft/g)).toHaveLength(1);
      expect(html.match(/data-price/g)).toHaveLength(2);
      expect(html).toContain('<html lang="de"');
    });

    it.each(['de', 'en'] as const)('shows a notice when no product is listed (%s)', async (lang) => {
      const html = await (await container()).renderToString(ShopCatalog, {
        props: { lang, products: [hidden], settings },
        request: new Request(`https://test.digitaluniverse.ch/${lang}/shop/`),
      });
      expect(html).toContain('data-shop-empty');
      expect(html).toContain(shopUi[lang].empty);
      expect(html).not.toContain('data-product-card');
      expect(await render(lang)).not.toContain('data-shop-empty');
    });

    it('renders a card for a product without images', async () => {
      const html = await (await container()).renderToString(ShopCatalog, {
        props: { lang: 'de', products: [{ ...visible, images: [] }], settings },
        request: new Request('https://test.digitaluniverse.ch/de/shop/'),
      });
      expect(html).toContain('data-product-card="test-visible"');
      expect(html).not.toMatch(/<img\b[^>]*class="[^"]*photo/);
    });

    it('E04-REQ-05: shows «Sold out» in English', async () => {
      const html = await render('en');
      expect(html).toContain('Sold out');
      expect(html).not.toContain('Ausverkauft');
    });

    it('E04-REQ-46: shows the absence text in the page language when set', async () => {
      const de = await render('de', away);
      expect(de).toContain('data-shop-absence');
      expect(de).toContain('Ferien bis 5. Januar.');
      const en = await render('en', away);
      expect(en).toContain('On holiday until 5 January.');
      expect(en).not.toContain('Ferien');
    });

    it('E04-REQ-46: no absence element when the text is empty or blank', async () => {
      expect(await render('de')).not.toContain('data-shop-absence');
      expect(await render('de', { ...settings, absence: { de: '  ', en: ' ' } })).not.toContain('data-shop-absence');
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
      const product = { ...visible, images: products.flatMap((p) => p.images).slice(0, 3) };
      const html = await render(lang, product);
      const imgs = [...html.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]).filter((img) => /class="[^"]*\bphoto\b/.test(img));
      expect(imgs).toHaveLength(3);
      for (const img of imgs) expect(img).toMatch(/\balt="[^"]*\S[^"]*"/);
      expect(imgs[0]).toContain('loading="eager"');
      for (const img of imgs.slice(1)) expect(img).toContain('loading="lazy"');
      for (const img of imgs) expect(img).toMatch(/\bsizes="[^"]+"/);
    });

    it('E04-REQ-05: a sold-out product says so', async () => {
      expect(await render('de', soldOut)).toContain('Ausverkauft');
      expect(await render('en', soldOut)).toContain('Sold out');
      expect(await render('de', visible)).not.toContain('Ausverkauft');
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
      expect(html).not.toContain('data-add-to-cart');
      expect(html).not.toContain(shopUi[lang].delivery);
      expect(html).toContain(checkoutUi[lang].soldOutAsk);
      expect(html).toContain('href="mailto:info@digitaluniverse.ch"');
      expect(html).toContain(shopUi[lang].swissOnly);
    });

    it('Story 2.2: without a price there is no cart button, the delivery promise stays', async () => {
      const html = await render('de', { ...visible, price: null });
      expect(html).not.toContain('data-add-to-cart');
      expect(html).toContain(shopUi.de.delivery);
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
