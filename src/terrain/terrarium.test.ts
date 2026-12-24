import { deflateSync } from 'zlib';
import { decodePng, metresAt, terrainElevation, tilePixel } from './terrarium';

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const byte of buf) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** An RGB(A) PNG, row y written with filter y % 5 */
function png(
  width: number,
  rows: number[][],
  bpp = 3,
  ihdr?: Partial<Record<number, number>>
) {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(rows.length, 4);
  head[8] = 8;
  head[9] = bpp === 4 ? 6 : 2;
  Object.entries(ihdr || {}).forEach(
    ([i, v]) => (head[Number(i)] = v as number)
  );
  const stride = width * bpp;
  const lines = rows.map((row, y) => {
    const prev = y ? rows[y - 1] : new Array(stride).fill(0);
    const filter = y % 5;
    const out = row.map((v, x) => {
      const a = x >= bpp ? row[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      const p = a + b - c;
      const pred = [
        0,
        a,
        b,
        (a + b) >> 1,
        Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c)
          ? a
          : Math.abs(p - b) <= Math.abs(p - c)
            ? b
            : c
      ][filter];
      return (v - pred) & 255;
    });
    return Buffer.from([filter, ...out]);
  });
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', head),
      chunk('IDAT', deflateSync(Buffer.concat(lines))),
      chunk('IEND', Buffer.alloc(0))
    ])
  );
}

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
