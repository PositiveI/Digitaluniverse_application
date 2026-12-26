// Story 6.3 (E06-REQ-43 to E06-REQ-48): the page «Windsports» /admin/windsports/. Pure view (tiles, bars
// relative to the maximum, top 10 plus «Übrige», «unbekannt», country names, point radius), and the page in a
// minimal DOM with a stubbed fetch: data, empty, 500, 503, 401 -> login; every request relative (own domain).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WindsportsReportBuilder, type WindsportsReport, type WindsportsReportRow } from '../../shared/src/windsports-report.ts';
import { countryName, formatCount, watchModelBreakdown, windsportsView, WORLD_MAP_PATH } from '../src/admin';

const now = new Date('2026-12-26T10:00:00Z');

const row = (fields: Partial<WindsportsReportRow>): WindsportsReportRow => ({
  id: '',
  watch_id: '',
  latitude: '',
  longitude: '',
  ActivityStart: '',
  app_name: 'Windsports',
  activity: '',
  app_version: '',
  watch: '',
  ...fields,
});

/** A report as the API builds it; ids and watch ids are invented and must never show. */
function sampleReport(): WindsportsReport {
  const builder = new WindsportsReportBuilder(now);
  const rows = [
    row({ id: 'fx-id-1', watch_id: 'fx-watch-1', ActivityStart: '3.11.2026', activity: 'Kitesurf', app_version: '2.1', watch: 'fenix7', latitude: '46.4552', longitude: '9.7951' }),
    row({ id: 'fx-id-2', watch_id: 'fx-watch-2', ActivityStart: '1.12.2026', activity: 'Windsurf', app_version: '2.2', watch: 'epix2', latitude: '46.4552', longitude: '9.7951' }),
    row({ id: 'fx-id-3', watch_id: 'fx-watch-1', ActivityStart: '2.12.2026', activity: '', app_version: '2.2', watch: 'fenix7', latitude: '36.0143', longitude: '-5.6044' }),
    row({ id: 'fx-id-4', watch_id: 'fx-watch-3', ActivityStart: '31.2.2026', activity: 'Wing', app_version: '2.2', watch: 'fenix7', latitude: '36.0143', longitude: '-5.6044' }),
  ];
  for (const r of rows) builder.add(r);
  return builder.result();
}

const emptyReport = (): WindsportsReport => new WindsportsReportBuilder(now).result();

