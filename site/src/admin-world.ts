// World map of the admin page /admin/windsports/ (Story 6.3, E06-REQ-44, E06-REQ-45): one SVG file built
// from the border data bundled in @rapideditor/country-coder (the same data the usage-figures job uses for
// countries), served as /admin/windsports-world.svg from the own domain. No tile service, no request to
// another host. Only the build imports this module (site/src/pages/admin/windsports-world.svg.ts); the
// admin scripts load the finished file as an <image>, so the border data never enter the JS bundle.
//
// Projection: equirectangular, x = lon + 180, y = 90 - lat, viewBox 0 0 360 180; the points of the admin
// page use the same formula. Coordinates are rounded to 0.1 degrees and repeated points dropped, which
// keeps the file small (about 130 KB with relative path steps) and is far finer than the map is ever shown.
import { borders } from '@rapideditor/country-coder';

/** Fill and outline of the land: DESIGN.md surface-overlay and line (an SVG file cannot read CSS tokens). */
export const WORLD_FILL = '#201d3a';
export const WORLD_STROKE = '#2b2747';
export const WORLD_WIDTH = 360;
export const WORLD_HEIGHT = 180;

type Position = readonly number[];
type Ring = readonly Position[];
interface BorderFeature {
  readonly geometry: { readonly type: string; readonly coordinates: unknown } | null;
}

const round = (value: number) => {
  const rounded = Math.round(value * 10) / 10;
  return rounded === 0 ? 0 : rounded;
};

/** x, y of a longitude and latitude in the viewBox 0 0 360 180, rounded to 0.1. */
export function project(lon: number, lat: number): [number, number] {
  return [round(lon + 180), round(90 - lat)];
}

/** Path data of one ring: «M x y x y … Z», repeated points dropped; "" when fewer than 3 points stay. */
function ringPath(ring: Ring): string {
  const points: Array<[number, number]> = [];
  for (const position of ring) {
    const point = project(position[0], position[1]);
    const last = points[points.length - 1];
    if (last && last[0] === point[0] && last[1] === point[1]) continue;
    points.push(point);
  }
  if (points.length > 1) {
    const [first, last] = [points[0], points[points.length - 1]];
    if (first[0] === last[0] && first[1] === last[1]) points.pop(); // Z closes the ring
  }
  if (points.length < 3) return '';
  // First point absolute, then relative steps (implicit lineto after «l»): small numbers, a smaller file.
  // The steps are computed in whole tenths, so no floating-point error adds up along the ring.
  const tenths = points.map(([x, y]) => [Math.round(x * 10), Math.round(y * 10)] as const);
  const steps: string[] = [];
  for (let i = 1; i < tenths.length; i += 1) {
    steps.push(`${number((tenths[i][0] - tenths[i - 1][0]) / 10)} ${number((tenths[i][1] - tenths[i - 1][1]) / 10)}`);
  }
  return `M${number(points[0][0])} ${number(points[0][1])}l${steps.join(' ')}Z`;
}

/** Shortest form of a number in path data: «0.3» → «.3», «-0.3» → «-.3». */
function number(value: number): string {
  return String(value === 0 ? 0 : value).replace(/^(-?)0\./, '$1.');
}

/** Polygons of a feature with geometry (Polygon or MultiPolygon); none without. */
function polygonsOf(feature: BorderFeature): Ring[][] {
  const geometry = feature.geometry;
  if (!geometry) return [];
  if (geometry.type === 'Polygon') return [geometry.coordinates as Ring[]];
  if (geometry.type === 'MultiPolygon') return geometry.coordinates as Ring[][];
  return [];
}

/**
 * The whole map as one SVG document: one <path> with the land of every feature that has a geometry,
 * filled WORLD_FILL with the outline WORLD_STROKE. Starts with «<svg»; the only URL is the SVG namespace.
 */
export function worldSvg(features: readonly BorderFeature[] = borders.features as readonly BorderFeature[]): string {
  const parts: string[] = [];
  for (const feature of features) {
    for (const polygon of polygonsOf(feature)) {
      for (const ring of polygon) {
        const d = ringPath(ring);
        if (d) parts.push(d);
      }
    }
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WORLD_WIDTH} ${WORLD_HEIGHT}" width="${WORLD_WIDTH}" height="${WORLD_HEIGHT}">` +
    `<path fill="${WORLD_FILL}" fill-rule="evenodd" stroke="${WORLD_STROKE}" stroke-width="0.2" stroke-linejoin="round" d="${parts.join('')}"/>` +
    `</svg>\n`
  );
}
