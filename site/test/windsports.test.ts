// E02-REQ-01/03/04/06/21/22/23/24, INV-1/4/8: microsite Windsports. Feature data and their split
// into views and rows, the feature card with and without screenshot, the feature section with
// test data, and the built pages /de/windsports/ and /en/windsports/.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { describe, expect, it } from 'vitest';
import FeatureCard from '../src/components/FeatureCard.astro';
import WindsportsFeatures from '../src/components/WindsportsFeatures.astro';
import { pagePath, type Lang } from '../src/i18n';
import { features, splitFeatures, storeUrl, TEASER_SLUGS, windsportsPath, windsportsText, type Feature } from '../src/windsports';
import { shopEnabled, teaserProduct } from '../src/shop';

const langs = ['de', 'en'] as const;
const dist = fileURLToPath(new URL('../dist', import.meta.url));
/** Formal German address («Sie», «Ihr» …); the page talks to sportspeople per Du (BRAND.md). */
const FORMAL = /\b(Sie|Ihr|Ihre|Ihrem|Ihren|Ihrer|Ihres|Ihnen)\b/;

const visible = (html: string) =>
  html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ');

describe('windsports data', () => {
  it('E02-REQ-01: same slug in both languages', () => {
    expect(windsportsPath('de')).toBe('/de/windsports/');
    expect(windsportsPath('en')).toBe('/en/windsports/');
  });

  it('E02-REQ-21: the store link points to the Connect IQ Store', () => {
    expect(storeUrl).toMatch(/^https:\/\/apps\.garmin\.com\/apps\/[0-9a-f-]{36}$/);
  });

  it('E02-REQ-03: every feature has title and text in both languages, ids unique', () => {
    expect(features.length).toBeGreaterThanOrEqual(6);
    expect(new Set(features.map((f) => f.id)).size).toBe(features.length);
    for (const feature of features) {
      for (const lang of langs) {
        expect(feature.title[lang].trim(), feature.id).not.toBe('');
        expect(feature.text[lang].trim(), feature.id).not.toBe('');
      }
      if (feature.screenshot) for (const lang of langs) expect(feature.screenshot.alt[lang].trim()).not.toBe('');
    }
  });

  it('E02-REQ-03: German texts use «du», no formal address, Swiss spelling without ß', () => {
    const german = [...Object.values(windsportsText.de), ...features.flatMap((f) => [f.title.de, f.text.de, f.screenshot?.alt.de ?? ''])].join('\n');
    expect(german).not.toMatch(FORMAL);
    expect(german).not.toContain('ß');
    expect(german).toMatch(/\b(du|dein|deine|deinen|deiner|dir|dich)\b/);
  });

  // Shop links come only from the teasers, stage-dependent (WindsportsShop; windsports-shop.test.ts).
  it('E02-REQ-06: page texts carry no shop link and no PLATZHALTER', () => {
    for (const lang of langs) {
      const texts = [...Object.values(windsportsText[lang]), ...features.flatMap((f) => [f.title[lang], f.text[lang]])];
      for (const text of texts) {
        expect(text).not.toContain('PLATZHALTER');
        expect(text).not.toMatch(/\/shop/);
      }
    }
  });
});

describe('splitFeatures', () => {
  it('E02-REQ-22/23: views with screenshot, the rest as rows, both in data order, each feature once', () => {
    const { views, more } = splitFeatures(features);
    expect(views.map((f) => f.id)).toEqual(features.filter((f) => f.screenshot).map((f) => f.id));
    expect(more.map((f) => f.id)).toEqual(features.filter((f) => !f.screenshot).map((f) => f.id));
    expect(views.length).toBeGreaterThan(0);
    expect(more.length).toBeGreaterThan(0);
    expect([...views, ...more].map((f) => f.id).sort()).toEqual(features.map((f) => f.id).sort());
  });

  it('E02-REQ-23: a feature that gets a screenshot moves from the rows to the views', () => {
    const moved = features.find((f) => !f.screenshot)!;
    const shot = features.find((f) => f.screenshot)!.screenshot;
    const { views, more } = splitFeatures(features.map((f) => (f.id === moved.id ? { ...f, screenshot: shot } : f)));
    expect(views.map((f) => f.id)).toContain(moved.id);
    expect(more.map((f) => f.id)).not.toContain(moved.id);
  });

  it('E02-REQ-23: empty list gives two empty groups', () => {
    expect(splitFeatures([])).toEqual({ views: [], more: [] });
  });
});

