import { Grid, gridLatLon } from './grid';
import {
  directionOf,
  FACING_DEG,
  MIN_PATCH_HA,
  routeExposure,
  slideReaches,
  slopeAt
} from './exposure';

const SIZE = 256;
const CELL = 6.45;
const TAN40 = Math.tan((40 * Math.PI) / 180);

/** A z14 grid near Mount Si, heights from f(x, y) */
function makeGrid(f: (x: number, y: number) => number): Grid {
  const metres = new Float32Array(SIZE * SIZE);
  for (let y = 0; y < SIZE; y++)
    for (let x = 0; x < SIZE; x++) metres[y * SIZE + x] = f(x, y);
  return {
    zoom: 14,
    x0: 2659,
    y0: 5729,
    width: SIZE,
    height: SIZE,
    cellM: CELL,
    metres
  };
}

/** A route along cells, in the grid's middle of each */
const along = (grid: Grid, cells: [number, number][]) =>
  cells.map(([x, y]) => gridLatLon(grid, x + 0.5, y + 0.5));

const open = () => 0;
const forest = () => 80;

/** A 40° slope facing south above row 100, flat below it */
const valley = makeGrid((x, y) => (y < 100 ? (100 - y) * CELL * TAN40 : 0));

describe('slopeAt', () => {
  it('reads a plane', () => {
    const { slope, aspect } = slopeAt(valley, 50, 50);
    expect(slope).toBeCloseTo(40, 3);
    expect(aspect).toBeCloseTo(180, 3);
    const east = makeGrid((x) => (SIZE - x) * CELL * 0.5);
    expect(slopeAt(east, 50, 50).aspect).toBeCloseTo(90, 3);
    expect(slopeAt(east, 50, 50).slope).toBeCloseTo(26.57, 1);
    expect(slopeAt(valley, 50, 150).slope).toBe(0);
  });

  it('names the eight directions', () => {
    expect([0, 44, 91, 150, 180, 220, 290, 320].map(directionOf)).toEqual([
      'N',
      'NE',
      'E',
      'SE',
      'S',
      'SW',
      'W',
      'NW'
    ]);
  });
});

describe('slideReaches', () => {
  it('goes the way the slope faces', () => {
    expect(slideReaches(180, 0, -300, 200)).toBe(true);
    expect(slideReaches(180, 100, -300, 200)).toBe(true); // 18° off
    expect(slideReaches(0, 0, -300, 200)).toBe(false); // behind it
    const side = Math.tan(((FACING_DEG + 5) * Math.PI) / 180) * 300;
    expect(slideReaches(180, side, -300, 400)).toBe(false);
  });

  it('stops at the alpha angle', () => {
    expect(
      slideReaches(180, 0, -300, 300 * Math.tan((23 * Math.PI) / 180))
    ).toBe(true);
    expect(
      slideReaches(180, 0, -300, 300 * Math.tan((21 * Math.PI) / 180))
    ).toBe(false);
  });
});

describe('routeExposure', () => {
  const floor = along(valley, [
    [50, 150],
    [200, 150]
  ]);

  it('finds open slopes above a route', () => {
    const e = routeExposure(valley, open, floor);
    expect(e.exposedShare).toBe(1);
    expect(e.exposedMi).toBeCloseTo((150 * CELL) / 1609.344, 1);
    expect(e.crossesMi).toBe(0);
    expect(Object.keys(e.startHaByAspect)).toEqual(['S']);
    expect(e.startHa).toBeGreaterThan(10);
    // Slides reach the floor only from high enough up
    expect(e.startFt?.[0]).toBeGreaterThan(400);
  });

  it('leaves forested slopes out', () => {
    const e = routeExposure(valley, forest, floor);
    expect(e).toEqual({
      exposedMi: 0,
      exposedShare: 0,
      crossesMi: 0,
      startHa: 0,
      startHaByAspect: {}
    });
  });

  it('leaves out slopes facing away', () => {
    // The same slope, facing north, away from the floor south of it
    const ridge = makeGrid((x, y) =>
      y < 100 ? y * CELL * TAN40 : 100 * CELL * TAN40
    );
    expect(
      routeExposure(
        ridge,
        open,
        along(ridge, [
          [50, 150],
          [200, 150]
        ])
      ).exposedShare
    ).toBe(0);
  });

  it('counts a route across a start zone as crossing it', () => {
    const across = along(valley, [
      [120, 20],
      [120, 90]
    ]);
    const e = routeExposure(valley, open, across);
    expect(e.exposedShare).toBe(1);
    expect(e.crossesMi).toBeGreaterThan(0.25);
  });

  it('ignores open patches too small to make a path', () => {
    // Open only in a 4 × 4 gap in the trees
    const gap = (x: number, y: number) =>
      x >= 100 && x < 104 && y >= 60 && y < 64 ? 0 : 80;
    expect(16 * CELL * CELL).toBeLessThan(MIN_PATCH_HA * 10000);
    expect(routeExposure(valley, gap, floor).startHa).toBe(0);
  });

  it('copes with a route off the grid', () => {
    const away = [
      { lat: 10, lon: 10 },
      { lat: 10.001, lon: 10 }
    ];
    expect(routeExposure(valley, open, away).exposedShare).toBe(0);
  });
});
