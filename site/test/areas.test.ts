// E01-REQ-09/10/11: area data, status line and the rendered card with and without a live target.
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AreaCard from '../src/components/AreaCard.astro';
import { areaStatus, areas, EA_AREA_ID, visibleAreas, type Area } from '../src/areas';

const page: Area = {
  id: 'test-page',
  icon: 'watch',
  kind: 'page',
  title: { de: 'Seite', en: 'Page' },
  text: { de: 'Text', en: 'Text' },
};
const shop: Area = { ...page, id: 'test-shop', kind: 'shop' };
const live = (area: Area): Area => ({ ...area, href: { de: '/de/ziel/', en: '/en/target/' } });

describe('areas', () => {
  it('E01-REQ-09: three areas with title and text in both languages', () => {
    expect(areas.map((a) => a.title.de)).toEqual(['Garmin-Apps', '3D-Druckteile', 'Enterprise Architektur']);
    for (const area of areas) {
      for (const lang of ['de', 'en'] as const) {
        expect(area.title[lang].trim()).not.toBe('');
        expect(area.text[lang].trim()).not.toBe('');
      }
    }
    expect(new Set(areas.map((a) => a.id)).size).toBe(3);
  });

  it('E02-REQ-05: Garmin apps links to the microsite Windsports in each language', () => {
    const garmin = areas.find((a) => a.id === 'garmin-apps')!;
    expect(garmin.href).toEqual({ de: '/de/windsports/', en: '/en/windsports/' });
    expect(areaStatus(garmin, 'de')).toEqual({ href: '/de/windsports/', label: 'Zur Seite →' });
    expect(areaStatus(garmin, 'en')).toEqual({ href: '/en/windsports/', label: 'Visit page →' });
  });

  it('E03-REQ-15: enterprise architecture links to the consulting microsite in each language', () => {
    const ea = areas.find((a) => a.id === 'enterprise-architektur')!;
    expect(ea.href).toEqual({ de: '/de/enterprise-architektur/', en: '/en/enterprise-architecture/' });
    expect(areaStatus(ea, 'de')).toEqual({ href: '/de/enterprise-architektur/', label: 'Zur Seite →' });
    expect(areaStatus(ea, 'en')).toEqual({ href: '/en/enterprise-architecture/', label: 'Visit page →' });
  });

  it('E04-REQ-35: 3D-printed parts link to the shop in each language', () => {
    const parts = areas.find((a) => a.id === '3d-druckteile')!;
    expect(parts.href).toEqual({ de: '/de/shop/', en: '/en/shop/' });
    expect(areaStatus(parts, 'de')).toEqual({ href: '/de/shop/', label: 'Zum Shop →' });
    expect(areaStatus(parts, 'en')).toEqual({ href: '/en/shop/', label: 'Visit shop →' });
  });
});

describe('visibleAreas (DU_EA)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([undefined, '', 'on', ' ON '])('E03-REQ-15: DU_EA=%j shows all three areas', (value) => {
    vi.stubEnv('DU_EA', value);
    expect(visibleAreas()).toEqual(areas);
  });

  it.each(['off', 'Off'])('E03-REQ-15, E01-REQ-10: DU_EA=%j hides the card Enterprise Architektur', (value) => {
    vi.stubEnv('DU_EA', value);
    expect(EA_AREA_ID).toBe('enterprise-architektur');
    expect(visibleAreas().map((a) => a.id)).toEqual(['garmin-apps', '3d-druckteile']);
  });

  it('E01-REQ-13: an unknown DU_EA fails', () => {
    vi.stubEnv('DU_EA', 'aus');
    expect(() => visibleAreas()).toThrow('DU_EA="aus" is unknown');
  });
});

describe('areaStatus', () => {
  it.each([
    [page, 'de', 'Seite folgt'],
    [page, 'en', 'Page coming soon'],
    [shop, 'de', 'Shop folgt'],
    [shop, 'en', 'Shop coming soon'],
  ] as const)('E01-REQ-11: without href %#: no link, "%s"', (area, lang, label) => {
    expect(areaStatus(area, lang)).toEqual({ label });
  });

  it.each([
    [page, 'de', '/de/ziel/', 'Zur Seite →'],
    [page, 'en', '/en/target/', 'Visit page →'],
    [shop, 'de', '/de/ziel/', 'Zum Shop →'],
    [shop, 'en', '/en/target/', 'Visit shop →'],
  ] as const)('E01-REQ-10: with href %#: link and live label', (area, lang, href, label) => {
    expect(areaStatus(live(area), lang)).toEqual({ href, label });
  });

  it('treats an empty or "#" target as not live', () => {
    expect(areaStatus({ ...page, href: { de: '', en: '#' } }, 'de')).toEqual({ label: 'Seite folgt' });
    expect(areaStatus({ ...page, href: { de: '', en: '#' } }, 'en')).toEqual({ label: 'Page coming soon' });
  });
});

describe('AreaCard', () => {
  const render = async (area: Area, lang: 'de' | 'en') =>
    (await AstroContainer.create()).renderToString(AreaCard, { props: { area, lang } });

  it('E01-REQ-10: a live card is one link to the target', async () => {
    const html = await render(live(shop), 'de');
    expect(html.match(/<a\b/g)).toHaveLength(1);
    expect(html).toMatch(/^<a\b[^>]*href="\/de\/ziel\/"/);
    expect(html).toContain('Zum Shop →');
    expect(html).toMatch(/<\/a>\s*$/);
  });

  it('E01-REQ-11: a card without target has no link and no href', async () => {
    const html = await render(page, 'en');
    expect(html).not.toMatch(/<a\b/);
    expect(html).not.toContain('href=');
    expect(html).toContain('Page coming soon');
  });
});
