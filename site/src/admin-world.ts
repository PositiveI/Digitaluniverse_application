// World map of the admin page /admin/windsports/ (Story 6.3, E06-REQ-44, E06-REQ-45): one SVG file built from
// Natural Earth 1:50m (public domain, via the npm package world-atlas, ISC), served as
// /admin/windsports-world.svg from the own domain. No tile service, no request to another host. Only the build
// imports this module (site/src/pages/admin/windsports-world.svg.ts); the admin scripts load the finished file
// as an <image>, so the map data never enter the JS bundle.
//
// Layers: sea (the outline of the projection), graticule every 30°, land (coastlines of land-50m), borders
// between countries (countries-50m, shared arcs only). Projection Equal Earth from site/src/map-projection.ts,
// the same formula the points use; latitudes south of MAP_SOUTH are cut off (clipPath), rings entirely south of
// it (Antarctica) are dropped. Coordinates are rounded to 0.1 of the 1000-wide viewBox (about 4 km at the
// equator) and repeated points dropped, which keeps the file small enough for the page.
import { feature, mesh } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';
import countries50m from 'world-atlas/countries-50m.json';
import land50m from 'world-atlas/land-50m.json';
import { MAP_HEIGHT, MAP_NORTH, MAP_SOUTH, MAP_WIDTH, projectLonLat } from './map-projection';

/** Colours of the layers: DESIGN.md dark surfaces (an SVG file cannot read CSS tokens). */
export const WORLD_COLORS = {
  sea: '#100f24',
  graticule: '#1d1b38',
  land: '#2a2650',
  coast: '#3d3870',
  border: '#565089',
} as const;
export const WORLD_WIDTH = MAP_WIDTH;
export const WORLD_HEIGHT = MAP_HEIGHT;

type Position = readonly number[];
type Line = readonly Position[];

const round = (value: number) => {
  const rounded = Math.round(value * 10) / 10;
  return rounded === 0 ? 0 : rounded;
};

/** x, y of a longitude and latitude in the viewBox, rounded to 0.1. */
export function project(lon: number, lat: number): [number, number] {
  const [x, y] = projectLonLat(lon, lat);
  return [round(x), round(y)];
}

/** Shortest form of a number in path data: «0.3» → «.3», «-0.3» → «-.3». */
function number(value: number): string {
  return String(value === 0 ? 0 : value).replace(/^(-?)0\./, '$1.');
}

/**
 * Path data of one line or ring: «M x y l dx dy …» (+ «Z» when closed), repeated points dropped; "" when too
 * few points stay (3 for a ring, 2 for a line). Steps in whole tenths, so no rounding error adds up.
 */
export function linePath(line: Line, closed: boolean): string {
  const points: Array<[number, number]> = [];
  for (const position of line) {
    const point = project(position[0], position[1]);
    const last = points[points.length - 1];
    if (last && last[0] === point[0] && last[1] === point[1]) continue;
    points.push(point);
  }
  if (closed && points.length > 1) {
    const [first, last] = [points[0], points[points.length - 1]];
    if (first[0] === last[0] && first[1] === last[1]) points.pop(); // Z closes the ring
  }
  if (points.length < (closed ? 3 : 2)) return '';
  const tenths = points.map(([x, y]) => [Math.round(x * 10), Math.round(y * 10)] as const);
  const steps: string[] = [];
  for (let i = 1; i < tenths.length; i += 1) {
    steps.push(`${number((tenths[i][0] - tenths[i - 1][0]) / 10)} ${number((tenths[i][1] - tenths[i - 1][1]) / 10)}`);
  }
  return `M${number(points[0][0])} ${number(points[0][1])}l${steps.join(' ')}${closed ? 'Z' : ''}`;
}

/** Points along a meridian (north to south) or a parallel (west to east), one per degree. */
function meridian(lon: number): Position[] {
  const line: Position[] = [];
  for (let lat = MAP_NORTH; lat > MAP_SOUTH; lat -= 1) line.push([lon, lat]);
  line.push([lon, MAP_SOUTH]);
  return line;
}
function parallel(lat: number): Position[] {
  const line: Position[] = [];
  for (let lon = -180; lon <= 180; lon += 1) line.push([lon, lat]);
  return line;
}

/** Outline of the map: west meridian down, south parallel, east meridian up, north parallel back. */
function outline(): Position[] {
  return [...meridian(-180), ...parallel(MAP_SOUTH), ...meridian(180).reverse(), ...parallel(MAP_NORTH).reverse()];
}

export interface Geometry {
  readonly type: string;
  readonly coordinates: unknown;
}

function polygonsOf(geometry: Geometry): Line[][] {
  if (geometry.type === 'Polygon') return [geometry.coordinates as Line[]];
  if (geometry.type === 'MultiPolygon') return geometry.coordinates as Line[][];
  return [];
}

