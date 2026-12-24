import { png } from './__fixtures__/png';
import { CANOPY_FACTOR, fetchCanopy, latestCanopyYear } from './canopy';
import { Grid, mercatorBounds } from './grid';

const grid: Grid = {
  zoom: 14,
  x0: 2659,
  y0: 5729,
  width: 256,
  height: 256,
  cellM: 6.45,
  metres: new Float32Array(256 * 256)
};
const size = 256 / CANOPY_FACTOR;
const ok = (body: Uint8Array | object) =>
  ({
    ok: true,
    json: async () => body,
    arrayBuffer: async () => (body as Uint8Array).slice().buffer
  }) as unknown as Response;

describe('fetchCanopy', () => {
  // Canopy % = column, except 254 (no data) in the last column
  const image = png(
    size,
    Array.from({ length: size }, () =>
      Array.from({ length: size }, (_, x) => (x === size - 1 ? 254 : x))
    ),
    1
  );

  it("asks for the grid's area at 30 m, and reads percent per cell", async () => {
    const fetchImpl = jest.fn(async () => ok(image));
    const canopyAt = await fetchCanopy(
      grid,
      2025,
      fetchImpl as unknown as typeof fetch
    );
    const url = new URL((fetchImpl.mock.calls[0] as unknown as [string])[0]);
    expect(url.pathname).toMatch(
      /USFS_EDW_NLCD_TCC_CONUS\/ImageServer\/exportImage$/
    );
    const b = mercatorBounds(grid);
    expect(url.searchParams.get('bbox')).toBe(
      [b.xmin, b.ymin, b.xmax, b.ymax].join(',')
    );
    expect(url.searchParams.get('size')).toBe(`${size},${size}`);
    expect(url.searchParams.get('mosaicRule')).toBe(
      '{"where":"beginyear=2025"}'
    );
    expect(canopyAt(0, 0)).toBe(0);
    expect(canopyAt(4 * 10 + 3, 200)).toBe(10);
    expect(canopyAt(255, 0)).toBe(0); // no data counts as open
  });

  it('refuses an image of the wrong size', async () => {
    const small = png(4, [[1, 2, 3, 4]], 1);
    const fetchImpl = jest.fn(async () => ok(small));
    await expect(
      fetchCanopy(grid, 2025, fetchImpl as unknown as typeof fetch)
    ).rejects.toThrow('not 64×64×1');
  });

  it('gives up after three tries', async () => {
    jest.useFakeTimers();
    const fetchImpl = jest.fn(
      async () => ({ ok: false, status: 503 }) as Response
    );
    const done = expect(fetchCanopy(grid, 2025, fetchImpl)).rejects.toThrow(
      'Canopy service failed: HTTP 503'
    );
    await jest.advanceTimersByTimeAsync(20000);
    await done;
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    jest.useRealTimers();
  });
});

describe('latestCanopyYear', () => {
  it('asks for the newest year', async () => {
    const fetchImpl = jest.fn(async () =>
      ok({ features: [{ attributes: { beginyear: 2025 } }] })
    );
    expect(await latestCanopyYear(fetchImpl as unknown as typeof fetch)).toBe(
      2025
    );
    const url = new URL((fetchImpl.mock.calls[0] as unknown as [string])[0]);
    expect(url.searchParams.get('orderByFields')).toBe('beginyear DESC');
  });

  it('fails without one', async () => {
    const fetchImpl = jest.fn(async () => ok({ features: [] }));
    await expect(
      latestCanopyYear(fetchImpl as unknown as typeof fetch)
    ).rejects.toThrow('no years');
  });
});