describe('windsportsView (pure)', () => {
  it('tiles, month table, options newest first, undated note', () => {
    const view = windsportsView(sampleReport());
    expect(view.tiles.map((t) => [t.label, t.value, t.sub])).toEqual([
      ['Sessions', '4', 'seit November 2026'],
      ['Uhren', '3', 'verschiedene Uhren'],
      ['Länder', '2', 'mit mindestens einer Session'],
      ['Neuester Monat', '2', 'Dezember 2026, 2 Uhren'],
    ]);
    expect(view.rows).toEqual([
      ['November 2026', '1', '1'],
      ['Dezember 2026', '2', '2'],
    ]);
    expect(view.options).toEqual([
      { value: '', label: 'Alle Monate' },
      { value: '2026-12', label: 'Dezember 2026' },
      { value: '2026-11', label: 'November 2026' },
    ]);
    expect(view.undatedNote).toMatch(/^1 Session hat kein gültiges Datum/);
    expect(view.generatedAt).toBe('Stand 26.12. 11:00');
    expect(formatCount(33214)).toBe("33'214");
  });

  it('bars: height relative to the maximum of the series, a title per bar', () => {
    const view = windsportsView(sampleReport());
    expect(view.sessionsChart.max).toBe(2);
    expect(view.sessionsChart.bars.map((b) => b.height)).toEqual([80, 160]);
    expect(view.sessionsChart.bars.map((b) => b.y)).toEqual([80, 0]);
    expect(view.sessionsChart.bars.map((b) => b.title)).toEqual(['November 2026: 1 Session', 'Dezember 2026: 2 Sessions']);
    expect(view.watchesChart.bars.map((b) => b.title)).toEqual(['November 2026: 1 Uhr', 'Dezember 2026: 2 Uhren']);
    expect([view.sessionsChart.first, view.sessionsChart.last]).toEqual(['November 2026', 'Dezember 2026']);
    const [a, b] = view.sessionsChart.bars;
    expect(a.width).toBe(210);
    expect(b.x).toBeGreaterThan(a.x + a.width);
  });

  it('breakdowns: "" is «unbekannt», countries by German name, per month and for all months', () => {
    const view = windsportsView(sampleReport());
    const all = view.breakdowns.get('')!;
    expect(all.map((s) => s.title)).toEqual(['Aktivität', 'App-Version', 'Uhrenmodell', 'Land']);
    expect(all[0].rows.map((r) => [r.label, r.sessions, r.share])).toEqual([
      ['unbekannt', 1, '25 %'],
      ['Kitesurf', 1, '25 %'],
      ['Windsurf', 1, '25 %'],
      ['Wing', 1, '25 %'],
    ]);
    expect(all[3].rows.map((r) => r.label)).toEqual(['Schweiz', 'Spanien']);
    expect(view.breakdowns.get('2026-11')![0].rows.map((r) => r.label)).toEqual(['Kitesurf']);
    expect(countryName('')).toBe('unbekannt');
    expect(countryName('AA')).toBe('AA');
  });

  it('watch models by Garmin device name, same names summed, unknown part numbers raw', () => {
    const report = sampleReport();
    const watchModels = [
      { key: '006-B3888-00', sessions: 5 }, // Instinct 2
      { key: '006-B4631-00', sessions: 4 }, // fēnix 8 Pro
      { key: '006-B4071-00', sessions: 2 }, // Instinct 2 (other variant)
      { key: '006-B0000-00', sessions: 1 },
      { key: '', sessions: 1 },
    ];
    expect(watchModelBreakdown(watchModels)).toEqual([
      { key: 'Instinct 2', sessions: 7 },
      { key: 'fēnix 8 Pro', sessions: 4 },
      { key: '', sessions: 1 },
      { key: '006-B0000-00', sessions: 1 },
    ]);
    const view = windsportsView({ ...report, overall: { ...report.overall, watchModels } });
    expect(view.breakdowns.get('')![2].rows.map((r) => [r.label, r.sessions])).toEqual([
      ['Instinct 2', 7],
      ['fēnix 8 Pro', 4],
      ['unbekannt', 1],
      ['006-B0000-00', 1],
    ]);
  });

  it('top 10 plus «Übrige»', () => {
    const report = sampleReport();
    const versions = Array.from({ length: 13 }, (_, i) => ({ key: `v${String(i).padStart(2, '0')}`, sessions: 20 - i }));
    const view = windsportsView({ ...report, overall: { ...report.overall, appVersions: versions } });
    const rows = view.breakdowns.get('')![1].rows;
    expect(rows).toHaveLength(11);
    expect(rows[10]).toMatchObject({ label: 'Übrige', sessions: 10 + 9 + 8 });
    expect([rows[0].ratio, rows[10].ratio]).toEqual([0.74, 1]); // «Übrige» (27) is the longest bar here
  });

  it('points: viewBox 0 0 360 180, radius by the square root of the count', () => {
    const report = { ...sampleReport(), points: [{ lat: 46.455, lon: 9.795, sessions: 4 }, { lat: -10, lon: -170, sessions: 1 }] };
    expect(windsportsView(report).points).toEqual([
      { cx: 189.8, cy: 43.55, r: 4, title: '4 Sessions' },
      { cx: 10, cy: 100, r: 2.4, title: '1 Session' },
    ]);
  });
});

// ---------------------------------------------------------------------------------------------------------
// The page in a minimal DOM

interface FakeNode {
  kind: 'element' | 'text';
  tag?: string;
  ns?: string;
  data?: string;
  attrs: Record<string, string>;
  children: FakeNode[];
  listeners: Record<string, (event: unknown) => void>;
}

const created: FakeNode[] = [];
function element(tag: string, ns?: string): FakeNode {
  const node: FakeNode & Record<string, unknown> = {
    kind: 'element',
    tag,
    ns,
    attrs: {},
    children: [],
    listeners: {},
    setAttribute(name: string, value: string) {
      node.attrs[name] = value;
    },
    addEventListener(type: string, listener: (event: unknown) => void) {
      node.listeners[type] = listener;
    },
    append(...nodes: FakeNode[]) {
      node.children.push(...nodes);
    },
    replaceChildren(...nodes: FakeNode[]) {
      node.children = nodes;
    },
  };
  created.push(node);
  return node;
}
const fakeDocument = {
  createElement: (tag: string) => element(tag),
  createElementNS: (ns: string, tag: string) => element(tag, ns),
  createTextNode: (data: string): FakeNode => ({ kind: 'text', data, attrs: {}, children: [], listeners: {} }),
};

