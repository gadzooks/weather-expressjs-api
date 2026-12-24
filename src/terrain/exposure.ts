// Which open, steep slopes could send an avalanche onto a route, and which
// way they face (weather-react docs/AVALANCHE-TERRAIN-PLAN.md, T3).
//
// - Start zone: a patch of touching cells 30–55° steep (where avalanches
//   start) with under OPEN_CANOPY % tree cover, at least
//   MIN_PATCH_HA big. Dense forest holds snow in place; a lone steep cell (a
//   rock band, a gap in the trees) makes no path.
// - Reach: a slide from it can reach a point of the route that is downhill
//   in the direction the slope faces (within FACING_DEG), seen from the
//   start zone at least ALPHA_DEG below the horizontal (the "alpha angle":
//   avalanches rarely run out past a line that shallow), and within the
//   patch's reach: bigger start zones make bigger slides that run further
//   (REACH_PER_SQRT_M × √area, up to MAX_REACH_M).
// - The route crosses a start zone where its own cell is one.
//
// A model, not a survey: it misses small terrain traps, gullies narrower
// than a cell (~6.5 m) and wind loading, and can't see cornices. The
// numbers rank routes; they never make one safe.

import { distanceM, FT_PER_M, LatLon, M_PER_MI } from './geo';
import { CanopyAt } from './canopy';
import { Grid, gridPixel } from './grid';

/**
 * Slab avalanches start on 30–45° slopes; steeper faces shed snow often and
 * feed the paths below (Big Four's ice caves). Over 55° is cliff.
 */
export const START_SLOPE_DEG: [number, number] = [30, 55];
/** Canopy cover (%) below which a slope counts as open */
export const OPEN_CANOPY = 30;
/** Smaller open steep patches are left out */
export const MIN_PATCH_HA = 0.2;
export const ALPHA_DEG = 22;
/** Furthest a slide is followed, horizontally */
export const MAX_REACH_M = 1500;
/** Reach per √(start zone area in m²): 0.2 ha → 180 m, 1 ha → 400 m, 14 ha → 1.5 km */
export const REACH_PER_SQRT_M = 4;
/** How far off a slope's fall line the route may be and still be reached */
export const FACING_DEG = 60;
/** Route points every this many metres */
const STEP_M = 20;

export const DIRECTIONS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
export type Direction = (typeof DIRECTIONS)[number];

export interface Exposure {
  /** Route length a slide from an open start zone could reach, one way */
  exposedMi: number;
  /** exposedMi over the route's length, 0–1 */
  exposedShare: number;
  /** Route length across open start zones themselves */
  crossesMi: number;
  /** Open start zones that reach the route: hectares, total and by the way they face */
  startHa: number;
  startHaByAspect: Partial<Record<Direction, number>>;
  /** Their elevation range, feet */
  startFt?: [number, number];
}

const RAD = Math.PI / 180;

/** Slope (degrees) and downslope azimuth (degrees from north) at a cell (Horn) */
export function slopeAt(grid: Grid, x: number, y: number) {
  const w = grid.width;
  const e = (dx: number, dy: number) => grid.metres[(y + dy) * w + x + dx];
  const east =
    (e(1, -1) + 2 * e(1, 0) + e(1, 1) - (e(-1, -1) + 2 * e(-1, 0) + e(-1, 1))) /
    (8 * grid.cellM);
  const north =
    (e(-1, -1) + 2 * e(0, -1) + e(1, -1) - (e(-1, 1) + 2 * e(0, 1) + e(1, 1))) /
    (8 * grid.cellM);
  return {
    slope: Math.atan(Math.hypot(east, north)) / RAD,
    aspect: (Math.atan2(-east, -north) / RAD + 360) % 360
  };
}

const TAN_ALPHA = Math.tan(ALPHA_DEG * RAD);

/**
 * Whether a slide from a start cell facing `aspect` reaches a point `east`
 * and `north` metres away and `dropM` lower: in the way it faces, and above
 * the alpha angle. (Distance is checked by the caller.)
 */
export function slideReaches(
  aspect: number,
  east: number,
  north: number,
  dropM: number
): boolean {
  if (dropM < TAN_ALPHA * Math.hypot(east, north)) return false;
  const bearing = (Math.atan2(east, north) / RAD + 360) % 360;
  return Math.abs(((bearing - aspect + 540) % 360) - 180) <= FACING_DEG;
}

export const directionOf = (aspect: number): Direction =>
  DIRECTIONS[Math.round(aspect / 45) % 8];

/** The route every STEP_M, with each point's share of the length */
function densify(route: LatLon[]) {
  const points: { p: LatLon; m: number }[] = [];
  for (let i = 1; i < route.length; i++) {
    const [a, b] = [route[i - 1], route[i]];
    const d = distanceM(a, b);
    const n = Math.max(1, Math.ceil(d / STEP_M));
    for (let k = 0; k < n; k++) {
      points.push({
        p: {
          lat: a.lat + ((b.lat - a.lat) * k) / n,
          lon: a.lon + ((b.lon - a.lon) * k) / n
        },
        m: d / n
      });
    }
  }
  return points;
}

