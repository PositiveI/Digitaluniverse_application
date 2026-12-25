// E02-REQ-06/13/14/15/16/17/33, INV-1: shop section «Teile fürs Brett» of the microsite Windsports.
// Container tests with test products for the states T1–T4 and prod; build-output tests depend on the
// stage of the build: without DU_STAGE the section, the teaser links with ?src=windsports and the
// canonical of the product pages; with DU_STAGE=prod none of it.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WindsportsShop from '../src/components/WindsportsShop.astro';
import { shopEnabled, shopPath, shopUi, teaserProduct, type Product, type ShopSettings } from '../src/shop';
import { storeUrl, TEASER_SLUGS, TEASER_SRC, windsportsPath, windsportsText } from '../src/windsports';
import { pagePath } from '../src/i18n';
import { fixture } from './fixtures';
import { seedProducts } from '../../shared/src/seed.ts';

const langs = ['de', 'en'] as const;
const settings: ShopSettings = { vatNote: { de: 'MWST-Test', en: 'VAT test' }, absence: { de: '', en: '' } };

const guard: Product = { ...fixture('windsurf-nose-guard'), status: 'visible', price: 3900 };
const lock: Product = { ...fixture('sup-board-lock'), status: 'visible', price: 2900 };
const with_ = (changes: Partial<Record<'guard' | 'lock', Partial<Product>>>): Product[] => [
  { ...guard, ...changes.guard },
  { ...lock, ...changes.lock },
];

// Component scripts (live catalogue, Story 2.4) are rendered even when the section is empty.
const withoutScripts = (html: string) => html.replace(/<script\b[^>]*><\/script>/g, '');
const teaserSlugs = (html: string) => [...html.matchAll(/data-product-teaser="([^"]+)"/g)].map((m) => m[1]);
// Story 2.5: the teaser template for products listed after the build is not a built teaser.
const withoutTemplate = (html: string) => html.replace(/<template data-product-teaser-template[^>]*>[\s\S]*?<\/template>/g, '');
/** Story 2.5: the band is in the page but hidden (without JavaScript nothing shows: no heading, no frame). */
const bandHidden = (html: string) => /<div\b[^>]*data-shop-band-wrap[^>]*\shidden[\s>=]/.test(html);