const textsOf = (n: FakeNode): string[] => (n.kind === 'text' ? [n.data!] : n.children.flatMap(textsOf));
const find = (n: FakeNode, test: (n: FakeNode) => boolean): FakeNode[] => [...(test(n) ? [n] : []), ...n.children.flatMap((c) => find(c, test))];

const requests: string[] = [];
let answer: () => Response;
const realFetch = globalThis.fetch;

beforeEach(() => {
  Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    requests.push(String(input));
    return answer();
  }) as typeof fetch;
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, 'document');
  globalThis.fetch = realFetch;
  created.length = 0;
  requests.length = 0;
});

const json = (status: number, body: unknown) => () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Runs showWindsports and returns what it showed, and whether it asked for the login or a reload. */
async function open() {
  const { showWindsports } = await import('../src/scripts/admin/windsports-views');
  const shown: FakeNode[] = [];
  let login = 0;
  let reload = 0;
  await showWindsports({
    token: 'token-x',
    show: (view) => shown.push(view as unknown as FakeNode),
    login: () => (login += 1),
    reload: () => (reload += 1),
  });
  return { shown, last: shown[shown.length - 1], login, reload: () => reload };
}

describe('page «Windsports» (fake DOM, stubbed fetch)', () => {
  it('E06-REQ-43/46: tiles, two bar charts with titles, month table and breakdowns; no single entry, no id', async () => {
    answer = json(200, sampleReport());
    const { shown, last, login } = await open();
    expect(login).toBe(0);
    expect(shown[0].attrs['aria-busy']).toBe('true'); // loading state first
    const texts = textsOf(last);
    expect(texts).toEqual(expect.arrayContaining(['Windsports', 'Sessions', 'Uhren', 'Länder', 'Sessions pro Monat', 'Uhren pro Monat', 'Aufschlüsselung', 'Karte der Spots', 'November 2026', 'Schweiz']));
    expect(texts.join(' ')).not.toMatch(/fx-|watch_id/);
    const charts = find(last, (n) => n.tag === 'svg' && (n.attrs.class ?? '').startsWith('ws-chart-svg'));
    expect(charts).toHaveLength(2);
    for (const chart of charts) {
      expect(chart.ns).toBe('http://www.w3.org/2000/svg');
      const rects = find(chart, (n) => n.tag === 'rect');
      expect(rects).toHaveLength(2);
      expect(rects.every((r) => r.children[0].tag === 'title')).toBe(true);
    }
    // Tables: month table plus one per breakdown; the month table has one row per month, nothing else.
    const tables = find(last, (n) => n.tag === 'table');
    expect(tables).toHaveLength(5);
    expect(find(tables[0], (n) => n.tag === 'tr')).toHaveLength(3);
  });

  it('month selection «Alle Monate» by default, a month shows its own breakdown', async () => {
    answer = json(200, sampleReport());
    const { last } = await open();
    const select = find(last, (n) => n.tag === 'select')[0];
    expect(find(select, (n) => n.tag === 'option').map((o) => [o.attrs.value, textsOf(o)[0]])).toEqual([
      ['', 'Alle Monate'],
      ['2026-12', 'Dezember 2026'],
      ['2026-11', 'November 2026'],
    ]);
    const grid = find(last, (n) => n.attrs.class === 'ws-breakdown-grid')[0];
    expect(textsOf(grid)).toContain('Wing');
    select.listeners.change({ target: { value: '2026-11' } });
    expect(textsOf(grid)).not.toContain('Wing');
    expect(textsOf(grid)).toContain('Kitesurf');
  });

  it('E06-REQ-44/45: the map is an <svg> with <image href="/admin/windsports-world.svg"> and one <circle> per point; all requests relative', async () => {
    answer = json(200, sampleReport());
    const { last } = await open();
    const map = find(last, (n) => n.tag === 'svg' && n.attrs.class === 'ws-map-svg')[0];
    expect(map.ns).toBe('http://www.w3.org/2000/svg');
    expect(map.attrs.viewBox).toBe('0 0 360 180');
    const image = find(map, (n) => n.tag === 'image');
    expect(image).toHaveLength(1);
    expect(image[0].attrs.href).toBe(WORLD_MAP_PATH);
    expect(WORLD_MAP_PATH).toBe('/admin/windsports-world.svg');
    expect(find(map, (n) => n.tag === 'circle')).toHaveLength(2);
    expect(map.children[0].tag).toBe('image'); // the points lie above the map
    expect(requests).toEqual(['/api/admin/windsports']);
    // Every URL an element or request names is on the own domain.
    const urls = [...requests, ...created.flatMap((n) => [n.attrs.href, n.attrs.src].filter((v): v is string => v !== undefined))];
    for (const url of urls) expect(url).toMatch(/^\/(?!\/)/);
  });

  it('E06-REQ-47: no valid session -> «Noch keine Daten» instead of empty charts', async () => {
    answer = json(200, emptyReport());
    const { last } = await open();
    expect(textsOf(last)).toContain('Noch keine Daten');
    expect(find(last, (n) => n.tag === 'svg')).toHaveLength(0);
  });

  it('E06-REQ-47: 503 raw_table_missing -> «Tabelle fehlt noch», no chart', async () => {
    answer = json(503, { error: { code: 'raw_table_missing', message: 'x' } });
    const { last } = await open();
    expect(textsOf(last)).toContain('Tabelle fehlt noch');
    expect(find(last, (n) => n.tag === 'svg' || n.tag === 'table')).toHaveLength(0);
  });

  it('E06-REQ-47: 500 -> error with «Neu laden», no partial result', async () => {
    answer = json(500, { error: { code: 'internal', message: 'Internal error, try again.' } });
    const { last, reload } = await open();
    expect(textsOf(last)).toEqual(expect.arrayContaining(['Die Auswertung liess sich nicht laden.', 'Neu laden']));
    expect(find(last, (n) => n.tag === 'svg' || n.tag === 'table')).toHaveLength(0);
    expect(find(last, (n) => n.attrs.role === 'alert')).toHaveLength(1);
    find(last, (n) => n.tag === 'button')[0].listeners.click({});
    expect(reload()).toBe(1);
  });

  it('E06-REQ-48: 401 -> login (the app keeps /admin/windsports/ as return path)', async () => {
    answer = () => new Response('', { status: 401 });
    const { login, shown } = await open();
    expect(login).toBe(1);
    expect(shown).toHaveLength(1); // only the loading state
  });
});

