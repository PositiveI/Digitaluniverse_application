// Projection of the Windsports map (admin page /admin/windsports/): Equal Earth (Šavrič, Patterson, Jenny
// 2018), an equal-area world projection with straight parallels. One formula for the map file
// (site/src/admin-world.ts, at build time) and the points (site/src/admin.ts, in the browser), so both always
// match. Pure arithmetic, no data: safe to bundle.
//
// The map shows latitudes from MAP_SOUTH to MAP_NORTH (no Antarctica, no polar sea without spots); x runs
// from 0 to MAP_WIDTH, y from 0 (MAP_NORTH) to MAP_HEIGHT (MAP_SOUTH).

const A1 = 1.340264;
const A2 = -0.081106;
const A3 = 0.000893;
const A4 = 0.003796;
const M = Math.sqrt(3) / 2;
const RAD = Math.PI / 180;

/** Raw Equal Earth projection of radians, x in about ±2.71, y in about ±1.32 (north positive). */
function equalEarthRaw(lambda: number, phi: number): [number, number] {
  const theta = Math.asin(M * Math.sin(phi));
  const t2 = theta * theta;
  const t6 = t2 * t2 * t2;
  const x = (lambda * Math.cos(theta)) / (M * (A1 + 3 * A2 * t2 + t6 * (7 * A3 + 9 * A4 * t2)));
  const y = theta * (A1 + A2 * t2 + t6 * (A3 + A4 * t2));
  return [x, y];
}

export const MAP_NORTH = 84;
export const MAP_SOUTH = -58;
export const MAP_WIDTH = 1000;

const X_MAX = equalEarthRaw(Math.PI, 0)[0];
const SCALE = MAP_WIDTH / (2 * X_MAX);
const Y_TOP = equalEarthRaw(0, MAP_NORTH * RAD)[1];
const Y_BOTTOM = equalEarthRaw(0, MAP_SOUTH * RAD)[1];

/** Height of the map for MAP_WIDTH, from MAP_NORTH to MAP_SOUTH. */
export const MAP_HEIGHT = Math.round((Y_TOP - Y_BOTTOM) * SCALE * 10) / 10;

/** x, y of a longitude and latitude in degrees in the viewBox 0 0 MAP_WIDTH MAP_HEIGHT (not rounded). */
export function projectLonLat(lon: number, lat: number): [number, number] {
  const [x, y] = equalEarthRaw(lon * RAD, lat * RAD);
  return [MAP_WIDTH / 2 + x * SCALE, (Y_TOP - y) * SCALE];
}

export interface MapRegion {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Box of the viewBox that holds a lon/lat rectangle, widened to the aspect ratio of the whole map. */
export function regionOf(west: number, south: number, east: number, north: number): MapRegion {
  const corners = [
    projectLonLat(west, south),
    projectLonLat(west, north),
    projectLonLat(east, south),
    projectLonLat(east, north),
    projectLonLat((west + east) / 2, north),
    projectLonLat((west + east) / 2, south),
  ];
  const xs = corners.map((c) => c[0]);
  const ys = corners.map((c) => c[1]);
  let x = Math.min(...xs);
  let y = Math.min(...ys);
  let width = Math.max(...xs) - x;
  let height = Math.max(...ys) - y;
  const ratio = MAP_WIDTH / MAP_HEIGHT;
  if (width / height < ratio) {
    const wider = height * ratio;
    x -= (wider - width) / 2;
    width = wider;
  } else {
    const taller = width / ratio;
    y -= (taller - height) / 2;
    height = taller;
  }
  const r = (v: number) => Math.round(v * 10) / 10;
  return { x: r(x), y: r(y), width: r(width), height: r(height) };
}

/** Preset views of the map: the whole map and Europe with the Mediterranean and the Canaries. */
export const MAP_REGIONS = {
  world: { x: 0, y: 0, width: MAP_WIDTH, height: MAP_HEIGHT },
  europe: regionOf(-19, 27, 35, 62),
} as const satisfies Record<string, MapRegion>;