beforeEach(() => {
  vi.stubEnv('DU_STAGE', '');
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('TEASER_SLUGS', () => {
  it('E02-REQ-13: Windsurf Nose Guard before SUP Board Lock, both product files exist', () => {
    expect(TEASER_SLUGS).toEqual(['windsurf-nose-guard', 'sup-board-lock']);
    const seeded = seedProducts(fileURLToPath(new URL('../../content', import.meta.url)), { wwwRules: false, now: new Date() }).products;
    for (const slug of TEASER_SLUGS) expect(seeded.some((p) => p.slug === slug), slug).toBe(true);
  });

  it('E02-REQ-13: microcopy of the section (ux-epic), intro in first person, per du', () => {
    expect(windsportsText.de.shopHeading).toBe('Teile fürs Brett');
    expect(windsportsText.en.shopHeading).toBe('Parts for your board');
    expect(windsportsText.de.shopIntro).toBe('Neben Windsports entwickle ich 3D-Druckteile und teste sie selbst auf dem Wasser.');
    expect(windsportsText.en.shopIntro).toBe('Besides Windsports I design 3D-printed parts and test them on the water myself.');
    expect(shopUi.de.swissOnly).toBe('Lieferung nur Schweiz');
    expect(shopUi.en.swissOnly).toBe('Delivery within Switzerland only');
  });
});

describe('WindsportsShop component', () => {
  const render = async (lang: 'de' | 'en', list: readonly Product[]) =>
    withoutTemplate(withoutScripts(await (await AstroContainer.create()).renderToString(WindsportsShop, { props: { lang, products: list, settings } })));

  it.each(langs)('T1: both visible: section with label, h2, intro, Swiss pill and two teasers in order (%s)', async (lang) => {
    const html = await render(lang, with_({}));
    const t = windsportsText[lang];
    expect(html).toMatch(/<section\b(?=[^>]*class="shop-band")(?=[^>]*aria-labelledby="shop-heading")[^>]*>/);
    expect(html).toMatch(new RegExp(`<h2\\b[^>]*id="shop-heading"[^>]*>${t.shopHeading}</h2>`));
    expect(html).toContain(`>${shopUi[lang].pill}<`);
    expect(html).toContain(t.shopIntro);
    expect(html).toContain(shopUi[lang].swissOnly);
    expect(teaserSlugs(html)).toEqual(['windsurf-nose-guard', 'sup-board-lock']);
    expect(html).not.toContain('class="teasers single"');
    // Label, heading, intro and pill come before the teasers.
    expect(html.indexOf(t.shopIntro)).toBeLessThan(html.indexOf(shopUi[lang].swissOnly));
    expect(html.indexOf(shopUi[lang].swissOnly)).toBeLessThan(html.indexOf('data-product-teaser'));
    for (const p of [guard, lock]) {
      expect(html).toContain(p.name[lang]);
      expect(html).toContain(p.short[lang]);
    }
  });

  it.each(langs)('E02-REQ-14/17: every teaser links to its product page in the same language with ?src=windsports (%s)', async (lang) => {
    const html = await render(lang, with_({}));
    const hrefs = [...html.matchAll(/<a\b[^>]*href="([^"]+)"/g)].map((m) => m[1]);
    expect(hrefs).toEqual(TEASER_SLUGS.map((slug) => `${shopPath(lang, slug)}?src=${TEASER_SRC}`));
    expect(html.match(/<img\b[^>]*>/g)?.every((img) => /\salt(="")?[\s>]/.test(img))).toBe(true);
  });

  it('INV-1: German section has only German texts, English only English', async () => {
    const de = await render('de', with_({}));
    const en = await render('en', with_({}));
    for (const key of ['shopHeading', 'shopIntro'] as const) {
      expect(de).not.toContain(windsportsText.en[key]);
      expect(en).not.toContain(windsportsText.de[key]);
    }
    for (const key of ['pill', 'swissOnly', 'productLabel', 'shipping'] as const) {
      expect(de).not.toContain(shopUi.en[key]);
      expect(en).not.toContain(shopUi.de[key]);
    }
    for (const p of [guard, lock]) {
      expect(de).not.toContain(p.short.en);
      expect(en).not.toContain(p.short.de);
    }
    expect(de).toContain('Zum Teil');
    expect(en).toContain('View part');
  });

  it.each(langs)('T2: sold out: pill «Ausverkauft», teaser stays a link (%s)', async (lang) => {
    const html = await render(lang, with_({ lock: { status: 'sold-out' } }));
    expect(teaserSlugs(html)).toEqual(['windsurf-nose-guard', 'sup-board-lock']);
    expect(html).toMatch(/<a\b[^>]*class="teaser sold"[^>]*href="\/[a-z]{2}\/shop\/sup-board-lock\/\?src=windsports"/);
    // Every teaser carries the sold-out pill for the live catalogue; only the sold-out one shows it.
    expect(html.match(new RegExp(`<span[^>]*data-sold-out(?![^>]*hidden)[^>]*>${shopUi[lang].soldOut}<`, "g"))).toHaveLength(1);
    expect(html.match(new RegExp(`<span[^>]*data-sold-out[^>]*hidden[^>]*>${shopUi[lang].soldOut}<`, "g"))).toHaveLength(1);
  });

  it('T3: one hidden or unknown: the other one alone (single column, max. 560px)', async () => {
    const hiddenLock = await render('de', with_({ lock: { status: 'hidden' } }));
    expect(teaserSlugs(hiddenLock)).toEqual(['windsurf-nose-guard']);
    expect(hiddenLock).toContain('class="teasers single"');
    const unknownGuard = await render('en', [lock]);
    expect(teaserSlugs(unknownGuard)).toEqual(['sup-board-lock']);
    expect(unknownGuard).toContain('class="teasers single"');
  });

  it('T4 / T5: none left (hidden or without image): band hidden, no teaser (no section, heading or frame visible)', async () => {
    for (const list of [with_({ guard: { status: 'hidden' }, lock: { status: 'hidden' } }), with_({ guard: { images: [] }, lock: { status: 'hidden' } }), []]) {
      const html = await render('de', list);
      expect(bandHidden(html)).toBe(true);
      expect(html).not.toContain('data-product-teaser');
    }
    expect(bandHidden(await render('de', with_({})))).toBe(false);
  });

  it('Story 2.5: the band carries the teaser order and an empty teaser template for the live catalogue', async () => {
    const html = withoutScripts(await (await AstroContainer.create()).renderToString(WindsportsShop, { props: { lang: 'de', products: [], settings } }));
    expect(html).toContain('data-teaser-slugs="[&quot;windsurf-nose-guard&quot;,&quot;sup-board-lock&quot;]"');
    expect(html).toContain(`data-teaser-src="${TEASER_SRC}"`);
    const template = /<template data-product-teaser-template[^>]*>([\s\S]*?)<\/template>/.exec(html)?.[1] ?? '';
    expect(template).toContain('data-product-teaser');
    expect(template).not.toMatch(/data-product-teaser="[^"]+"/);
  });

  it('E02-REQ-06: prod shows the section too (since Story 2.3 the release gate check:release blocks www, not the stage)', async () => {
    vi.stubEnv('DU_STAGE', 'prod');
    expect(teaserSlugs(await render('de', with_({})))).toEqual(['windsurf-nose-guard', 'sup-board-lock']);
    expect(teaserSlugs(await render('en', with_({})))).toEqual(['windsurf-nose-guard', 'sup-board-lock']);
  });
});

describe('built microsite: shop section', () => {
  const dist = fileURLToPath(new URL('../dist', import.meta.url));
  if (!existsSync(dist)) {
    it('needs a build first', () => {
      throw new Error('site/dist is missing: run "npm run build" before the tests');
    });
    return;
  }
  const read = (path: string) => readFileSync(join(dist, ...path.split('/').filter(Boolean), 'index.html'), 'utf8');
  const band = (html: string) => /<section\b[^>]*data-shop-band[^>]*>([\s\S]*?)<\/section>/.exec(html)?.[1];

  for (const lang of langs) {
    const path = windsportsPath(lang);

    const expected = TEASER_SLUGS.filter((slug) => teaserProduct(slug));
    if (shopEnabled() && expected.length === 0) {
      it(`Story 2.4/2.5: ${path} hides the shop section while no teaser product is listed in the build catalogue`, () => {
        const html = read(path);
        expect(bandHidden(html)).toBe(true);
        expect(withoutTemplate(html)).not.toContain('data-product-teaser');
      });
    } else if (shopEnabled()) {

      it(`E02-REQ-13: ${path} shows the section after the features and before the closing`, () => {
        const html = read(path);
        const section = html.search(/<section\b[^>]*data-shop-band/);
        expect(section).toBeGreaterThan(html.indexOf('id="features-heading"'));
        expect(section).toBeLessThan(html.indexOf('data-closing'));
        expect(html.indexOf('id="features-heading"')).toBeGreaterThan(-1);
        const body = band(html)!;
        expect(body).toContain(windsportsText[lang].shopHeading);
        expect(body).toContain(windsportsText[lang].shopIntro);
        expect(body).toContain(shopUi[lang].swissOnly);
        expect(teaserSlugs(body)).toEqual(expected);
      });

      it(`E02-REQ-14/15/17: ${path} teasers link with ?src=windsports to built product pages, name and short text from the product file`, () => {
        // The hidden <template> for live teasers (Story 2.5) is not a teaser.
        const body = band(withoutTemplate(read(path)))!;
        const teasers = [...body.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)];
        expect(teasers).toHaveLength(expected.length);
        teasers.forEach(([, attrs, inner], i) => {
          const product = teaserProduct(expected[i])!;
          const href = /href="([^"]+)"/.exec(attrs)![1];
          expect(href).toBe(`${shopPath(lang, product.slug)}?src=windsports`);
          // The link without its query is a built product page in the same language (E02-REQ-14).
          const page = read(href.split('?')[0]);
          expect(page).toMatch(new RegExp(`<html lang="${lang}"`));
          expect(page).toContain(`data-product-page="${product.slug}"`);
          expect(inner).toContain(product.name[lang]);
          expect(inner).toContain(product.short[lang]);
          expect(inner).toMatch(/<img\b[^>]*src="\/data\/shop\/img\/[^"]+"[^>]*\salt(="")?[\s>]/);
          expect(inner).toMatch(/<span\b[^>]*aria-hidden="true"[^>]*>→<\/span>/);
        });
      });

      it(`E02-REQ-17: ${path} carries src= only on teaser links, not on store or home links`, () => {
        const html = read(path);
        const hrefs = [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
        expect(hrefs.filter((h) => h.includes('src=')).length).toBe(expected.length);
        for (const h of hrefs.filter((h) => h.includes('src='))) expect(h).toMatch(/^\/(de|en)\/shop\/[^/]+\/\?src=windsports$/);
        expect(hrefs).toContain(storeUrl);
        expect(hrefs).toContain(pagePath(lang, 'home'));
      });

      for (const slug of TEASER_SLUGS) {
        it(`E02-REQ-33: ${shopPath(lang, slug)} sets the canonical on www without query`, () => {
          const html = read(shopPath(lang, slug));
          expect(html.match(/<link\b[^>]*rel="canonical"/g)).toHaveLength(1);
          expect(html).toContain(`<link rel="canonical" href="https://www.digitaluniverse.ch${shopPath(lang, slug)}">`);
        });
      }
    } else {
      it(`E02-REQ-06: ${path} on prod has no shop section and no link to /shop/`, () => {
        const html = read(path);
        expect(html).not.toContain('data-shop-band');
        expect(html).not.toContain('data-product-teaser');
        expect(html).not.toContain('/shop/');
        expect(html).not.toContain(windsportsText[lang].shopHeading);
      });
    }
  }

  // E02-REQ-31 (D-2): the privacy policy names the move from the microsite into the shop as an
  // evaluation of the access logs, in both languages and on every stage.
  it.each([
    ['/de/datenschutz/', 'Zugriffsprotokolle', ['Besuche der Microseite Windsports über einen Teaser in den Shop wechseln', '«src=windsports»', 'ohne Cookie']],
    ['/en/privacy/', 'Access logs', ['visits of the Windsports microsite move on to the shop through a teaser', '«src=windsports»', 'without a cookie']],
  ] as const)('E02-REQ-31: %s names the move from the microsite into the shop under «%s»', (path, heading, parts) => {
    const html = read(path).replace(/\s+/g, ' ');
    const start = html.indexOf(`>${heading}</h2>`);
    expect(start).toBeGreaterThan(-1);
    const section = html.slice(start, html.indexOf('<h2', start));
    for (const part of parts) expect(section).toContain(part);
  });
});
