// Page «Windsports» /admin/windsports/ (Story 6.3, AD-43, AD-45; E06-REQ-43 to E06-REQ-48): loads the report
// from /api/admin/windsports (same origin) and shows tiles, two SVG bar charts with a month table, the
// breakdowns with a month selection and the world map: the static file /admin/windsports-world.svg of the
// build (Natural Earth, Equal Earth) under one <circle> per rounded point, with preset views, zoom and pan. No request to another host (no tiles, fonts or libraries),
// no single entries, no id. DOM only via el() and createElementNS with text nodes, never HTML strings.
import {
  adminText,
  CHART_VIEWBOX,
  clampMapBox,
  formatCount,
  MAP_ZOOM,
  mapZoom,
  panMapBox,
  pointRadiusAt,
  windsportsText,
  windsportsView,
  WORLD_MAP_PATH,
  WORLD_VIEWBOX,
  zoomMapBox,
  type BreakdownSection,
  type ChartView,
  type MapBox,
  type WindsportsView,
} from '../../admin';
import { MAP_REGIONS } from '../../map-projection';
import { getWindsportsReport, Unauthorized } from './api';
import { el, loadingView, notice, tile, type Child } from './views';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Creates an SVG element: attributes one by one, strings as text nodes. */
export function svgEl(tag: string, attrs: Record<string, string | number> = {}, ...children: Child[]): SVGElement {
  const node = document.createElementNS(SVG_NS, tag) as SVGElement;
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    node.append(typeof child === 'string' || typeof child === 'number' ? document.createTextNode(String(child)) : child);
  }
  return node;
}

export interface WindsportsContext {
  readonly token: string;
  /** Shows a view if the page is still the current one. */
  show(view: HTMLElement): void;
  /** 401: login and back to /admin/windsports/. */
  login(): void;
  /** «Neu laden» after a failure. */
  reload(): void;
}

function page(...children: Child[]): HTMLElement {
  return el('section', { class: 'ws', 'aria-labelledby': 'h-ws' }, el('h1', { id: 'h-ws' }, windsportsText.title), ...children);
}

function barChart(chart: ChartView, kind: 'sessions' | 'watches'): HTMLElement {
  const svg = svgEl(
    'svg',
    { class: `ws-chart-svg ws-${kind}`, viewBox: `0 0 ${CHART_VIEWBOX.width} ${CHART_VIEWBOX.height}`, preserveAspectRatio: 'none', role: 'img', 'aria-label': chart.title },
    ...chart.bars.map((b) => svgEl('rect', { x: b.x, y: b.y, width: b.width, height: b.height }, svgEl('title', {}, b.title))),
  );
  return el(
    'figure',
    { class: 'card ws-chart' },
    el('h2', {}, chart.title),
    el('div', { class: 'ws-chart-frame' }, el('span', { class: 'ws-max', 'aria-hidden': 'true' }, formatCount(chart.max)), svg),
    el('figcaption', { class: 'ws-axis', 'aria-hidden': 'true' }, el('span', {}, chart.first), el('span', {}, chart.last)),
  );
}

function monthTable(view: WindsportsView): HTMLElement {
  return el(
    'div',
    { class: 'card table-scroll' },
    el(
      'table',
      { class: 'metrics' },
      el('thead', {}, el('tr', {}, ...windsportsText.monthColumns.map((c) => el('th', { scope: 'col' }, c)))),
      el('tbody', {}, ...view.rows.map((cells) => el('tr', {}, ...cells.map((c, i) => (i === 0 ? el('th', { scope: 'row' }, c) : el('td', {}, c)))))),
    ),
  );
}

