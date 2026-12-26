// E01-REQ-07, INV-4, INV-8: every built page has the footer with imprint and privacy
// links in the page language, and a language switch.
// E01-REQ-08/09/10/11: home page with three area cards, legal pages with their required content,
// no dead links and nothing loaded from other domains.
// E03: consulting microsite Enterprise Architektur in both languages (person, experience, references,
// mailto contact, calm background, diagram, no shop) and the privacy section on contact by e-mail.
// E04 Story 2.3: the shop is built on every stage, prod included (release gate instead of the prod lock);
// shop pages link the terms in the footer; terms and privacy carry the order texts; the admin /admin/ is
// German only, noindex, without language switch, with imprint and privacy in the footer.
// DU_EA (features.ts): the expectations on the microsite Enterprise Architektur hold while it is on; with
// DU_EA=off the build has no EA page, the home page two cards and no HTML file names or links the microsite.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { areaStatus, EA_AREA_ID, visibleAreas } from '../src/areas';
import { EA_ASSET_PREFIXES, eaEnabled } from '../src/features';
import { consulting, consultingMailto, consultingPath, portraitPending, referenceLine, references, type Reference } from '../src/consulting';
import { alternatePath, languages, pagePath, termsSlugs, ui, type Lang } from '../src/i18n';
import { operator } from '../src/imprint';
import { detailPath, formatPrice, groupLivePath, groupMeta, groupProducts, groups, launchDate, listedProducts, products, shippingNote, shopEnabled, shopPath, shopSettings, shopUi } from '../src/shop';
import { checkoutPath, confirmationPath, termsPath, TWINT_QR_PATH } from '../src/checkout';

const dist = fileURLToPath(new URL('../dist', import.meta.url));

/**
 * Story 2.4, E04-REQ-66: true when a module script of the page, or a chunk it imports (transitively),
 * reads the live catalogue /data/shop/products.json.
 */
function loadsLiveCatalog(html: string): boolean {
  const queue = [...html.matchAll(/<script type="module" src="\/_astro\/([^"]+\.js)"/g)].map((m) => m[1]);
  const seen = new Set<string>();
  while (queue.length > 0) {
    const file = queue.shift()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const code = readFileSync(join(dist, '_astro', file), 'utf8');
    if (code.includes('/data/shop/products.json')) return true;
    for (const m of code.matchAll(/(?:from|import)\s*\(?\s*"\.\/([^"]+\.js)"/g)) queue.push(m[1]);
  }
  return false;
}

function htmlFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return htmlFiles(full);
    return entry.name.endsWith('.html') ? [full] : [];
  });
}

/** URL path a file is served under: dist/de/impressum/index.html -> /de/impressum/. */
function urlPath(file: string): string {
  const rel = relative(dist, file).split(sep).join('/');
  return '/' + rel.replace(/(^|\/)index\.html$/, '$1');
}

function blocks(html: string, tag: 'header' | 'footer'): string[] {
  return [...html.matchAll(new RegExp(String.raw`<${tag}\b[^>]*>[\s\S]*?</${tag}>`, 'g'))].map((m) => m[0]);
}

function links(fragment: string): Array<{ href: string; text: string; attrs: string }> {
  return [...fragment.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].map((m) => ({
    attrs: m[1],
    href: /href="([^"]*)"/.exec(m[1])?.[1] ?? '',
    text: m[2].replace(/<[^>]+>/g, '').trim(),
  }));
}

function expectFooter(footer: string, lang: Lang) {
  const found = links(footer);
  expect(found).toContainEqual(expect.objectContaining({ href: pagePath(lang, 'imprint'), text: ui[lang].imprint }));
  expect(found).toContainEqual(expect.objectContaining({ href: pagePath(lang, 'privacy'), text: ui[lang].privacy }));
}

function switchLink(header: string) {
  return links(header).find((l) => l.attrs.includes('data-lang-switch='));
}