// ---------------------------------------------------------------------------------------------------------
// World map file (E06-REQ-44): pure function of the build

describe('worldSvg (border data of country-coder)', () => {
  /** Absolute points of every ring of the path: «M x y l dx dy … Z». */
  function rings(svg: string): Array<Array<[number, number]>> {
    const d = /\sd="([^"]*)"/.exec(svg)![1];
    return [...d.matchAll(/M([^l]+)l([^Z]*)Z/g)].map((m) => {
      const [x0, y0] = m[1].trim().split(' ').map(Number);
      const deltas = m[2].trim().split(' ').map(Number);
      const points: Array<[number, number]> = [[x0, y0]];
      for (let i = 0; i < deltas.length; i += 2) {
        const [x, y] = points[points.length - 1];
        points.push([Math.round((x + deltas[i]) * 10) / 10, Math.round((y + deltas[i + 1]) * 10) / 10]);
      }
      return points;
    });
  }

  it('projects x = lon + 180, y = 90 - lat to 0.1, drops repeated points and features without geometry', async () => {
    const { worldSvg, project } = await import('../src/admin-world');
    expect(project(9.7951, 46.4552)).toEqual([189.8, 43.5]);
    expect(project(-180, 90)).toEqual([0, 0]);
    const svg = worldSvg([
      { geometry: null },
      { geometry: { type: 'MultiPolygon', coordinates: [[[[0, 0], [10, 0], [10.01, 0.01], [10, 10], [0, 10], [0, 0]]]] } },
      { geometry: { type: 'Polygon', coordinates: [[[-170, -10], [-169.99, -10], [-170, -10]]] } }, // collapses: no ring
    ]);
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 180"')).toBe(true);
    expect(svg.match(/<path\b/g)).toHaveLength(1);
    expect(svg).toContain('fill="#201d3a"');
    expect(svg).toContain('stroke="#2b2747"');
    expect(rings(svg)).toEqual([
      [
        [180, 90],
        [190, 90],
        [190, 80],
        [180, 80],
      ],
    ]);
  });

  it('the real map: land of every bordered feature, coordinates inside the viewBox, no URL but the namespace', async () => {
    const { worldSvg } = await import('../src/admin-world');
    const svg = worldSvg();
    const all = rings(svg);
    expect(all.length).toBeGreaterThan(300);
    for (const ring of all) for (const [x, y] of ring) expect(x >= 0 && x <= 360 && y >= 0 && y <= 180).toBe(true);
    expect(svg.match(/https?:\/\/[^"]*/g)).toEqual(['http://www.w3.org/2000/svg']);
    expect(svg.length).toBeLessThan(200_000);
  });
});
