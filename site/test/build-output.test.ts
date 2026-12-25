// E01-REQ-07, INV-4, INV-8: every built page has the footer with imprint and privacy
// links in the page language, and a language switch.
// E01-REQ-08/09/10/11: home page with three area cards, legal pages with their required content,
// no dead links and nothing loaded from other domains.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { areaStatus, areas } from '../src/areas';
import { alternatePath, pagePath, ui, type Lang } from '../src/i18n';
import { operator } from '../src/imprint';
import { formatPrice, listedProducts, productImages, shopEnabled, shopPath, shopSettings, shopUi } from '../src/shop';

const dist = fileURLToPath(new URL('../dist', import.meta.url));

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

  // E04: the shop pages exist on test only; DU_STAGE=prod (deploy-prod.yml) builds none (Decision prod).
  const shopPages = shopEnabled()
    ? (['de', 'en'] as const).flatMap((lang) => [shopPath(lang), ...listedProducts().map((p) => shopPath(lang, p.slug))])
    : [];

  it('contains the expected pages', () => {
    expect(files.map(urlPath).sort()).toEqual(
      [
        '/404.html', '/de/', '/de/datenschutz/', '/de/impressum/', '/en/', '/en/imprint/', '/en/privacy/',
        ...shopPages,
      ].sort(),
    );
  });

  if (shopEnabled()) {
    it('E04: builds the catalogue and one page per listed product and language', () => {
      expect(shopPages).toHaveLength(2 * (1 + listedProducts().length));
    });

    for (const lang of ['de', 'en'] as const) {
      const t = shopUi[lang];
      const read = (path: string) => readFileSync(join(dist, ...path.split('/').filter(Boolean), 'index.html'), 'utf8');
      const main = (html: string) => /<main\b[^>]*>([\s\S]*)<\/main>/.exec(html)?.[1] ?? '';
      const expectPrice = (fragment: string, price: number | null, where: string) => {
        const prices = [...fragment.matchAll(/<span\b[^>]*data-price[^>]*>([\s\S]*?)<\/span><\/span><\/span>/g)];
        expect(prices.length, where).toBeGreaterThan(0);
        for (const p of prices) {
          expect(p[1], where).toContain(formatPrice(price));
          expect(p[1], where).toContain(t.shipping);
          expect(p[1], where).toContain(shopSettings.vatNote[lang]);
        }
      };

      it(`E04-REQ-01/39/43/46: ${shopPath(lang)} lists the 4 products in its language`, () => {
        const html = main(read(shopPath(lang)));
        const cards = [...html.matchAll(/<a\b([^>]*data-product-card="([^"]+)"[^>]*)>([\s\S]*?)<\/a>/g)];
        expect(cards.map((c) => c[2])).toEqual(listedProducts().map((p) => p.slug));
        cards.forEach((card, i) => {
          const product = listedProducts()[i];
          expect(card[1]).toContain(`href="${shopPath(lang, product.slug)}"`);
          expect(card[3]).toContain(product.name[lang]);
          expect(card[3]).toContain(product.short[lang]);
          expect(card[3]).toMatch(/<img\b[^>]*src="\/_astro\/[^"]+"[^>]*alt="[^"]+"/);
          expectPrice(card[3], product.price, product.slug);
          expect(card[3].includes(t.soldOut)).toBe(product.status === 'sold-out');
        });
        expect(html.match(/class="grad"/g)).toHaveLength(1);
        expect(html.includes('data-shop-absence')).toBe(shopSettings.absence[lang].trim() !== '');
      });

      for (const product of listedProducts()) {
        it(`E04-REQ-02/03/04/39/43/46, INV-2: ${shopPath(lang, product.slug)} has its content and required notes`, () => {
          const html = main(read(shopPath(lang, product.slug)));
          expect(html).toContain(`<h1`);
          expect(html).toContain(product.name[lang]);
          for (const paragraph of product.description[lang]) expect(html).toContain(paragraph);
          expect(html.match(/<img\b[^>]*src="\/_astro\/[^"]+"/g)).toHaveLength(product.images.length);
          // Photos are delivered optimised (webp), never as the PNG/JPEG original.
          for (const m of html.matchAll(/<img\b[^>]*src="(\/_astro\/[^"]+)"/g)) expect(m[1]).toMatch(/\.(webp|avif|svg)$/);
          expectPrice(html, product.price, product.slug);
          expect(html).toContain(t.delivery);
          expect(html).toMatch(new RegExp(`data-swiss-only[\\s\\S]*fill="#DA291C"[\\s\\S]*${t.swissOnly}`));
          expect(html).toContain(`href="${shopPath(lang)}"`);
          expect(html.includes(t.soldOut)).toBe(product.status === 'sold-out');
          expect(html.includes('data-shop-absence')).toBe(shopSettings.absence[lang].trim() !== '');
        });
      }
    }
  } else {
    it('Decision prod: no shop directory with DU_STAGE=prod', () => {
      expect(existsSync(join(dist, 'de', 'shop'))).toBe(false);
      expect(existsSync(join(dist, 'en', 'shop'))).toBe(false);
      for (const file of files) expect(readFileSync(file, 'utf8')).not.toContain('/shop/');
    });

    it('Decision prod: no shop image and no PLATZHALTER asset in /_astro/ with DU_STAGE=prod', () => {
      const images = Object.keys(productImages).map((name) => name.replace(/\.[^.]+$/, ''));
      for (const asset of readdirSync(join(dist, '_astro'))) {
        expect(images.some((name) => asset.startsWith(`${name}.`)), asset).toBe(false);
        if (/\.(svg|css|js)$/.test(asset)) expect(readFileSync(join(dist, '_astro', asset), 'utf8'), asset).not.toContain('PLATZHALTER');
      }
    });
  }

  it('E01-REQ-11: the area card «3D-Druckteile» still says «Shop folgt» without a link', () => {
    const html = readFileSync(join(dist, 'de', 'index.html'), 'utf8');
    expect(html).toMatch(/<div\b[^>]*data-area-card="3d-druckteile"[^>]*>[\s\S]*?Shop folgt/);
    expect(html).not.toContain('href="/de/shop/');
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
      if (path === '/404.html') continue;
      expect(paths).toContain(alternatePath(path));
    }
  });

  it('sets no cookie other than lang and loads no tracking script', () => {
    for (const file of files) {
      const html = readFileSync(file, 'utf8');
      for (const m of html.matchAll(/document\.cookie\s*=\s*\n?\s*'([^=]+)=/g)) expect(m[1]).toBe('lang');
      expect(html).not.toMatch(/<script[^>]+src=/);
    }
  });

  it('E01-REQ-11: no empty or "#" href anywhere in the build', () => {
    for (const file of files) {
      const html = readFileSync(file, 'utf8');
      expect(html, urlPath(file)).not.toMatch(/\shref=(""|''|"#"|'#'|\s|>)/);
      expect(html, urlPath(file)).not.toMatch(/\shref="#/);
    }
  });

  it('every internal link and resource exists in the build', () => {
    for (const file of files) {
      const html = readFileSync(file, 'utf8');
      for (const m of html.matchAll(/\s(?:href|src)="(\/[^"]*)"/g)) {
        const target = m[1].split(/[?#]/)[0];
        const onDisk = join(dist, ...target.split('/').filter(Boolean), target.endsWith('/') ? 'index.html' : '');
        expect(existsSync(onDisk), `${urlPath(file)} -> ${m[1]}`).toBe(true);
      }
    }
  });

  it('loads stylesheets, scripts, images, fonts, logo and favicon only from the own domain', () => {
    for (const file of files) {
      const html = readFileSync(file, 'utf8');
      for (const m of html.matchAll(/<(link|script|img|source|iframe)\b[^>]*>/g)) {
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
    it(`E01-REQ-09/11: /${lang}/ shows the three areas in its language, none linked yet`, () => {
      const html = readFileSync(join(dist, lang, 'index.html'), 'utf8');
      const cards = [...html.matchAll(/<(a|div)\b[^>]*data-area-card="([^"]+)"[^>]*>([\s\S]*?)<\/\1>(?=<(?:a|div)\b[^>]*data-area-card|<\/section>)/g)];
      expect(cards.map((c) => c[2])).toEqual(areas.map((a) => a.id));
      cards.forEach((card, i) => {
        const area = areas[i];
        expect(card[3]).toContain(area.title[lang]);
        expect(card[3]).toContain(area.text[lang]);
        expect(card[3]).toContain(areaStatus(area, lang).label);
        expect(card[1]).toBe(areaStatus(area, lang).href ? 'a' : 'div');
      });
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
    ],
    '/en/privacy/': [
      'Controller', operator.name, 'AWS', 'Frankfurt', 'CloudFront', 'Access logs', '13 months',
      '<code>lang</code>', 'No tracking', 'self-hosted', 'FADP', 'revDSG', 'EDÖB', operator.email,
    ],
  };
  for (const [path, terms] of Object.entries(required)) {
    it(`E01-REQ-08: ${path} has its required content`, () => {
      const html = readFileSync(join(dist, ...path.split('/').filter(Boolean), 'index.html'), 'utf8');
      const main = /<main\b[^>]*>([\s\S]*)<\/main>/.exec(html)?.[1] ?? '';
      for (const term of terms) expect(main, term).toContain(term);
      expect(main).not.toMatch(/lorem|ipsum|Platzhalter:|Placeholder:/i);
    });
  }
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
  ])('%s -> %s', (from, to) => {
    expect(alternatePath(from)).toBe(to);
  });
});