describe('WindsportsFeatures', () => {
  const render = async (list: readonly Feature[], lang: Lang) =>
    (await AstroContainer.create()).renderToString(WindsportsFeatures, { props: { features: list, lang } });
  const cardIds = (html: string) => [...html.matchAll(/<article\b[^>]*data-feature="([^"]+)"/g)].map((m) => m[1]);
  const rowIds = (html: string) => [...html.matchAll(/<li\b[^>]*data-feature-row="([^"]+)"/g)].map((m) => m[1]);
  const shot = features.find((f) => f.screenshot)!.screenshot;

  it.each(langs)('E02-REQ-22/23: cards and rows in data order, rows without image and link (%s)', async (lang) => {
    const html = await render(features, lang);
    const { views, more } = splitFeatures(features);
    expect(cardIds(html)).toEqual(views.map((f) => f.id));
    expect(rowIds(html)).toEqual(more.map((f) => f.id));
    expect(html).toMatch(new RegExp(`<h3\\b[^>]*class="[^"]*label[^"]*"[^>]*>\\s*${windsportsText[lang].moreHeading}\\s*</h3>`));
    const rows = [...html.matchAll(/<li\b[^>]*data-feature-row="[^"]+"[^>]*>([\s\S]*?)<\/li>/g)].map((m) => m[1]);
    rows.forEach((row, i) => {
      expect(row).toContain(more[i].title[lang]);
      expect(row).toContain(more[i].text[lang]);
      expect(row).toMatch(/<svg\b/);
      expect(row).not.toMatch(/<img\b|<figure\b|<a\b/);
    });
    expect(html).not.toMatch(/<a\b/);
  });

  it('E02-REQ-23: a feature without screenshot that gets one appears as card, not as row', async () => {
    const moved = features.find((f) => !f.screenshot)!;
    const html = await render(
      features.map((f) => (f.id === moved.id ? { ...f, screenshot: shot } : f)),
      'de',
    );
    expect(cardIds(html)).toContain(moved.id);
    expect(rowIds(html)).not.toContain(moved.id);
  });

  it('E02-REQ-23: all with screenshot: no heading «Ausserdem», no list', async () => {
    const html = await render(
      features.map((f) => ({ ...f, screenshot: f.screenshot ?? shot })),
      'de',
    );
    expect(cardIds(html)).toEqual(features.map((f) => f.id));
    expect(html).not.toContain(windsportsText.de.moreHeading);
    expect(html).not.toMatch(/<ul\b|data-feature-row/);
  });
});

describe('FeatureCard', () => {
  const render = async (feature: Feature, lang: Lang) =>
    (await AstroContainer.create()).renderToString(FeatureCard, { props: { feature, lang } });
  const base = features[0];

  it('E02-REQ-03: without screenshot: title and text, no image, no frame, no link', async () => {
    const html = await render({ ...base, screenshot: undefined }, 'de');
    expect(html).toContain(base.title.de);
    expect(html).toContain(base.text.de);
    expect(html).not.toMatch(/<img\b/);
    expect(html).not.toMatch(/<figure\b/);
    expect(html).not.toMatch(/<a\b/);
    expect(html).not.toContain('PLATZHALTER');
  });

  it.each(langs)('E02-REQ-03: with screenshot: <img> with alt text in the page language (%s)', async (lang) => {
    const feature = features.find((f) => f.screenshot)!;
    const html = await render(feature, lang);
    const img = /<img\b[^>]*>/.exec(html)?.[0] ?? '';
    expect(html).toMatch(/<figure\b/);
    expect(img).toMatch(/\ssrc="[^"]+"/);
    expect(img).toContain(`alt="${feature.screenshot!.alt[lang]}"`);
  });
});

describe('built microsite', () => {
  if (!existsSync(dist)) {
    it('needs a build first', () => {
      throw new Error('site/dist is missing: run "npm run build" before the tests');
    });
    return;
  }

  const read = (path: string) => readFileSync(join(dist, ...path.split('/').filter(Boolean), 'index.html'), 'utf8');
  const main = (html: string) => /<main\b[^>]*>([\s\S]*)<\/main>/.exec(html)?.[1] ?? '';
  /** The page without the shop section (Story 3.3), which only exists when the shop is enabled. */
  const withoutShop = (html: string) => html.replace(/<section\b[^>]*data-shop-band[\s\S]*?<\/section>/, '');
  const cards = (html: string) =>
    [...html.matchAll(/<article\b[^>]*data-feature="([^"]+)"[^>]*>([\s\S]*?)<\/article>/g)].map((m) => ({
      id: m[1],
      body: m[2],
    }));

  for (const lang of langs) {
    const path = windsportsPath(lang);
    const other = lang === 'de' ? 'en' : 'de';

    it(`E02-REQ-01: ${path} exists in its language with stage and one gradient highlight`, () => {
      const html = read(path);
      expect(html).toMatch(new RegExp(`<html lang="${lang}"`));
      expect(html).toContain(windsportsText[lang].headingHighlight);
      expect(html.match(/class="grad"/g)).toHaveLength(1);
      expect(html.match(/class="button-primary"/g)).toHaveLength(1);
    });

    it(`INV-8: ${path} switches to ${windsportsPath(other)}`, () => {
      const html = read(path);
      expect(html).toMatch(
        new RegExp(`<a\\b[^>]*href="${windsportsPath(other)}"[^>]*data-lang-switch="${other}"|<a\\b[^>]*data-lang-switch="${other}"[^>]*href="${windsportsPath(other)}"`),
      );
    });

    it(`E02-REQ-22: ${path} shows every view with screenshot as card, in data order`, () => {
      const html = read(path);
      const views = features.filter((f) => f.screenshot);
      // Cards sit in the views block, which comes before the heading «Ausserdem»/«Also».
      const start = html.indexOf('data-feature-views');
      const heading = html.search(new RegExp(`<h3\\b[^>]*class="[^"]*label[^"]*"[^>]*>\\s*${windsportsText[lang].moreHeading}\\s*</h3>`));
      expect(start).toBeGreaterThan(-1);
      expect(heading).toBeGreaterThan(start);
      const found = cards(html.slice(start, heading));
      expect(found.map((c) => c.id)).toEqual(views.map((f) => f.id));
      expect(cards(html)).toHaveLength(found.length);
      found.forEach((card, i) => {
        const shot = views[i].screenshot!;
        expect(card.body).toContain(views[i].title[lang]);
        expect(card.body).toContain(views[i].text[lang]);
        // Optimised by Astro and served from the own domain, alt text in the page language.
        const imgs = card.body.match(/<img\b[^>]*>/g) ?? [];
        expect(imgs, views[i].id).toHaveLength(1);
        expect(imgs[0]).toMatch(/\ssrc="\/_astro\/[^"]+\.webp"/);
        expect(imgs[0]).toContain(`alt="${shot.alt[lang]}"`);
        expect(shot.alt[lang].trim()).not.toBe('');
        expect(imgs[0]).toMatch(/\swidth="\d+"/);
      });
      // Prices still marked PLATZHALTER come from content/products in the shop section (test only, like the shop).
      expect(visible(withoutShop(main(html)))).not.toContain('PLATZHALTER');
    });

    it(`E02-REQ-23: ${path} lists every feature without screenshot under «${windsportsText[lang].moreHeading}», each feature once`, () => {
      const html = main(read(path));
      const more = features.filter((f) => !f.screenshot);
      expect(more.length).toBeGreaterThan(0);
      const rows = [...html.matchAll(/<li\b[^>]*data-feature-row="([^"]+)"[^>]*>([\s\S]*?)<\/li>/g)].map((m) => ({
        id: m[1],
        body: m[2],
      }));
      expect(rows.map((r) => r.id)).toEqual(more.map((f) => f.id));
      rows.forEach((row, i) => {
        expect(row.body).toContain(more[i].title[lang]);
        expect(row.body).toContain(more[i].text[lang]);
        expect(row.body).toMatch(/<svg\b/);
        expect(row.body, row.id).not.toMatch(/<img\b|<figure\b|<a\b/);
      });
      const heading = html.search(new RegExp(`<h3\\b[^>]*class="[^"]*label[^"]*"[^>]*>\\s*${windsportsText[lang].moreHeading}\\s*</h3>`));
      expect(heading).toBeGreaterThan(-1);
      expect(heading).toBeLessThan(html.indexOf('data-feature-row'));
      // Each feature exactly once on the page: as card or as row.
      const all = [...cards(html).map((c) => c.id), ...rows.map((r) => r.id)];
      expect(all.sort()).toEqual(features.map((f) => f.id).sort());
    });

    it(`E02-REQ-24: ${path} closes with two cards: store and home page, both button-secondary`, () => {
      const html = main(read(path));
      const t = windsportsText[lang];
      const closing = /data-closing[^>]*>([\s\S]*)$/.exec(html)?.[1] ?? '';
      expect(closing).toContain(t.storeHeading);
      expect(closing).toContain(t.storeText);
      expect(closing).toContain(t.homeHeading);
      expect(closing.match(/<section\b/g)).toHaveLength(2);
      expect(closing).toMatch(new RegExp(`<a\\b(?=[^>]*class="button-secondary")(?=[^>]*href="${storeUrl}")(?=[^>]*data-store-link)[^>]*>`));
      expect(closing).toMatch(
        new RegExp(`<a\\b(?=[^>]*class="button-secondary")(?=[^>]*href="${pagePath(lang, 'home')}")(?=[^>]*data-home-link)[^>]*>`),
      );
      expect(closing.indexOf(t.storeHeading)).toBeLessThan(closing.indexOf(t.homeHeading));
    });

    it(`E02-REQ-24: ${path} has exactly one button-primary and exactly two links to the store`, () => {
      const html = read(path);
      expect(html.match(/class="button-primary"/g)).toHaveLength(1);
      expect(html.match(new RegExp(`href="${storeUrl}"`, 'g'))).toHaveLength(2);
    });

    it(`INV-1/INV-4: ${path} has its language and links to imprint and privacy`, () => {
      const html = read(path);
      expect(html).toMatch(new RegExp(`<html lang="${lang}"`));
      expect(html).toContain(`href="${pagePath(lang, 'imprint')}"`);
      expect(html).toContain(`href="${pagePath(lang, 'privacy')}"`);
    });

    it(`E02-REQ-04: ${path} links to the home page in the same language`, () => {
      expect(main(read(path))).toContain(`href="${pagePath(lang, 'home')}"`);
    });

    it(`E02-REQ-21: ${path} links to the Connect IQ Store`, () => {
      const html = read(path);
      expect(html).toMatch(/<a\b[^>]*href="https:\/\/apps\.garmin\.com\/[^"]*"/);
      expect(html).toContain(`href="${storeUrl}"`);
    });

    it(`E02-REQ-06/17: ${path} links into the shop only from the shop section, and only when the shop is enabled`, () => {
      const html = read(path);
      const rest = withoutShop(html);
      expect(rest).not.toMatch(/href="\/(de|en)\/shop/);
      expect(rest).not.toContain('data-product-teaser');
      // Story 2.4/2.5: with the shop enabled the section is in the page, hidden while no teaser product is
      // listed in the build catalogue (the live catalogue may show it later).
      const teasers = TEASER_SLUGS.some((slug) => teaserProduct(slug));
      expect(html.includes('data-shop-band')).toBe(shopEnabled());
      if (shopEnabled()) expect(/<div\b[^>]*data-shop-band-wrap[^>]*\shidden[\s>=]/.test(html)).toBe(!teasers);
      if (!shopEnabled()) expect(html).not.toMatch(/href="[^"]*\/shop\//);
    });

    it(`${path} shows no area cards (no links to 3D-printed parts or enterprise architecture)`, () => {
      const html = main(read(path));
      expect(html).not.toMatch(/data-area-card/);
    });
  }

  it('E02-REQ-03: same number of features in both languages; German page per Du', () => {
    const rows = (html: string) => (html.match(/data-feature-row="/g) ?? []).length;
    expect(cards(read('/de/windsports/')).length).toBe(cards(read('/en/windsports/')).length);
    expect(rows(read('/de/windsports/'))).toBe(rows(read('/en/windsports/')));
    expect(visible(main(read('/de/windsports/')))).not.toMatch(FORMAL);
  });
});
