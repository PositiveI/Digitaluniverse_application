// E02-REQ-01/03/04/06/21, INV-8: microsite Windsports. Feature data, the feature card with and
// without screenshot, and the built pages /de/windsports/ and /en/windsports/.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { describe, expect, it } from 'vitest';
import FeatureCard from '../src/components/FeatureCard.astro';
import { pagePath, type Lang } from '../src/i18n';
import { features, storeUrl, windsportsPath, windsportsText, type Feature } from '../src/windsports';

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

  it('E02-REQ-06: no shop link or teaser text, no PLATZHALTER in visible texts', () => {
    for (const lang of langs) {
      const texts = [...Object.values(windsportsText[lang]), ...features.flatMap((f) => [f.title[lang], f.text[lang]])];
      for (const text of texts) {
        expect(text).not.toContain('PLATZHALTER');
        expect(text).not.toMatch(/\/shop/);
      }
    }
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

    it(`E02-REQ-03: ${path} shows every feature with title and text, screenshots only where delivered`, () => {
      const html = read(path);
      const found = cards(html);
      expect(found.map((c) => c.id)).toEqual(features.map((f) => f.id));
      expect(features.some((f) => f.screenshot)).toBe(true);
      expect(features.some((f) => !f.screenshot)).toBe(true);
      found.forEach((card, i) => {
        expect(card.body).toContain(features[i].title[lang]);
        expect(card.body).toContain(features[i].text[lang]);
        const shot = features[i].screenshot;
        if (!shot) {
          expect(card.body, features[i].id).not.toMatch(/<img\b|<figure\b/);
        } else {
          // Optimised by Astro and served from the own domain, alt text in the page language.
          const imgs = card.body.match(/<img\b[^>]*>/g) ?? [];
          expect(imgs, features[i].id).toHaveLength(1);
          expect(imgs[0]).toMatch(/\ssrc="\/_astro\/[^"]+\.webp"/);
          expect(imgs[0]).toContain(`alt="${shot.alt[lang]}"`);
          expect(imgs[0]).toMatch(/\swidth="\d+"/);
        }
      });
      expect(visible(main(html))).not.toContain('PLATZHALTER');
    });

    it(`E02-REQ-04: ${path} links to the home page in the same language`, () => {
      expect(main(read(path))).toContain(`href="${pagePath(lang, 'home')}"`);
    });

    it(`E02-REQ-21: ${path} links to the Connect IQ Store`, () => {
      const html = read(path);
      expect(html).toMatch(/<a\b[^>]*href="https:\/\/apps\.garmin\.com\/[^"]*"/);
      expect(html).toContain(`href="${storeUrl}"`);
    });

    it(`E02-REQ-06: ${path} has no shop link and no teaser`, () => {
      const html = read(path);
      expect(html).not.toMatch(/href="\/(de|en)\/shop/);
      expect(html).not.toContain('data-teaser');
    });

    it(`${path} shows no area cards (no links to 3D-printed parts or enterprise architecture)`, () => {
      const html = main(read(path));
      expect(html).not.toMatch(/data-area-card/);
    });
  }

  it('E02-REQ-03: same number of features in both languages; German page per Du', () => {
    expect(cards(read('/de/windsports/')).length).toBe(cards(read('/en/windsports/')).length);
    expect(visible(main(read('/de/windsports/')))).not.toMatch(FORMAL);
  });
});
