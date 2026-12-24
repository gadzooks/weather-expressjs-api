// An elevation grid around a route, stitched from terrarium tiles (Web
// Mercator pixels, so cells are square and line up with the canopy export).

import { LatLon } from './geo';
import { decodePng, FetchTile, fetchTile, metresAt } from './terrarium';

const TILE = 256;
const EARTH_CIRCUMFERENCE_M = 40075016.686;
/** Web Mercator's half width, metres */
const HALF = EARTH_CIRCUMFERENCE_M / 2;
/** A route that needs more tiles than this is too big to work out */
export const MAX_TILES = 64;

/** loadGrid's refusal: the route is too big, which no retry will change */
export class RouteTooBig extends Error {}

export interface Grid {
  zoom: number;
  /** The top-left tile */
  x0: number;
  y0: number;
  width: number;
  height: number;
  /** Ground metres per cell, at the grid's middle */
  cellM: number;
  /** Elevation, metres, row by row */
  metres: Float32Array;
}

/** Fractional pixel position of a point in tiles at `zoom` */
export function worldPixel(p: LatLon, zoom: number) {
  const n = 2 ** zoom * TILE;
  const rad = (p.lat * Math.PI) / 180;
  return {
    x: ((p.lon + 180) / 360) * n,
    y: ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n
  };
}

/** Ground metres per cell at a latitude */
export const cellSizeM = (zoom: number, lat: number) =>
  (EARTH_CIRCUMFERENCE_M * Math.cos((lat * Math.PI) / 180)) /
  (2 ** zoom * TILE);

/** The point at a fractional cell position (gridPixel's inverse) */
export function gridLatLon(grid: Grid, x: number, y: number): LatLon {
  const n = 2 ** grid.zoom * TILE;
  const wx = grid.x0 * TILE + x;
  const wy = grid.y0 * TILE + y;
  const lat =
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * wy) / n))) * 180) / Math.PI;
  return { lat, lon: (wx / n) * 360 - 180 };
}

/** Fractional cell position of a point in the grid */
export function gridPixel(grid: Grid, p: LatLon) {
  const w = worldPixel(p, grid.zoom);
  return { x: w.x - grid.x0 * TILE, y: w.y - grid.y0 * TILE };
}

/** The grid's bounds in Web Mercator metres (EPSG:3857) */
export function mercatorBounds(grid: Grid) {
  const m = EARTH_CIRCUMFERENCE_M / (2 ** grid.zoom * TILE);
  return {
    xmin: grid.x0 * TILE * m - HALF,
    xmax: (grid.x0 * TILE + grid.width) * m - HALF,
    ymax: HALF - grid.y0 * TILE * m,
    ymin: HALF - (grid.y0 * TILE + grid.height) * m
  };
}

/** Tiles covering `points` and `marginM` around them, as one grid */
export async function loadGrid(
  points: LatLon[],
  marginM: number,
  zoom: number,
  get: FetchTile = fetchTile
): Promise<Grid> {
  const lat = points.reduce((s, p) => s + p.lat, 0) / points.length;
  const dLat = marginM / 111320;
  const dLon = marginM / (111320 * Math.cos((lat * Math.PI) / 180));
  const lats = points.map((p) => p.lat);
  const lons = points.map((p) => p.lon);
  const nw = worldPixel(
    { lat: Math.max(...lats) + dLat, lon: Math.min(...lons) - dLon },
    zoom
  );
  const se = worldPixel(
    { lat: Math.min(...lats) - dLat, lon: Math.max(...lons) + dLon },
    zoom
  );
  const x0 = Math.floor(nw.x / TILE);
  const y0 = Math.floor(nw.y / TILE);
  const cols = Math.floor(se.x / TILE) - x0 + 1;
  const rows = Math.floor(se.y / TILE) - y0 + 1;
  if (cols * rows > MAX_TILES)
    throw new RouteTooBig(`Route needs ${cols * rows} tiles`);

  const width = cols * TILE;
  const height = rows * TILE;
  const metres = new Float32Array(width * height);
  const jobs: Promise<void>[] = [];
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < rows; r++) {
      jobs.push(
        get(`${zoom}/${x0 + c}/${y0 + r}`)
          .then(decodePng)
          .then((img) => {
            for (let y = 0; y < TILE; y++) {
              for (let x = 0; x < TILE; x++) {
                metres[(r * TILE + y) * width + c * TILE + x] = metresAt(
                  img,
                  x,
                  y
                );
              }
            }
          })
      );
    }
  }
  await Promise.all(jobs);
  return { zoom, x0, y0, width, height, cellM: cellSizeM(zoom, lat), metres };
}