export function routeExposure(
  grid: Grid,
  canopyAt: CanopyAt,
  route: LatLon[]
): Exposure {
  const { width, height, cellM } = grid;
  const pts = densify(route).flatMap(({ p, m }) => {
    const g = gridPixel(grid, p);
    const x = Math.floor(g.x);
    const y = Math.floor(g.y);
    if (x < 1 || y < 1 || x >= width - 1 || y >= height - 1) return [];
    return [{ x, y, z: grid.metres[y * width + x], m }];
  });
  const totalM = pts.reduce((s, p) => s + p.m, 0);
  if (!pts.length) {
    return {
      exposedMi: 0,
      exposedShare: 0,
      crossesMi: 0,
      startHa: 0,
      startHaByAspect: {}
    };
  }
  const exposed = new Uint8Array(pts.length);
  const reachCells = MAX_REACH_M / cellM;
  const isStart = (slope: number, x: number, y: number) =>
    slope >= START_SLOPE_DEG[0] &&
    slope <= START_SLOPE_DEG[1] &&
    canopyAt(x, y) < OPEN_CANOPY;

  // Steep open cells around the route
  const x0 = Math.max(
    1,
    Math.floor(Math.min(...pts.map((p) => p.x)) - reachCells)
  );
  const x1 = Math.min(
    width - 2,
    Math.ceil(Math.max(...pts.map((p) => p.x)) + reachCells)
  );
  const y0 = Math.max(
    1,
    Math.floor(Math.min(...pts.map((p) => p.y)) - reachCells)
  );
  const y1 = Math.min(
    height - 2,
    Math.ceil(Math.max(...pts.map((p) => p.y)) + reachCells)
  );
  const bw = x1 - x0 + 1;
  const bh = y1 - y0 + 1;
  const aspects = new Float32Array(bw * bh).fill(-1); // -1: not a start cell
  const reachOf = new Float32Array(bw * bh); // in cells, by the cell's patch
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const { slope, aspect } = slopeAt(grid, x, y);
      if (isStart(slope, x, y)) aspects[(y - y0) * bw + (x - x0)] = aspect;
    }
  }

  // Keep patches of at least MIN_PATCH_HA (8-connected)
  const minCells = (MIN_PATCH_HA * 10000) / (cellM * cellM);
  const seen = new Uint8Array(bw * bh);
  for (let i = 0; i < aspects.length; i++) {
    if (aspects[i] < 0 || seen[i]) continue;
    const patch = [i];
    seen[i] = 1;
    for (let k = 0; k < patch.length; k++) {
      const cx = patch[k] % bw;
      const cy = (patch[k] - cx) / bw;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = cx + dx;
          const ny = cy + dy;
          const n = ny * bw + nx;
          if (
            nx < 0 ||
            ny < 0 ||
            nx >= bw ||
            ny >= bh ||
            seen[n] ||
            aspects[n] < 0
          )
            continue;
          seen[n] = 1;
          patch.push(n);
        }
      }
    }
    if (patch.length < minCells) for (const c of patch) aspects[c] = -1;
    else {
      const reachM = Math.min(
        MAX_REACH_M,
        REACH_PER_SQRT_M * Math.sqrt(patch.length) * cellM
      );
      for (const c of patch) reachOf[c] = reachM / cellM;
    }
  }
  const startAspect = (x: number, y: number) =>
    x < x0 || y < y0 || x > x1 || y > y1
      ? -1
      : aspects[(y - y0) * bw + (x - x0)];

  // The route's own cells
  let crossesM = 0;
  pts.forEach((pt, i) => {
    if (startAspect(pt.x, pt.y) >= 0) {
      exposed[i] = 1;
      crossesM += pt.m;
    }
  });

  // Each start cell, and the route points a slide from it can reach
  const byAspect: Partial<Record<Direction, number>> = {};
  let starts = 0;
  let lowM = Infinity;
  let highM = -Infinity;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const aspect = startAspect(x, y);
      if (aspect < 0) continue;
      const reach = reachOf[(y - y0) * bw + (x - x0)];
      const z = grid.metres[y * width + x];
      let reaches = false;
      for (let i = 0; i < pts.length; i++) {
        const pt = pts[i];
        const dx = pt.x - x;
        const dy = pt.y - y;
        const cells = Math.hypot(dx, dy);
        if (cells > reach) continue;
        if (cells < 1.5) {
          reaches = true; // the route is in it
          exposed[i] = 1;
          continue;
        }
        if (!slideReaches(aspect, dx * cellM, -dy * cellM, z - pt.z)) continue;
        reaches = true;
        exposed[i] = 1;
      }
      if (!reaches) continue;
      starts += 1;
      const dir = directionOf(aspect);
      byAspect[dir] = (byAspect[dir] || 0) + 1;
      lowM = Math.min(lowM, z);
      highM = Math.max(highM, z);
    }
  }

  const ha = (cells: number) => Math.round((cells * cellM * cellM) / 1000) / 10;
  const exposedM = pts.reduce((s, p, i) => s + (exposed[i] ? p.m : 0), 0);
  const startHaByAspect: Partial<Record<Direction, number>> = {};
  for (const d of DIRECTIONS)
    if (byAspect[d]) startHaByAspect[d] = ha(byAspect[d] as number);
  return {
    exposedMi: Math.round((exposedM / M_PER_MI) * 100) / 100,
    exposedShare: totalM ? Math.round((exposedM / totalM) * 100) / 100 : 0,
    crossesMi: Math.round((crossesM / M_PER_MI) * 100) / 100,
    startHa: ha(starts),
    startHaByAspect,
    ...(starts && {
      startFt: [Math.round(lowM * FT_PER_M), Math.round(highM * FT_PER_M)] as [
        number,
        number
      ]
    })
  };
}