function breakdownSection(section: BreakdownSection): HTMLElement {
  if (section.rows.length === 0) return el('div', { class: 'ws-section' }, el('h3', {}, section.title), el('p', { class: 'muted small' }, windsportsText.noSessions));
  return el(
    'div',
    { class: 'ws-section' },
    el('h3', {}, section.title),
    el(
      'table',
      { class: 'metrics ws-table' },
      el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, section.title), ...windsportsText.breakdownColumns.map((c) => el('th', { scope: 'col' }, c)))),
      el(
        'tbody',
        {},
        ...section.rows.map((r) =>
          el(
            'tr',
            {},
            el('th', { scope: 'row' }, r.label),
            el('td', {}, formatCount(r.sessions)),
            el('td', {}, r.share, el('span', { class: 'bar', style: `width:${Math.round(r.ratio * 60)}px`, 'aria-hidden': 'true' })),
          ),
        ),
      ),
    ),
  );
}

function breakdownCard(view: WindsportsView): HTMLElement {
  const grid = el('div', { class: 'ws-breakdown-grid', 'aria-live': 'polite' }, ...(view.breakdowns.get('') ?? []).map(breakdownSection));
  const select = el(
    'select',
    {
      id: 'ws-month',
      onchange: (event: Event) => {
        const value = (event.target as HTMLSelectElement).value;
        grid.replaceChildren(...(view.breakdowns.get(value) ?? []).map(breakdownSection));
      },
    },
    ...view.options.map((o) => el('option', { value: o.value }, o.label)),
  );
  return el(
    'section',
    { class: 'card ws-breakdown', 'aria-labelledby': 'h-ws-breakdown' },
    el('div', { class: 'head-row' }, el('h2', { id: 'h-ws-breakdown' }, windsportsText.breakdownTitle), el('label', { class: 'ws-select' }, windsportsText.monthSelect, select)),
    grid,
  );
}

const boxText = (b: MapBox) => `${b.x} ${b.y} ${b.width} ${b.height}`;

/**
 * The map card: the static map file under one <circle> per point, preset views «Welt» and «Europa», «+» / «−»,
 * mouse-wheel zoom around the pointer and panning by dragging. Zoom and pan only change the viewBox; the
 * point radii shrink with the zoom (pointRadiusAt) so close spots separate.
 */
function mapCard(view: WindsportsView): HTMLElement {
  const circles = view.points.map((p) => svgEl('circle', { cx: p.cx, cy: p.cy, r: p.r, 'stroke-width': 1 }, svgEl('title', {}, p.title)));
  let box: MapBox = MAP_REGIONS.world;
  const svg = svgEl(
    'svg',
    { class: 'ws-map-svg', viewBox: boxText(box), role: 'img', 'aria-label': windsportsText.mapLabel },
    svgEl('image', { href: WORLD_MAP_PATH, x: 0, y: 0, width: WORLD_VIEWBOX.width, height: WORLD_VIEWBOX.height }),
    ...circles,
  );
  const show = (next: MapBox) => {
    box = next;
    svg.setAttribute('viewBox', boxText(box));
    const zoom = mapZoom(box);
    circles.forEach((circle, i) => {
      circle.setAttribute('r', String(pointRadiusAt(view.points[i].r, zoom)));
      circle.setAttribute('stroke-width', String(Math.round((1 / zoom) * 100) / 100));
    });
  };
  svg.addEventListener('wheel', (event) => {
    const wheel = event as WheelEvent;
    wheel.preventDefault();
    const rect = svg.getBoundingClientRect();
    const fx = rect.width > 0 ? (wheel.clientX - rect.left) / rect.width : 0.5;
    const fy = rect.height > 0 ? (wheel.clientY - rect.top) / rect.height : 0.5;
    show(zoomMapBox(box, wheel.deltaY < 0 ? MAP_ZOOM.step : 1 / MAP_ZOOM.step, fx, fy));
  });
  let drag: { x: number; y: number; box: MapBox } | null = null;
  svg.addEventListener('pointerdown', (event) => {
    const pointer = event as PointerEvent;
    drag = { x: pointer.clientX, y: pointer.clientY, box };
    svg.setPointerCapture?.(pointer.pointerId);
    svg.classList?.add('dragging');
  });
  svg.addEventListener('pointermove', (event) => {
    if (!drag) return;
    const pointer = event as PointerEvent;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0) return;
    const scale = drag.box.width / rect.width;
    show(panMapBox(drag.box, -(pointer.clientX - drag.x) * scale, -(pointer.clientY - drag.y) * scale));
  });
  const stop = () => {
    drag = null;
    svg.classList?.remove('dragging');
  };
  svg.addEventListener('pointerup', stop);
  svg.addEventListener('pointercancel', stop);

  const button = (label: string, text: string, onclick: () => void) => el('button', { type: 'button', class: 'btn btn-secondary btn-small ws-map-btn', 'aria-label': label, onclick }, text);
  const controls = el(
    'div',
    { class: 'ws-map-controls', role: 'group', 'aria-label': windsportsText.mapControls },
    button(windsportsText.viewWorld, windsportsText.viewWorld, () => show(MAP_REGIONS.world)),
    button(windsportsText.viewEurope, windsportsText.viewEurope, () => show(clampMapBox(MAP_REGIONS.europe))),
    button(windsportsText.zoomIn, '+', () => show(zoomMapBox(box, MAP_ZOOM.step))),
    button(windsportsText.zoomOut, '−', () => show(zoomMapBox(box, 1 / MAP_ZOOM.step))),
  );
  return el(
    'section',
    { class: 'card ws-map', 'aria-labelledby': 'h-ws-map' },
    el('div', { class: 'head-row' }, el('h2', { id: 'h-ws-map' }, windsportsText.mapTitle), controls),
    el('p', { class: 'muted small' }, windsportsText.mapLead),
    view.points.length === 0 ? el('p', { class: 'muted' }, windsportsText.noPoints) : null,
    el('div', { class: 'ws-map-frame' }, svg),
    el('p', { class: 'muted small ws-map-source' }, windsportsText.mapSource),
  );
}

