// Story 6.3 (E06-REQ-43 to E06-REQ-48): the page «Windsports» /admin/windsports/. Pure view (tiles, bars
// relative to the maximum, top 10 plus «Übrige», «unbekannt», country names, point radius), and the page in a
// minimal DOM with a stubbed fetch: data, empty, 500, 503, 401 -> login; every request relative (own domain).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WindsportsReportBuilder, type WindsportsReport, type WindsportsReportRow } from '../../shared/src/windsports-report.ts';
import {
  clampMapBox,
  countryName,
  formatCount,
  MAP_ZOOM,
  mapZoom,
  panMapBox,
  pointRadiusAt,
  watchModelBreakdown,
  windsportsView,
  WORLD_MAP_PATH,
  WORLD_VIEWBOX,
  zoomMapBox,
} from '../src/admin';
import { MAP_HEIGHT, MAP_REGIONS, MAP_WIDTH, projectLonLat } from '../src/map-projection';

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

  it('points: Equal Earth like the map file, radius by the square root of the count, none beyond the map', () => {
    const report = {
      ...sampleReport(),
      points: [
        { lat: 46.455, lon: 9.795, sessions: 4 },
        { lat: -10, lon: -170, sessions: 1 },
        { lat: -70, lon: 0, sessions: 1 }, // south of the map: not drawn
      ],
    };
    const points = windsportsView(report).points;
    const [x, y] = projectLonLat(9.795, 46.455);
    expect(points).toEqual([
      { cx: Math.round(x * 100) / 100, cy: Math.round(y * 100) / 100, r: 11, title: '4 Sessions' },
      expect.objectContaining({ r: 6.5, title: '1 Session' }),
    ]);
    expect(points[0].cx).toBeGreaterThan(500); // east of Greenwich: right half
    expect(points[1].cx).toBeLessThan(100);
  });

  it('zoom and pan stay inside the map and keep its aspect ratio; radii shrink with the zoom', () => {
    const world = { x: 0, y: 0, width: WORLD_VIEWBOX.width, height: WORLD_VIEWBOX.height };
    const closer = zoomMapBox(world, 2);
    expect(closer.width).toBe(500);
    expect(closer.x).toBe(250);
    expect(mapZoom(closer)).toBe(2);
    expect(clampMapBox({ x: -50, y: -50, width: 2000, height: 874.8 })).toEqual(world);
    const deepest = zoomMapBox(world, 1000);
    expect(mapZoom(deepest)).toBeCloseTo(MAP_ZOOM.max, 1);
    const corner = zoomMapBox(world, 4, 0, 0); // zoom at the top-left corner stays at the corner
    expect([corner.x, corner.y]).toEqual([0, 0]);
    expect(panMapBox(corner, -100, -100)).toEqual(corner);
    expect(panMapBox(world, 50, 50)).toEqual(world);
    const ratio = (b: { width: number; height: number }) => b.width / b.height;
    expect(ratio(closer)).toBeCloseTo(ratio(world), 2);
    expect(ratio(clampMapBox(MAP_REGIONS.europe))).toBeCloseTo(ratio(world), 1);
    expect(pointRadiusAt(10, 1)).toBe(10);
    expect(pointRadiusAt(10, 16)).toBe(1.25);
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
    expect(map.attrs.viewBox).toBe(`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`);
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

  it('map controls: «Europa» zooms in and shrinks the points, «+» / «−» zoom, «Welt» shows the whole map', async () => {
    answer = json(200, sampleReport());
    const { last } = await open();
    const map = find(last, (n) => n.tag === 'svg' && n.attrs.class === 'ws-map-svg')[0];
    const controls = find(last, (n) => n.attrs.class === 'ws-map-controls')[0];
    const buttons = find(controls, (n) => n.tag === 'button');
    expect(buttons.map((b) => b.attrs['aria-label'])).toEqual(['Welt', 'Europa', 'Vergrössern', 'Verkleinern']);
    const circle = find(map, (n) => n.tag === 'circle')[0];
    const r0 = Number(circle.attrs.r);
    buttons[1].listeners.click({});
    const europe = map.attrs.viewBox.split(' ').map(Number);
    expect(europe[2]).toBeLessThan(MAP_WIDTH / 3);
    expect(Number(circle.attrs.r)).toBeLessThan(r0);
    buttons[2].listeners.click({});
    expect(map.attrs.viewBox.split(' ').map(Number)[2]).toBeCloseTo(europe[2] / MAP_ZOOM.step, 1);
    buttons[3].listeners.click({});
    buttons[3].listeners.click({});
    expect(map.attrs.viewBox.split(' ').map(Number)[2]).toBeGreaterThan(europe[2]);
    buttons[0].listeners.click({});
    expect(map.attrs.viewBox).toBe(`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`);
    expect(Number(circle.attrs.r)).toBe(r0);
    expect(textsOf(last)).toContain('Kartendaten: Natural Earth');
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

describe('worldSvg (Natural Earth 1:50m, Equal Earth)', () => {
  /** Path data of the layer with the given attribute (e.g. the land fill). */
  function layer(svg: string, marker: string): string {
    const m = new RegExp(`<path [^>]*${marker}[^>]* d="([^"]*)"`).exec(svg);
    return m ? m[1] : '';
  }
  /** Absolute points of every subpath: «M x y l dx dy …» with or without «Z». */
  function subpaths(d: string): Array<Array<[number, number]>> {
    return [...d.matchAll(/M([^lM]+)l([^MZ]*)Z?/g)].map((m) => {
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

  it('projects with Equal Earth to 0.1, drops repeated points, Antarctica and collapsed rings', async () => {
    const { worldSvg, project, WORLD_COLORS } = await import('../src/admin-world');
    expect(project(0, 0)).toEqual([500, Math.round(projectLonLat(0, 0)[1] * 10) / 10]);
    expect(project(-180, 0)[0]).toBe(0);
    expect(project(180, 0)[0]).toBe(1000);
    const svg = worldSvg({
      land: [
        { type: 'MultiPolygon', coordinates: [[[[0, 0], [10, 0], [10.001, 0.001], [10, 10], [0, 10], [0, 0]]]] },
        { type: 'Polygon', coordinates: [[[-170, -10], [-169.999, -10], [-170, -10]]] }, // collapses: no ring
        { type: 'Polygon', coordinates: [[[0, -70], [10, -70], [10, -80], [0, -70]]] }, // Antarctica: dropped
      ],
      borders: { type: 'MultiLineString', coordinates: [[[0, 0], [0, 10]]] },
    });
    expect(svg.startsWith(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${MAP_WIDTH} ${MAP_HEIGHT}"`)).toBe(true);
    const land = subpaths(layer(svg, `fill="${WORLD_COLORS.land}"`));
    expect(land).toEqual([[project(0, 0), project(10, 0), project(10, 10), project(0, 10)]]);
    expect(subpaths(layer(svg, `stroke="${WORLD_COLORS.border}"`))).toEqual([[project(0, 0), project(0, 10)]]);
    expect(svg).toContain('clip-path="url(#m)"');
  });

  it('a line across the antimeridian is drawn twice, unwrapped, never as a stroke across the map', async () => {
    const { splitAtAntimeridian } = await import('../src/admin-world');
    expect(splitAtAntimeridian([[10, 0], [20, 0]])).toEqual([[[10, 0], [20, 0]]]);
    expect(splitAtAntimeridian([[179, 65], [-179, 66], [-178, 64]])).toEqual([
      [[179, 65], [181, 66], [182, 64]],
      [[-181, 65], [-179, 66], [-178, 64]],
    ]);
  });

  it('the real map: Natural Earth land and borders, no stroke across the map, no URL but the namespace', async () => {
    const { worldSvg, WORLD_COLORS } = await import('../src/admin-world');
    const svg = worldSvg();
    const land = subpaths(layer(svg, `fill="${WORLD_COLORS.land}"`));
    const borders = subpaths(layer(svg, `stroke="${WORLD_COLORS.border}"`));
    expect(land.length).toBeGreaterThan(1000);
    expect(borders.length).toBeGreaterThan(150);
    for (const path of [...land, ...borders]) {
      for (let i = 1; i < path.length; i += 1) expect(Math.abs(path[i][0] - path[i - 1][0])).toBeLessThan(300);
      for (const [, y] of path) expect(y >= -1 && y <= MAP_HEIGHT + 60).toBe(true);
    }
    expect(svg.match(/https?:\/\/[^"]*/g)).toEqual(['http://www.w3.org/2000/svg']);
    expect(svg).not.toMatch(/\s(href|src)=/);
    expect(svg.length).toBeLessThan(800_000);
  });
});
