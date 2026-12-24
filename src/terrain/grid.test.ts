import { png } from './__fixtures__/png';
import {
  cellSizeM,
  gridLatLon,
  gridPixel,
  loadGrid,
  mercatorBounds,
  MAX_TILES,
  RouteTooBig
} from './grid';

/** A terrarium tile of one height (metres) */
const flatTile = (m: number) => {
  const v = m + 32768;
  const row = Array.from(
    { length: 256 * 3 },
    (_, i) => [v >> 8, v & 255, 0][i % 3]
  );
  return png(
    256,
    Array.from({ length: 256 }, () => row)
  );
};

describe('loadGrid', () => {
  // Two tiles side by side at z14 (Mount Si)
  const points = [
    { lat: 47.488, lon: -121.723 },
    { lat: 47.489, lon: -121.7 }
  ];

  it('stitches the tiles around the points, with a margin', async () => {
    const heights: Record<string, number> = {};
    const get = jest.fn(async (t: string) => {
      const [, x, y] = t.split('/').map(Number);
      heights[t] = (x % 10) * 100 + (y % 10);
      return flatTile(heights[t]);
    });
    const grid = await loadGrid(points, 100, 14, get);
    expect(get).toHaveBeenCalledTimes((grid.width / 256) * (grid.height / 256));
    expect(grid.width / 256).toBeGreaterThanOrEqual(2);
    // Each tile's cells hold its own height
    for (const t of Object.keys(heights)) {
      const [, x, y] = t.split('/').map(Number);
      const cx = (x - grid.x0) * 256 + 100;
      const cy = (y - grid.y0) * 256 + 50;
      expect(grid.metres[cy * grid.width + cx]).toBe(heights[t]);
    }
    expect(grid.cellM).toBeCloseTo(cellSizeM(14, 47.4885), 6);
    expect(grid.cellM).toBeCloseTo(6.45, 1);
  });

  it('refuses a route too big to work out', async () => {
    const far = [points[0], { lat: 47.6, lon: -121.4 }];
    const get = jest.fn(async () => flatTile(0));
    await expect(loadGrid(far, 1500, 14, get)).rejects.toThrow(RouteTooBig);
    expect(get).not.toHaveBeenCalled();
    expect(MAX_TILES).toBe(64);
  });
});

describe('grid positions', () => {
  const grid = {
    zoom: 14,
    x0: 2659,
    y0: 5729,
    width: 512,
    height: 256,
    cellM: 6.45,
    metres: new Float32Array(0)
  };

  it('finds points and their positions both ways', () => {
    const p = gridLatLon(grid, 300.5, 120.25);
    const back = gridPixel(grid, p);
    expect(back.x).toBeCloseTo(300.5, 6);
    expect(back.y).toBeCloseTo(120.25, 6);
  });

  it('gives the bounds in Web Mercator metres', () => {
    const b = mercatorBounds(grid);
    const m = 40075016.686 / (2 ** 14 * 256);
    expect(b.xmax - b.xmin).toBeCloseTo(512 * m, 3);
    expect(b.ymax - b.ymin).toBeCloseTo(256 * m, 3);
    expect(b.xmin).toBeCloseTo(2659 * 256 * m - 40075016.686 / 2, 3);
  });
});