/** The page with data (E06-REQ-43, E06-REQ-44); sums only, no single entry. */
export function windsportsPage(view: WindsportsView): HTMLElement {
  return page(
    el('p', { class: 'muted lead' }, windsportsText.lead),
    el('div', { class: 'kpis' }, ...view.tiles.map(tile)),
    el('div', { class: 'ws-charts' }, barChart(view.sessionsChart, 'sessions'), barChart(view.watchesChart, 'watches')),
    monthTable(view),
    breakdownCard(view),
    mapCard(view),
    view.undatedNote ? el('p', { class: 'small muted' }, view.undatedNote) : null,
    el('p', { class: 'small muted' }, view.generatedAt),
  );
}

/**
 * Loads and shows the page: loading state, then the data, «Noch keine Daten» without a valid session,
 * «Tabelle fehlt noch» on 503 (before Story 6.1 is rolled out), an error with «Neu laden» otherwise
 * (E06-REQ-47, no partial result); 401 goes to the login and back (E06-REQ-48).
 */
export async function showWindsports(ctx: WindsportsContext): Promise<void> {
  ctx.show(loadingView());
  let result: Awaited<ReturnType<typeof getWindsportsReport>>;
  try {
    result = await getWindsportsReport(ctx.token);
  } catch (error) {
    if (error instanceof Unauthorized) {
      ctx.login();
      return;
    }
    throw error;
  }
  if (!result.ok) {
    if (result.status === 503 && result.code === 'raw_table_missing') {
      ctx.show(page(notice('neutral', windsportsText.tableMissing, windsportsText.tableMissingText)));
      return;
    }
    const reload = el('button', { type: 'button', class: 'btn btn-secondary', onclick: () => ctx.reload() }, adminText.reload);
    ctx.show(page(notice('error', windsportsText.loadError, windsportsText.loadErrorText, el('br'), reload)));
    return;
  }
  if (result.data.totals.sessions === 0) {
    ctx.show(page(notice('neutral', windsportsText.empty, windsportsText.emptyText)));
    return;
  }
  ctx.show(windsportsPage(windsportsView(result.data)));
}
