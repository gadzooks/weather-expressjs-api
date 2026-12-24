// Builds PNGs for the terrain tests (Node's zlib: tests only).

import { deflateSync } from 'zlib';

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

/** A grey, RGB or RGBA PNG (bpp 1, 3, 4), row y written with filter y % 5 */
export function png(
  width: number,
  rows: number[][],
  bpp = 3,
  ihdr?: Partial<Record<number, number>>
) {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(rows.length, 4);
  head[8] = 8;
  head[9] = { 1: 0, 3: 2, 4: 6 }[bpp] as number;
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