/**
 * A line across the antimeridian (a step of more than 180° in longitude, e.g. Chukotka or Fiji) would draw a
 * stroke across the whole map. Such a line is unwrapped (longitudes made continuous, beyond ±180) and drawn
 * twice, once shifted by 360° to the other side; the clipPath of the outline cuts both copies at the edge.
 */
export function splitAtAntimeridian(line: Line): Line[] {
  let crosses = false;
  let offset = 0;
  const unwrapped: Position[] = [];
  for (let i = 0; i < line.length; i += 1) {
    if (i > 0) {
      const step = line[i][0] - line[i - 1][0];
      if (step > 180) {
        offset -= 360;
        crosses = true;
      } else if (step < -180) {
        offset += 360;
        crosses = true;
      }
    }
    unwrapped.push([line[i][0] + offset, line[i][1]]);
  }
  if (!crosses) return [line];
  const east = unwrapped.some((p) => p[0] > 180);
  const shift = east ? -360 : 360;
  return [unwrapped, unwrapped.map((p) => [p[0] + shift, p[1]])];
}

/** Rings of the land, without rings that lie entirely south of MAP_SOUTH (Antarctica). */
function landRings(geometries: readonly Geometry[]): Line[] {
  return geometries
    .flatMap(polygonsOf)
    .flat()
    .filter((ring) => ring.some((p) => p[1] > MAP_SOUTH))
    .flatMap(splitAtAntimeridian);
}

/** Lines of a LineString or MultiLineString, without lines entirely south of MAP_SOUTH. */
function linesOf(geometry: Geometry): Line[] {
  const all =
    geometry.type === 'LineString'
      ? [geometry.coordinates as Line]
      : geometry.type === 'MultiLineString'
        ? (geometry.coordinates as Line[])
        : [];
  return all.filter((line) => line.some((p) => p[1] > MAP_SOUTH)).flatMap(splitAtAntimeridian);
}

export interface WorldData {
  /** Land as (Multi)Polygon geometries. */
  readonly land: readonly Geometry[];
  /** Borders between two countries as one (Multi)LineString geometry. */
  readonly borders: Geometry;
}

/** Land and inner borders from the Natural Earth topologies of world-atlas. */
export function naturalEarth50m(): WorldData {
  const landTopo = land50m as unknown as Topology<{ land: GeometryCollection }>;
  const countriesTopo = countries50m as unknown as Topology<{ countries: GeometryCollection }>;
  const landObject = feature(landTopo, landTopo.objects.land) as unknown as
    | { type: 'FeatureCollection'; features: Array<{ geometry: Geometry | null }> }
    | { type: 'Feature'; geometry: Geometry | null };
  const land =
    landObject.type === 'FeatureCollection'
      ? landObject.features.flatMap((f) => (f.geometry ? [f.geometry] : []))
      : landObject.geometry
        ? [landObject.geometry]
        : [];
  const borders = mesh(countriesTopo, countriesTopo.objects.countries, (a, b) => a !== b) as unknown as Geometry;
  return { land, borders };
}

/**
 * The whole map as one SVG document: sea, graticule, land, borders, all clipped to the outline. Starts with
 * «<svg»; the only URL is the SVG namespace; no href, no src.
 */
export function worldSvg(data: WorldData = naturalEarth50m()): string {
  const frame = linePath(outline(), true);
  const graticule = [
    ...[-150, -120, -90, -60, -30, 0, 30, 60, 90, 120, 150].map((lon) => linePath(meridian(lon), false)),
    ...[-30, 0, 30, 60].map((lat) => linePath(parallel(lat), false)),
  ].join('');
  const land = landRings(data.land)
    .map((ring) => linePath(ring, true))
    .join('');
  const borders = linesOf(data.borders)
    .map((line) => linePath(line, false))
    .join('');
  const c = WORLD_COLORS;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WORLD_WIDTH} ${WORLD_HEIGHT}" width="${WORLD_WIDTH}" height="${WORLD_HEIGHT}">` +
    `<defs><clipPath id="m"><path d="${frame}"/></clipPath></defs>` +
    `<path fill="${c.sea}" d="${frame}"/>` +
    `<g clip-path="url(#m)" fill="none" stroke-linejoin="round" stroke-linecap="round">` +
    `<path stroke="${c.graticule}" stroke-width="0.6" d="${graticule}"/>` +
    `<path fill="${c.land}" fill-rule="evenodd" stroke="${c.coast}" stroke-width="0.35" d="${land}"/>` +
    `<path stroke="${c.border}" stroke-width="0.3" d="${borders}"/>` +
    `</g></svg>\n`
  );
}
