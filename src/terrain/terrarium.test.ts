import { png } from './__fixtures__/png';
import { decodePng, metresAt, terrainElevation, tilePixel } from './terrarium';

describe('decodePng', () => {
  const rows = Array.from({ length: 6 }, (_, y) =>
    Array.from(
      { length: 9 },
      (_, x) => (x * 37 + y * 91 + ((x * y) % 7) * 13) & 255
    )
  );

  it('undoes every row filter', async () => {
    const img = await decodePng(png(3, rows));
    expect([img.width, img.height, img.bpp]).toEqual([3, 6, 3]);
    expect(Array.from(img.data)).toEqual(rows.flat());
  });

  it('reads RGBA', async () => {
    const rgba = rows.map((r) => r.slice(0, 8));
    const img = await decodePng(png(2, rgba, 4));
    expect(img.bpp).toBe(4);
    expect(Array.from(img.data)).toEqual(rgba.flat());
  });

  it('reads grey', async () => {
    const grey = rows.map((r) => r.slice(0, 4));
    const img = await decodePng(png(4, grey, 1));
    expect(img.bpp).toBe(1);
    expect(Array.from(img.data)).toEqual(grey.flat());
  });

  it('refuses what it cannot read', async () => {
    await expect(decodePng(new Uint8Array([1, 2, 3, 4]))).rejects.toThrow(
      'Not a PNG'
    );
    await expect(decodePng(png(3, rows, 3, { 8: 16 }))).rejects.toThrow(
      'Unsupported'
    );
    await expect(decodePng(png(3, rows, 3, { 12: 1 }))).rejects.toThrow(
      'Unsupported'
    );
  });
});

describe('elevation', () => {
  it('finds the tile and pixel for a point', () => {
    // Mount Si's summit area, z12: x 663.06, y 1432.49 in tiles
    expect(tilePixel({ lat: 47.488, lon: -121.723 }, 12)).toEqual({
      tile: '12/663/1432',
      px: 16,
      py: 125
    });
  });

  it('decodes terrarium heights', () => {
    // 1200 m = 33968 = 132 × 256 + 176
    const img = {
      width: 1,
      height: 1,
      bpp: 3,
      data: new Uint8Array([132, 176, 128])
    };
    expect(metresAt(img, 0, 0)).toBe(1200.5);
  });

  it('fetches each tile once, and again after a failure', async () => {
    const tile = png(256, [
      Array.from({ length: 256 * 3 }, (_, i) => [132, 176, 0][i % 3])
    ]);
    const get = jest
      .fn()
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValue(tile);
    const elevation = terrainElevation(0, get);
    // z0 is one tile; this point is on its first row
    const p = { lat: 85, lon: 0 };
    await expect(elevation(p)).rejects.toThrow('down');
    expect(Math.round(await elevation(p))).toBe(3937);
    await elevation({ lat: 85, lon: 10 });
    expect(get).toHaveBeenCalledTimes(2);
    expect(get).toHaveBeenLastCalledWith('0/0/0');
  });
});