describe('build output', () => {
  if (!existsSync(dist)) {
    it('needs a build first', () => {
      throw new Error('site/dist is missing: run "npm run build" before the tests');
    });
    return;
  }

  const files = htmlFiles(dist);
  const ea = eaEnabled();
  const eaPages = ea ? languages.map((lang) => consultingPath(lang)) : [];

  // E04-REQ-37: the shop pages exist on every stage, DU_STAGE=prod included; the release gate keeps www closed.
  const shopPages = (['de', 'en'] as const).flatMap((lang) => [
    shopPath(lang),
    ...listedProducts().map((p) => shopPath(lang, p.slug)),
    // Story 2.5: detail route of products without a static page (/de/shop/artikel/, /en/shop/item/).
    detailPath(lang, 'x').split('?')[0],
    // Artikelgruppen: one page per visible group of the build catalogue, plus the live route of new groups.
    ...groups.map((g) => shopPath(lang, g.slug)),
    groupLivePath(lang, 'x').split('?')[0],
    checkoutPath(lang),
    confirmationPath(lang),
    termsPath(lang),
  ]);
  const ADMIN = '/admin/';
  /** Shop pages whose footer links the terms (catalogue, product, checkout, confirmation, terms). */
  const termsFooterPages = new Set(shopPages);

  it('contains the expected pages', () => {
    expect(files.map(urlPath).sort()).toEqual(
      [
        '/404.html',
        ADMIN,
        '/de/',
        '/de/datenschutz/',
        '/de/impressum/',
        '/de/windsports/',
        '/en/',
        '/en/imprint/',
        '/en/privacy/',
        '/en/windsports/',
        ...eaPages,
        ...shopPages,
      ].sort(),
    );
  });

  // Story 2.5, AD-35: one detail route per language for products the build does not know, 404 forwards there.
  for (const lang of ['de', 'en'] as const) {
    it(`Story 2.5: ${detailPath(lang, 'x').split('?')[0]} is noindex, loads the live script, names the built slugs, no product PLATZHALTER`, () => {
      const html = readFileSync(join(dist, lang, 'shop', lang === 'de' ? 'artikel' : 'item', 'index.html'), 'utf8');
      expect(html).toContain('<meta name="robots" content="noindex">');
      expect(html).toMatch(/<script type="module" src="\/_astro\/ProductPage\.astro_astro_type_script[^"]*\.js">/);
      expect(html).toContain('data-detail');
      const built = /<script type="application\/json" data-built-slugs>([^<]*)<\/script>/.exec(html);
      expect(JSON.parse(built?.[1] ?? 'null')).toEqual(products.map((p) => p.slug));
      // The only PLATZHALTER is the VAT note of the shop settings (content/shop.json), as on every shop page.
      expect(html.replace(/<span class="vat"[^>]*>[^<]*<\/span>/g, '')).not.toContain('PLATZHALTER');
      expect(html).toContain(shopUi[lang].noJsDetail);
    });

    it(`Artikelgruppen: the shop start /${lang}/shop/ carries the tile template for groups added after the build`, () => {
      const html = readFileSync(join(dist, lang, 'shop', 'index.html'), 'utf8');
      expect(html).toMatch(/<template data-group-tile-template[^>]*>[\s\S]*data-group-tile[\s\S]*<\/template>/);
    });

    it(`Artikelgruppen: the live route ${groupLivePath(lang, 'x').split('?')[0]} is noindex, loads the live script, names the built groups`, () => {
      const html = readFileSync(join(dist, lang, 'shop', lang === 'de' ? 'gruppe' : 'group', 'index.html'), 'utf8');
      expect(html).toContain('<meta name="robots" content="noindex">');
      expect(html).not.toContain('rel="canonical"');
      expect(html).toContain('data-group-live');
      expect(loadsLiveCatalog(html)).toBe(true);
      const built = /<script type="application\/json" data-built-groups>([^<]*)<\/script>/.exec(html);
      expect(JSON.parse(built?.[1] ?? 'null')).toEqual(groups.map((g) => g.slug));
      expect(html).toMatch(/<template data-product-card-template[^>]*>[\s\S]*data-product-card[\s\S]*<\/template>/);
    });
  }

  it('Story 2.5: the 404 page loads the forwarding script; no JS bundle contains PLATZHALTER', () => {
    const html = readFileSync(join(dist, '404.html'), 'utf8');
    expect(html).toMatch(/<script type="module" src="\/_astro\/404\.astro_astro_type_script[^"]*\.js">/);
    const bundles = readdirSync(join(dist, '_astro')).filter((f) => f.endsWith('.js'));
    expect(bundles.length).toBeGreaterThan(0);
    for (const file of bundles) expect(readFileSync(join(dist, '_astro', file), 'utf8'), file).not.toContain('PLATZHALTER');
  });

  {
    it('E04-REQ-37: shop, checkout, confirmation, terms, QR and admin are built on every stage', () => {
      expect(shopEnabled()).toBe(true);
      for (const path of ['/de/shop/', '/de/shop/kasse/', '/en/shop/checkout/', '/de/shop/bestaetigung/', '/de/agb/', '/en/terms/', ADMIN]) {
        expect(existsSync(join(dist, ...path.split('/').filter(Boolean), 'index.html')), path).toBe(true);
      }
      expect(existsSync(join(dist, ...TWINT_QR_PATH.split('/').filter(Boolean)))).toBe(true);
    });

    it('E04: builds the catalogue and one page per listed product and language', () => {
      // Shop start, product pages, group pages and the group live route (Artikelgruppen), detail route (Story 2.5),
      // checkout, confirmation, terms.
      expect(shopPages).toHaveLength(2 * (1 + listedProducts().length + groups.length + 5));
    });

    it('E04-REQ-53: the Twint QR is a PNG on the own domain under a fixed path', () => {
      const png = readFileSync(join(dist, ...TWINT_QR_PATH.split('/').filter(Boolean)));
      expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    });

    for (const lang of ['de', 'en'] as const) {
      const t = shopUi[lang];
      const read = (path: string) => readFileSync(join(dist, ...path.split('/').filter(Boolean), 'index.html'), 'utf8');
      const main = (html: string) => /<main\b[^>]*>([\s\S]*)<\/main>/.exec(html)?.[1] ?? '';
      // Story 2.6 (E04-REQ-92): «zzgl. Versand» only next to an amount; never «inkl. Versand».
      const expectPrice = (fragment: string, price: number | null, shipping: number | null, where: string) => {
        const prices = [...fragment.matchAll(/<span\b[^>]*data-price[^>]*>([\s\S]*?)<\/span><\/span><\/span>/g)];
        expect(prices.length, where).toBeGreaterThan(0);
        for (const p of prices) {
          expect(p[1], where).toContain(formatPrice(price));
          const note = shippingNote(lang, price, shipping);
          if (note === '') expect(p[1], where).toMatch(/data-price-shipping[^>]*hidden/);
          else expect(p[1], where).toContain(note);
          expect(p[1], where).not.toMatch(/inkl. Versand|incl. shipping/);
          expect(p[1], where).toContain(shopSettings.vatNote[lang]);
        }
      };

      // Story 2.4: the pills and notes of the live catalogue are always in the page; the build state only
      // decides which ones are hidden.
      const shown = (fragment: string, attr: string) => new RegExp(`<[a-z]+\\b[^>]*${attr}(?![^>]*hidden)[^>]*>`).test(fragment);

      it(`E04-REQ-01, Artikelgruppen: ${shopPath(lang)} shows only the tiles of the groups of the build catalogue in its language`, () => {
        const html = main(read(shopPath(lang)).replace(/<template\b[\s\S]*?<\/template>/g, ''));
        const tiles = [...html.matchAll(/<a\b([^>]*data-group-tile="([^"]+)"[^>]*)>([\s\S]*?)<\/a>/g)];
        expect(tiles.map((t) => t[2])).toEqual(groups.map((g) => g.slug));
        tiles.forEach((tile, i) => {
          const group = groups[i];
          expect(tile[1]).toContain(`href="${shopPath(lang, group.slug)}"`);
          expect(tile[3]).toContain(group.name[lang]);
          expect(tile[3]).toContain(group.short[lang]);
          expect(tile[3]).toContain(t.viewGroup);
        });
        // No product list on the start page any more.
        expect(html).not.toContain('data-product-card');
        expect(shown(html, 'data-shop-empty')).toBe(groups.length === 0);
        expect(loadsLiveCatalog(read(shopPath(lang)))).toBe(true);
        expect(html.match(/class="grad"/g)).toHaveLength(1);
        expect(html.includes('data-shop-absence')).toBe(shopSettings.absence[lang].trim() !== '');
      });

      for (const group of groups) {
        it(`Artikelgruppen: ${shopPath(lang, group.slug)} has breadcrumb, texts and the cards of its products`, () => {
          const page = read(shopPath(lang, group.slug));
          const html = main(page.replace(/<template\b[\s\S]*?<\/template>/g, ''));
          expect(page).toContain(`<title>${groupMeta(group, lang).title} – Digital Universe</title>`);
          expect(page).toContain(`<link rel="canonical" href="https://www.digitaluniverse.ch${shopPath(lang, group.slug)}">`);
          expect(page).not.toContain('name="robots"');
          expect(html).toMatch(new RegExp(`<nav class="crumbs"[^>]*>[\\s\\S]*?href="${shopPath(lang)}"[\\s\\S]*?aria-current="page"`));
          expect(html).toContain(group.name[lang]);
          const cards = [...html.matchAll(/<a\b([^>]*data-product-card="([^"]+)"[^>]*)>([\s\S]*?)<\/a>/g)];
          expect(cards.map((c) => c[2])).toEqual(groupProducts(group.slug).map((p) => p.slug));
          expect(shown(html, 'data-shop-empty')).toBe(groupProducts(group.slug).length === 0);
          expect(loadsLiveCatalog(page)).toBe(true);
          // The other language links the same group page (same slug, INV-8).
          expect(page).toContain(`href="/${lang === 'de' ? 'en' : 'de'}/shop/${group.slug}/"`);
        });
      }

      it(`Story 2.4: the product cards of the group pages (${lang}) carry name, short text, image, price and status`, () => {
        const listed = listedProducts().filter((p) => groups.some((g) => p.groups.includes(g.slug)));
        for (const product of listed) {
          const group = groups.find((g) => product.groups.includes(g.slug))!;
          const html = main(read(shopPath(lang, group.slug)).replace(/<template\b[\s\S]*?<\/template>/g, ''));
          const card = [...html.matchAll(/<a\b([^>]*data-product-card="([^"]+)"[^>]*)>([\s\S]*?)<\/a>/g)].find((c) => c[2] === product.slug)!;
          expect(card[1]).toContain(`href="${shopPath(lang, product.slug)}"`);
          expect(card[3]).toContain(product.name[lang]);
          expect(card[3]).toContain(product.short[lang]);
          expect(card[3]).toMatch(/<img\b[^>]*src="\/data\/shop\/img\/[^"]+"[^>]*alt="[^"]+"/);
          expectPrice(card[3], product.price, product.shipping, product.slug);
          expect(shown(card[3], 'data-sold-out')).toBe(product.status === 'sold-out');
        }
      });

      for (const product of listedProducts()) {
        it(`E04-REQ-02/03/04/39/43/46, INV-2: ${shopPath(lang, product.slug)} has its content and required notes`, () => {
          const html = main(read(shopPath(lang, product.slug)));
          expect(loadsLiveCatalog(read(shopPath(lang, product.slug)))).toBe(true);
          expect(html).toContain(`<h1`);
          expect(html).toContain(product.name[lang]);
          for (const paragraph of product.description[lang]) expect(html).toContain(paragraph);
          // Story 2.4: photos come from the shop bucket (/data/shop/img/), large image plus small one in srcset.
          expect(html.match(/<img\b[^>]*src="\/data\/shop\/img\/[^"]+"/g)).toHaveLength(product.images.length);
          // The first photo loads the large variant, the others the small one (src), the large one via srcset.
          product.images.forEach((image, i) => expect(html).toContain(`src="${i === 0 ? image.src : image.srcSmall}"`));
          expectPrice(html, product.price, product.shipping, product.slug);
          // Story 2.2/2.4, INV-2: no delivery promise on a sold-out part; the cart button only on an orderable one.
          expect(html).toContain(t.delivery);
          expect(shown(html, 'data-delivery-promise')).toBe(product.status !== 'sold-out');
          expect(shown(html, 'data-buy-action')).toBe(product.status === 'visible' && product.price !== null);
          expect(html).toMatch(new RegExp(`data-swiss-only[\\s\\S]*fill="#DA291C"[\\s\\S]*${t.swissOnly}`));
          expect(html).toContain(`href="${shopPath(lang)}"`);
          expect(shown(html, 'data-sold-out')).toBe(product.status === 'sold-out');
          expect(shown(html, 'data-not-found')).toBe(false);
          expect(html.includes('data-shop-absence')).toBe(shopSettings.absence[lang].trim() !== '');
        });
      }

      it(`E04 Story 2.2: ${checkoutPath(lang)} has the form, AGB and privacy link, delivery promise, noindex`, () => {
        const full = read(checkoutPath(lang));
        const html = main(full);
        expect(full).toContain('<meta name="robots" content="noindex">');
        expect(html).toContain('id="checkout-form"');
        for (const field of ['name', 'email', 'street', 'extra', 'zip', 'city', 'website']) expect(html).toContain(`name="${field}"`);
        expect(html).toContain(`href="${termsPath(lang)}"`);
        expect(html).toContain(`href="${pagePath(lang, 'privacy')}"`);
        expect(html).toContain('data-delivery-promise');
        expect(html).toContain('data-place-order');
        expect(html.includes('data-shop-absence')).toBe(shopSettings.absence[lang].trim() !== '');
        expect(full).toContain('<script type="application/json" data-checkout-products>');
      });

      it(`E04 Story 2.2: ${confirmationPath(lang)} shows QR with alt, download, phone layout, noindex`, () => {
        const full = read(confirmationPath(lang));
        const html = main(full);
        expect(full).toContain('<meta name="robots" content="noindex">');
        expect(html).toMatch(new RegExp(`<img\\b[^>]*src="${TWINT_QR_PATH}"[^>]*alt="[^"]+"`));
        expect(html).toMatch(new RegExp(`<a\\b[^>]*href="${TWINT_QR_PATH}"[^>]*download`));
        expect(html).toContain('data-delivery-promise');
        expect(html.includes('data-shop-absence')).toBe(shopSettings.absence[lang].trim() !== '');
        const css = readdirSync(join(dist, '_astro'))
          .filter((f) => f.endsWith('.css'))
          .map((f) => readFileSync(join(dist, '_astro', f), 'utf8'))
          .join('\n') + full;
        expect(css).toMatch(/@media \(pointer:\s?coarse\) and \((max-width:\s?|width\s?<=\s?)899\.98px\)/);
      });

      it(`E04-REQ-42: ${termsPath(lang)} names order, prices without shipping (Story 2.6), Twint in 14 days, Switzerland in 7 days, returns, warranty`, () => {
        const html = main(read(termsPath(lang))).replace(/\s+/g, ' ');
        const terms = {
          de: ['<h2>Bestellung</h2>', '<h2>Preise</h2>', 'gelten ohne Versand', 'höchste Versandbetrag', 'Den Versand erstatte ich nur, wenn das Teil defekt ist oder ich dir ein falsches Teil geschickt habe.', '<h2>Zahlung mit Twint</h2>', 'innert 14 Tagen', '<h2>Lieferung</h2>', 'nur in die Schweiz', 'innert 7 Tagen', '<h2>Rückgabe</h2>', '<h2>Gewährleistung</h2>'],
          en: ['<h2>Order</h2>', '<h2>Prices</h2>', 'do not include shipping', 'highest shipping amount', 'I refund the shipping only if the part is defective or I sent you the wrong part.', '<h2>Payment with Twint</h2>', 'within 14 days', '<h2>Delivery</h2>', 'only deliver within Switzerland', 'within 7 days', '<h2>Returns</h2>', '<h2>Warranty</h2>'],
        }[lang];
        for (const term of terms) expect(html, term).toContain(term);
        // Story 2.6: the old «shipping included» sentences are gone.
        for (const old of ['enthalten den Versand', 'Weitere Kosten kommen nicht dazu', 'and include shipping', 'There are no further costs']) expect(html, old).not.toContain(old);
        // The only PLATZHALTER is the release mark of the operator while not approved; none after approval.
        expect(html.match(/PLATZHALTER/g)?.length ?? 0).toBe(html.includes('PLATZHALTER: Entwurf, vom Betreiber zu prüfen und freizugeben') ? 1 : 0);
        expect(html).toContain(`href="${pagePath(lang, 'imprint')}"`);
        expect(html).toContain(`href="${pagePath(lang, 'privacy')}"`);
      });
    }
  }

  for (const lang of languages) {
    it(`E04-REQ-35: the area card «3D-Druckteile» on /${lang}/ links to the shop`, () => {
      const html = readFileSync(join(dist, lang, 'index.html'), 'utf8');
      expect(html).toMatch(new RegExp(`<a\\b[^>]*href="${shopPath(lang)}"[^>]*data-area-card="3d-druckteile"|<a\\b[^>]*data-area-card="3d-druckteile"[^>]*href="${shopPath(lang)}"`));
      expect(html).not.toContain(ui[lang].areaSoonShop);
      expect(html).toContain(ui[lang].areaLiveShop);
    });
  }

  it('INV-4: shop pages link the terms of their language in the footer, other pages do not', () => {
    for (const file of files) {
      const path = urlPath(file);
      if (path === '/404.html') continue;
      const footer = blocks(readFileSync(file, 'utf8'), 'footer').join('');
      const lang = path.split('/')[1] as Lang;
      const termsLinks = links(footer).filter((l) => /\/(agb|terms)\/$/.test(l.href));
      if (termsFooterPages.has(path)) {
        expect(termsLinks.map((l) => l.href), path).toEqual([`/${lang}/${termsSlugs[lang]}/`]);
      } else {
        expect(termsLinks, path).toEqual([]);
      }
    }
  });

  describe('admin /admin/ (AD-21, E04-REQ-24)', () => {
    const html = existsSync(join(dist, 'admin', 'index.html')) ? readFileSync(join(dist, 'admin', 'index.html'), 'utf8') : '';

    it('is German, noindex, without language switch and lang cookie, with imprint and privacy in German', () => {
      expect(html).toMatch(/<html lang="de"/);
      expect(html).toMatch(/<meta name="robots" content="noindex[^"]*">/);
      expect(switchLink(blocks(html, 'header').join(''))).toBeUndefined();
      expect(html).not.toContain('document.cookie');
      const footers = blocks(html, 'footer');
      expect(footers).toHaveLength(1);
      expectFooter(footers[0], 'de');
    });

    it('carries the launch date for the metrics and loads its script from /_astro/', () => {
      expect(html).toContain(`data-launch-date="${launchDate}"`);
      expect(html).toMatch(/<script type="module" src="\/_astro\/[^"]+\.js"><\/script>/);
      expect(html).not.toContain('config.json"');
    });

    it('Story 6.3, E06-REQ-44: the world map /admin/windsports-world.svg is built from the border data, no URL but the SVG namespace', () => {
      const file = join(dist, 'admin', 'windsports-world.svg');
      expect(existsSync(file)).toBe(true);
      const svg = readFileSync(file, 'utf8');
      expect(svg.startsWith('<svg')).toBe(true);
      expect(svg).toContain('<path');
      expect(svg.match(/https?:\/\/[^"'\s]*/g)).toEqual(['http://www.w3.org/2000/svg']);
      expect(svg).not.toMatch(/\s(href|src)=/);
    });

    it('Story 6.3, E06-REQ-45: the admin scripts name no host but the SVG namespace and do not bundle the border data', () => {
      const queue = [...html.matchAll(/<script type="module" src="\/_astro\/([^"]+\.js)"/g)].map((m) => m[1]);
      expect(queue.length).toBeGreaterThan(0);
      const seen = new Set<string>();
      let code = '';
      while (queue.length > 0) {
        const file = queue.shift()!;
        if (seen.has(file)) continue;
        seen.add(file);
        const text = readFileSync(join(dist, '_astro', file), 'utf8');
        code += text;
        for (const m of text.matchAll(/(?:from|import)\s*\(?\s*"\.\/([^"]+\.js)"/g)) queue.push(m[1]);
      }
      expect(new Set(code.match(/https?:\/\/[^\s"'`)]*/g) ?? [])).toEqual(new Set(['http://www.w3.org/2000/svg']));
      expect(code).not.toMatch(/["'`]\/\/[a-z0-9-]+\./i);
      expect(code).toContain('/admin/windsports-world.svg');
      expect(code).toContain('/api/admin/windsports');
      // The border data stay in the SVG file (the bundle would grow by hundreds of KB).
      expect(code).not.toContain('MultiPolygon');
    });
  });

  for (const file of files) {
    const path = urlPath(file);
    const html = readFileSync(file, 'utf8');

    if (path === '/404.html') {
      it('404 page holds both languages, German first', () => {
        expect(html).toMatch(/<html lang="de"/);
        const footers = blocks(html, 'footer');
        expect(footers).toHaveLength(2);
        expect(footers[0]).toContain('data-lang-block="de"');
        expectFooter(footers[0], 'de');
        expect(footers[1]).toContain('data-lang-block="en"');
        expectFooter(footers[1], 'en');
        const headers = blocks(html, 'header');
        expect(switchLink(headers[0])?.href).toBe('/en/');
        expect(switchLink(headers[1])?.href).toBe('/de/');
        expect(html).toContain(ui.de.notFoundTitle);
        expect(html).toContain(ui.en.notFoundTitle);
        expect(html.indexOf(ui.de.notFoundTitle)).toBeLessThan(html.indexOf(ui.en.notFoundTitle));
      });
      continue;
    }

    if (path === ADMIN) continue;

    it(`${path} has footer and switch in its language`, () => {
      const lang = path.split('/')[1] as Lang;
      expect(['de', 'en']).toContain(lang);
      expect(html).toMatch(new RegExp(`<html lang="${lang}"`));

      const footers = blocks(html, 'footer');
      expect(footers).toHaveLength(1);
      expectFooter(footers[0], lang);

      const toggle = switchLink(blocks(html, 'header').join(''));
      expect(toggle).toBeDefined();
      expect(toggle!.href).toBe(alternatePath(path));
      expect(toggle!.attrs).toContain(`data-lang-switch="${lang === 'de' ? 'en' : 'de'}"`);
      expect(html).toContain("'lang=' + target.getAttribute('data-lang-switch') + '; Path=/; Max-Age=31536000; SameSite=Lax; Secure'");
    });
  }

  it('every switch target exists', () => {
    const paths = new Set(files.map(urlPath));
    for (const path of paths) {
      if (path === '/404.html' || path === ADMIN) continue;
      expect(paths).toContain(alternatePath(path));
    }
  });

  it('sets no cookie other than lang and loads no tracking script', () => {
    for (const file of files) {
      const html = readFileSync(file, 'utf8');
      for (const m of html.matchAll(/document\.cookie\s*=\s*\n?\s*'([^=]+)=/g)) expect(m[1]).toBe('lang');
      // Story 2.2: scripts only as own bundles from /_astro/ (cart, checkout), never from elsewhere.
      for (const m of html.matchAll(/<script\b[^>]*\ssrc="([^"]*)"/g)) expect(m[1], urlPath(file)).toMatch(/^\/_astro\/[^/]+\.js$/);
    }
    const astroDir = join(dist, '_astro');
    for (const js of readdirSync(astroDir).filter((f) => f.endsWith('.js'))) {
      expect(readFileSync(join(astroDir, js), 'utf8'), js).not.toContain('document.cookie');
    }
  });

  it('E01-REQ-11: no empty or "#" href anywhere in the build', () => {
    for (const file of files) {
      const html = readFileSync(file, 'utf8');
      expect(html, urlPath(file)).not.toMatch(/\shref=(""|''|"#"|'#'|\s|>)/);
      expect(html, urlPath(file)).not.toMatch(/\shref="#/);
    }
  });

  it('Story 2.4, E04-REQ-66: every page with a catalogue, product page or teaser loads the live catalogue overlay', () => {
    const shopPagesBuilt = files.filter((file) => /data-product-(list|page|teaser)=?/.test(readFileSync(file, 'utf8')));
    expect(shopPagesBuilt.length).toBeGreaterThan(0);
    for (const file of shopPagesBuilt) expect(loadsLiveCatalog(readFileSync(file, 'utf8')), urlPath(file)).toBe(true);
  });

  it('Story 2.4, AD-38: no script bundle contains the release marker (the gate would block www for good)', () => {
    const bundles = readdirSync(join(dist, '_astro')).filter((name) => /\.m?js$/.test(name));
    expect(bundles.length).toBeGreaterThan(0);
    const marker = Array.from('RETLAHZTALP').reverse().join('');
    for (const name of bundles) expect(readFileSync(join(dist, '_astro', name), 'utf8'), name).not.toContain(marker);
  });

  it('every internal link and resource exists in the build', () => {
    for (const file of files) {
      const html = readFileSync(file, 'utf8');
      for (const m of html.matchAll(/\s(?:href|src)="(\/[^"]*)"/g)) {
        const target = m[1].split(/[?#]/)[0];
        // Story 2.4: product photos live in the shop bucket (CloudFront /data/shop/*), not in the build.
        if (target.startsWith('/data/shop/')) continue;
        const onDisk = join(dist, ...target.split('/').filter(Boolean), target.endsWith('/') ? 'index.html' : '');
        expect(existsSync(onDisk), `${urlPath(file)} -> ${m[1]}`).toBe(true);
      }
    }
  });

  it('loads stylesheets, scripts, images, fonts, logo and favicon only from the own domain', () => {
    for (const file of files) {
      const html = readFileSync(file, 'utf8');
      for (const m of html.matchAll(/<(link|script|img|source|iframe)\b[^>]*>/g)) {
        // The canonical of a product page (E02-REQ-33) names the public address; it loads nothing.
        if (/^<link\b[^>]*\srel="canonical"/.test(m[0])) {
          expect(m[0], urlPath(file)).toMatch(/\shref="https:\/\/www\.digitaluniverse\.ch\/(de|en)\/shop\/[^"?#]+\/"/);
          continue;
        }
        expect(m[0], urlPath(file)).not.toMatch(/\s(href|src|srcset)="(https?:)?\/\//);
      }
      expect(html).toContain('<link rel="icon" type="image/svg+xml" href="/favicon.svg">');
    }
    const assets = readdirSync(join(dist, '_astro'));
    for (const css of assets.filter((f) => f.endsWith('.css'))) {
      const text = readFileSync(join(dist, '_astro', css), 'utf8');
      expect(text).not.toMatch(/@import|url\(\s*['"]?(https?:)?\/\//);
    }
    for (const family of ['poppins', 'inter', 'jetbrains-mono']) {
      expect(assets.some((f) => f.startsWith(`${family}-latin-`) && f.endsWith('.woff2'))).toBe(true);
    }
    expect(assets.some((f) => /^du-mark\..*\.svg$/.test(f))).toBe(true);
  });

  for (const lang of ['de', 'en'] as const) {
    it(`E01-REQ-09/11, E02-REQ-05, E03-REQ-15, E04-REQ-35: /${lang}/ shows the ${ea ? 'three' : 'two'} areas in its language, all linked`, () => {
      const html = readFileSync(join(dist, lang, 'index.html'), 'utf8');
      const shown = visibleAreas();
      expect(shown).toHaveLength(ea ? 3 : 2);
      const cards = [...html.matchAll(/<(a|div)\b[^>]*data-area-card="([^"]+)"[^>]*>([\s\S]*?)<\/\1>(?=<(?:a|div)\b[^>]*data-area-card|<\/section>)/g)];
      expect(cards.map((c) => c[2])).toEqual(shown.map((a) => a.id));
      cards.forEach((card, i) => {
        const area = shown[i];
        expect(card[3]).toContain(area.title[lang]);
        expect(card[3]).toContain(area.text[lang]);
        expect(card[3]).toContain(areaStatus(area, lang).label);
        expect(card[1]).toBe(areaStatus(area, lang).href ? 'a' : 'div');
      });
      expect(cards.map((c) => c[1])).toEqual(shown.map(() => 'a'));
      expect(cards[1][0]).toMatch(new RegExp(`^<a\\b[^>]*href="${shopPath(lang)}"`));
      expect(cards[1][3]).toContain(ui[lang].areaLiveShop);
      expect(cards[0][0]).toMatch(new RegExp(`^<a\\b[^>]*href="/${lang}/windsports/"`));
      expect(cards[0][3]).toContain(ui[lang].areaLivePage);
      if (ea) {
        expect(cards[2][0]).toMatch(new RegExp(`^<a\\b[^>]*href="${consultingPath(lang)}"`));
        expect(cards[2][3]).toContain(ui[lang].areaLivePage);
        expect(html).toContain(`>${ui[lang].homeIntro}</p>`);
        expect(html).toContain(`<meta name="description" content="${ui[lang].homeDescription}">`);
        // Three cards: the grid keeps its default of three columns.
        expect(html).not.toContain('--cards:');
      } else {
        expect(html).not.toContain(`data-area-card="${EA_AREA_ID}"`);
        expect(html).toContain(`>${ui[lang].homeIntroNoEa}</p>`);
        expect(html).toContain(`<meta name="description" content="${ui[lang].homeDescriptionNoEa}">`);
        // Two cards fill a grid of two columns, not two of three.
        expect(html).toMatch(/<section class="areas wrap"[^>]*\sstyle="--cards: 2"/);
      }
      expect(html).toContain(ui[lang].homeHeadingHighlight);
      expect(html.match(/class="grad"/g)).toHaveLength(1);
    });
  }

  const required: Record<string, string[]> = {
    '/de/impressum/': ['Verantwortlich', 'Kontakt', operator.name, operator.street, operator.postalCodeAndTown, operator.email],
    '/en/imprint/': ['Responsible', 'Contact', operator.name, operator.street, operator.postalCodeAndTown, operator.email],
    '/de/datenschutz/': [
      'Verantwortlicher', operator.name, 'AWS', 'Frankfurt', 'CloudFront', 'Zugriffsprotokoll', '13 Monaten',
      '<code>lang</code>', 'Kein Tracking', 'selbst gehostet', 'revDSG', 'EDÖB', operator.email,
      // E03-REQ-13: contact by e-mail, mailbox at Hoststar, retention.
      '<h2>Kontakt per E-Mail</h2>', 'Hoststar', 'Hoststar als Auftragsbearbeiter', '2 Jahren',
    ],
    '/en/privacy/': [
      'Controller', operator.name, 'AWS', 'Frankfurt', 'CloudFront', 'Access logs', '13 months',
      '<code>lang</code>', 'No tracking', 'self-hosted', 'FADP', 'revDSG', 'EDÖB', operator.email,
      '<h2>Contact by e-mail</h2>', 'Hoststar', 'Hoststar as processor', '2 years',
    ],
  };
  // E02-REQ-30 (D-2): section on the usage statistics of the Windsports app, after the access logs.
  const usageStatistics = {
    '/de/datenschutz/': {
      heading: '<h2 id="nutzungsstatistik-windsports">Nutzungsstatistik der App Windsports</h2>',
      after: '<h2>Zugriffsprotokolle</h2>',
      terms: ['Session-ID', 'Uhrenmodell', 'Name und Version der App', 'Aktivität', 'Geräte-ID der Uhr', 'Startzeit', 'Standort', 'Zweck', 'Arbeitsspeicher', 'nur Summen', 'mindestens 10 Uhren', 'Frankfurt', 'Rechte nach revDSG'],
    },
    '/en/privacy/': {
      heading: '<h2 id="windsports-usage-statistics">Usage statistics of the Windsports app</h2>',
      after: '<h2>Access logs</h2>',
      terms: ['session ID', 'watch model', 'name and version of the app', 'activity', 'device ID of the watch', 'start time', 'location', 'purpose', 'working memory', 'Only totals', 'at least 10 watches', 'Frankfurt', 'Your rights under the FADP'],
    },
  } as const;
  for (const [path, { heading, after, terms }] of Object.entries(usageStatistics)) {
    it(`E02-REQ-30: ${path} has the section on the usage statistics of the Windsports app after the access logs`, () => {
      const html = readFileSync(join(dist, ...path.split('/').filter(Boolean), 'index.html'), 'utf8');
      const start = html.indexOf(heading);
      expect(start).toBeGreaterThan(html.indexOf(after));
      expect(html.indexOf(after)).toBeGreaterThan(-1);
      const section = html.slice(start, html.indexOf('<h2', start + heading.length)).replace(/\s+/g, ' ');
      for (const term of terms) expect(section, term).toContain(term);
      expect(section.match(/<li\b/g)).toHaveLength(7);
      expect(section).toContain(`href="mailto:${operator.email}"`);
    });
  }

  // E04-REQ-36: section on orders (purpose, AWS Frankfurt, SES, recipients, 10 years) with at most one release mark.
  const ordersSection = {
    '/de/datenschutz/': {
      heading: '<h2 id="bestellungen">Bestellungen im Shop</h2>',
      terms: ['Zweck', 'AWS in Frankfurt', 'Amazon Simple Email Service (SES)', 'Empfänger', 'Schweizerische Post', '10 Jahre', 'kein Kundenkonto'],
    },
    '/en/privacy/': {
      heading: '<h2 id="orders">Orders in the shop</h2>',
      terms: ['purpose', 'AWS in Frankfurt', 'Amazon Simple Email Service (SES)', 'Recipients', 'Swiss Post', '10 years', 'no customer account'],
    },
  } as const;
  for (const [path, { heading, terms }] of Object.entries(ordersSection)) {
    it(`E04-REQ-36: ${path} has the section on orders, at most one release mark`, () => {
      const html = readFileSync(join(dist, ...path.split('/').filter(Boolean), 'index.html'), 'utf8');
      const start = html.indexOf(heading);
      expect(start).toBeGreaterThan(-1);
      const section = html.slice(start, html.indexOf('<h2', start + heading.length)).replace(/\s+/g, ' ');
      for (const term of terms) expect(section, term).toContain(term);
      // At most the release mark of the operator; none after approval.
      expect(section.match(/PLATZHALTER/g)?.length ?? 0).toBe(section.includes('PLATZHALTER: Entwurf, vom Betreiber zu prüfen und freizugeben') ? 1 : 0);
      expect(html).not.toContain('etwa ein Shop');
      expect(html).not.toContain('such as a shop');
    });
  }

  for (const [path, terms] of Object.entries(required)) {
    it(`E01-REQ-08: ${path} has its required content`, () => {
      const html = readFileSync(join(dist, ...path.split('/').filter(Boolean), 'index.html'), 'utf8');
      const main = /<main\b[^>]*>([\s\S]*)<\/main>/.exec(html)?.[1] ?? '';
      for (const term of terms) expect(main, term).toContain(term);
      // The release mark of the operator (Story 2.3) is the only «PLATZHALTER:» allowed.
      expect(main.replaceAll('PLATZHALTER: Entwurf, vom Betreiber zu prüfen und freizugeben', '')).not.toMatch(/lorem|ipsum|Platzhalter:|Placeholder:/i);
    });
  }

  describe.runIf(!ea)('E03, DU_EA=off: no consulting microsite and no reference to it', () => {
    it('E03-REQ-01: no page of the microsite is built', () => {
      for (const lang of languages) {
        expect(existsSync(join(dist, ...consultingPath(lang).split('/').filter(Boolean)))).toBe(false);
      }
      expect(files.map(urlPath).filter((p) => /enterprise-archite/i.test(p))).toEqual([]);
    });

    it('E03-REQ-14: no asset of the microsite (stylesheet, portrait stand-in) is delivered', () => {
      const assets = readdirSync(join(dist, '_astro'));
      expect(assets.filter((f) => EA_ASSET_PREFIXES.some((prefix) => f.startsWith(prefix)))).toEqual([]);
    });

    it('E01-REQ-10: no HTML file links the microsite or names Enterprise Architektur', () => {
      for (const file of files) {
        const html = readFileSync(file, 'utf8');
        for (const l of links(html)) expect(l.href, urlPath(file)).not.toMatch(/enterprise-archite/i);
        expect(html, urlPath(file)).not.toMatch(/enterprise[\s-]+archite/i);
        expect(html, urlPath(file)).not.toContain(`data-area-card="${EA_AREA_ID}"`);
      }
    });

    it('E01-REQ-10: every /_astro/ file an HTML page refers to is built (no asset removed that another page uses)', () => {
      for (const file of files) {
        const html = readFileSync(file, 'utf8');
        for (const m of html.matchAll(/(?:href|src)="(\/_astro\/[^"?#]+)"/g)) {
          expect(existsSync(join(dist, ...m[1].split('/').filter(Boolean))), `${urlPath(file)} -> ${m[1]}`).toBe(true);
        }
      }
    });

    it('E01-REQ-10: the imprint offers no consulting while the microsite is off', () => {
      expect(readFileSync(join(dist, 'de', 'impressum', 'index.html'), 'utf8')).toContain('Fragen zur Website oder zu Produkten gehen');
      expect(readFileSync(join(dist, 'en', 'imprint', 'index.html'), 'utf8')).toContain('For questions about the website or the products, write to');
    });

    it('E03-REQ-13: the privacy pages keep the section on contact by e-mail without the hint to the microsite', () => {
      const de = readFileSync(join(dist, 'de', 'datenschutz', 'index.html'), 'utf8');
      const en = readFileSync(join(dist, 'en', 'privacy', 'index.html'), 'utf8');
      expect(de).toContain('<h2>Kontakt per E-Mail</h2>');
      expect(de).toMatch(/<\/a> schreibt, übermittelt die eigene E-Mail-Adresse/);
      expect(en).toContain('<h2>Contact by e-mail</h2>');
      expect(en).toMatch(/<\/a>, transmits their own e-mail address/);
    });
  });

  describe.runIf(ea)('E03: consulting microsite', () => {
    function page(path: string) {
      const html = readFileSync(join(dist, ...path.split('/').filter(Boolean), 'index.html'), 'utf8');
      const main = /<main\b[^>]*>([\s\S]*)<\/main>/.exec(html)?.[1] ?? '';
      return { html, main };
    }
    /** Visible and assistive text of a fragment: text nodes plus alt and aria-label values. */
    function words(fragment: string): string {
      const attrs = [...fragment.matchAll(/\s(?:alt|aria-label)="([^"]*)"/g)].map((m) => m[1]);
      return [fragment.replace(/<[^>]+>/g, ' '), ...attrs].join(' ');
    }

    for (const lang of languages) {
      const path = consultingPath(lang);
      const t = consulting[lang];

      it(`E03-REQ-01: ${path} is built`, () => {
        expect(existsSync(join(dist, ...path.split('/').filter(Boolean), 'index.html'))).toBe(true);
      });

      it(`E03-REQ-03/16/17: ${path} shows person, experience and references with a portrait`, () => {
        const { main } = page(path);
        for (const section of ['person', 'experience', 'references']) expect(main).toContain(`data-section="${section}"`);
        for (const heading of [t.personHeading, t.experienceHeading, t.referencesHeading]) expect(main).toContain(heading);
        expect(main).toContain(operator.name);
        for (const fact of t.experience) expect(main).toContain(fact.value);
        const images = [...main.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]);
        expect(images).toHaveLength(1);
        expect(images[0]).toContain('data-portrait');
        const alt = /\salt="([^"]*)"/.exec(images[0])?.[1] ?? '';
        expect(alt.trim()).not.toBe('');
        expect(alt).toBe(t.portraitAlt);
        if (portraitPending) expect(alt).toContain('PLATZHALTER');
      });

      it(`E03-REQ-18: ${path} lists the references as «industry · task» unless approved`, () => {
        const { main } = page(path);
        const items = [...main.matchAll(/<li\b[^>]*data-reference[^>]*>([\s\S]*?)<\/li>/g)].map((m) => m[1].trim());
        expect(items).toEqual(references.map((r) => referenceLine(r, lang)));
      });

      it(`E03-REQ-04/06: ${path} has the mailto button and the address as plain text`, () => {
        const { main } = page(path);
        expect(operator.email).toBe('info@digitaluniverse.ch');
        const mail = links(main).filter((l) => l.href === consultingMailto(lang));
        expect(consultingMailto(lang)).toMatch(/^mailto:info@digitaluniverse\.ch\?subject=/);
        expect(mail.some((l) => /class="[^"]*\bbutton-primary\b/.test(l.attrs))).toBe(true);
        const outsideLinks = main.replace(/<a\b[^>]*>[\s\S]*?<\/a>/g, '');
        expect(outsideLinks).toContain('>info@digitaluniverse.ch<');
      });

      it(`E03-REQ-07, INV-7: ${path} has no shop, cart, price or teaser`, () => {
        const { html } = page(path);
        for (const l of links(html)) expect(l.href, l.href).not.toMatch(/shop/i);
        expect(html).not.toContain('CHF');
        expect(html).not.toContain('data-area-card');
        expect(html).not.toMatch(/Warenkorb|\bcart\b/i);
      });

      it(`E03-REQ-09/19: ${path} has the calm background and no gradient highlight`, () => {
        const { html } = page(path);
        expect(html).toMatch(/<body\b[^>]*\sclass="calm"/);
        expect(html).not.toMatch(/class="[^"]*\bgrad\b/);
      });

      it(`E03-REQ-10: ${path} illustrates with an inline diagram, no image but the portrait`, () => {
        const { main } = page(path);
        const figure = /<figure\b[^>]*>([\s\S]*?)<\/figure>/.exec(main)?.[1] ?? '';
        const svgs = [...figure.matchAll(/<svg\b[^>]*>/g)].map((m) => m[0]);
        expect(svgs.length).toBeGreaterThanOrEqual(1);
        for (const svg of svgs) {
          expect(svg).toContain('role="img"');
          expect(svg).toContain(`aria-label="${t.diagramLabel}"`);
        }
        expect(figure).toContain('<figcaption');
        for (const step of t.steps) expect(figure).toContain(step.label);
        expect(main.match(/<img\b/g)).toHaveLength(1);
      });

      it(`E03-REQ-11: ${path} has its own title and meta description`, () => {
        const { html } = page(path);
        expect(html).toContain(`<title>${t.title} – ${ui[lang].siteName}</title>`);
        expect(html).toContain(`<meta name="description" content="${t.description}">`);
      });

      it(`E03-REQ-20: ${path} links into the lab with a text link`, () => {
        const { main } = page(path);
        const lab = links(main).filter((l) => l.href === pagePath(lang, 'home'));
        expect(lab.length).toBeGreaterThanOrEqual(1);
        for (const l of lab) expect(l.attrs).not.toMatch(/button/);
      });
    }

    it('DU_EA: every name in EA_ASSET_PREFIXES matches one asset of the microsite, so DU_EA=off removes them', () => {
      const assets = readdirSync(join(dist, '_astro'));
      for (const prefix of EA_ASSET_PREFIXES) expect(assets.filter((f) => f.startsWith(prefix)), prefix).toHaveLength(1);
      const html = languages.map((lang) => page(consultingPath(lang)).html).join('\n');
      for (const asset of assets.filter((f) => EA_ASSET_PREFIXES.some((prefix) => f.startsWith(prefix)))) {
        expect(html, asset).toContain(`/_astro/${asset}`);
      }
    });

    it('E03-REQ-13: the privacy pages name the microsite in the section on contact by e-mail', () => {
      expect(page('/de/datenschutz/').main).toMatch(/<\/a> schreibt, zum Beispiel über die Seite Enterprise Architektur, übermittelt/);
      expect(page('/en/privacy/').main).toMatch(/<\/a>, for example from the enterprise architecture page, transmits/);
    });

    it('E03-REQ-11: title and description differ between DE and EN', () => {
      expect(consulting.de.title).not.toBe(consulting.en.title);
      expect(consulting.de.description).not.toBe(consulting.en.description);
    });

    it('E03-REQ-08: the German page addresses the reader with «Sie», never «du»', () => {
      const text = words(page(consultingPath('de')).main);
      expect(text).not.toMatch(/(?<![\p{L}\p{N}])(du|dich|dir|dein\p{L}*)(?![\p{L}\p{N}])/iu);
      expect(text).toMatch(/(?<![\p{L}\p{N}])Sie(?![\p{L}\p{N}])/u);
    });

    it('E03-REQ-09/19: the light spots and the gradient stay on the home pages only', () => {
      for (const lang of languages) {
        const { html } = page(pagePath(lang, 'home'));
        const body = /<body\b[^>]*>/.exec(html)?.[0] ?? '';
        expect(body).not.toBe('');
        expect(body).not.toMatch(/\bcalm\b/);
        expect(html.match(/class="grad"/g)).toHaveLength(1);
      }
      const css = readdirSync(join(dist, '_astro'))
        .filter((f) => f.endsWith('.css'))
        .map((f) => readFileSync(join(dist, '_astro', f), 'utf8').replace(/\s+/g, ''))
        .join('\n');
      expect(css).toMatch(/body\{[^}]*radial-gradient/);
      const calm = /body\.calm\{([^}]*)\}/.exec(css)?.[1];
      expect(calm).toBeDefined();
      expect(calm).toMatch(/background:var\(--surface\)/);
      expect(calm).not.toContain('gradient');
    });
  });
});

describe('referenceLine (E03-REQ-18)', () => {
  const reference: Reference = {
    industry: { de: 'Versicherung', en: 'Insurance' },
    task: { de: 'Zielbild Integration', en: 'Integration target state' },
  };

  it('without approval: industry and task only, no client name', () => {
    expect(referenceLine(reference, 'de')).toBe('Versicherung · Zielbild Integration');
    expect(referenceLine({ ...reference, client: '  ' }, 'en')).toBe('Insurance · Integration target state');
  });

  it('with written approval: the client name comes first', () => {
    expect(referenceLine({ ...reference, client: 'Muster AG' }, 'en')).toBe('Muster AG · Insurance · Integration target state');
  });
});

describe('alternatePath', () => {
  it.each([
    ['/de/', '/en/'],
    ['/en/', '/de/'],
    ['/de/impressum/', '/en/imprint/'],
    ['/en/imprint/', '/de/impressum/'],
    ['/de/datenschutz/', '/en/privacy/'],
    ['/en/privacy/', '/de/datenschutz/'],
    ['/de/other/page/', '/en/other/page/'],
    ['/de', '/en/'],
    ['/de/enterprise-architektur/', '/en/enterprise-architecture/'],
    ['/en/enterprise-architecture/', '/de/enterprise-architektur/'],
    ['/de/shop/kasse/', '/en/shop/checkout/'],
    ['/en/shop/checkout/', '/de/shop/kasse/'],
    ['/de/shop/bestaetigung/', '/en/shop/confirmation/'],
    ['/en/shop/confirmation/', '/de/shop/bestaetigung/'],
    ['/de/agb/', '/en/terms/'],
    ['/en/terms/', '/de/agb/'],
    ['/de/shop/sup-board-lock/', '/en/shop/sup-board-lock/'],
  ])('%s -> %s', (from, to) => {
    expect(alternatePath(from)).toBe(to);
  });
});
