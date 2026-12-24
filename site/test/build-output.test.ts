// E01-REQ-07, INV-4, INV-8: every built page has the footer with imprint and privacy
// links in the page language, and a language switch.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { alternatePath, pagePath, ui, type Lang } from '../src/i18n';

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

  it('contains the expected pages', () => {
    expect(files.map(urlPath).sort()).toEqual(
      ['/404.html', '/de/', '/de/datenschutz/', '/de/impressum/', '/en/', '/en/imprint/', '/en/privacy/'].sort(),
    );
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
