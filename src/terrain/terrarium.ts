// Elevation from AWS Terrain Tiles (terrarium PNGs, open data; in the US from
// USGS 3DEP): elevation in metres = R × 256 + G + B / 256 − 32768. For the
// terrain job; web APIs only (DecompressionStream), like the rest of the
// shared core.

import { FT_PER_M, LatLon } from './geo';

const TILES = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium';
const SIZE = 256;

export interface Pixels {
  width: number;
  height: number;
  /** Bytes per pixel: 1 (grey), 3 (RGB) or 4 (RGBA) */
  bpp: number;
  data: Uint8Array;
}

const ascii = (bytes: Uint8Array) => String.fromCharCode(...bytes);

/** zlib data (a PNG's IDAT chunks) inflated */
async function inflate(parts: Uint8Array[]): Promise<Uint8Array> {
  const stream = new Blob(parts.map((p) => new Uint8Array(p)))
    .stream()
    .pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Decodes an 8-bit grey, RGB or RGBA PNG, without interlacing */
export async function decodePng(png: Uint8Array): Promise<Pixels> {
  if (ascii(png.subarray(1, 4)) !== 'PNG') throw new Error('Not a PNG');
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let width = 0;
  let height = 0;
  let bpp = 0;
  const idat: Uint8Array[] = [];
  for (let p = 8; p + 8 <= png.length;) {
    const len = view.getUint32(p);
    const type = ascii(png.subarray(p + 4, p + 8));
    const data = png.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') {
      width = view.getUint32(p + 8);
      height = view.getUint32(p + 12);
      const [depth, colour, , , interlace] = data.subarray(8, 13);
      if (depth !== 8 || ![0, 2, 6].includes(colour) || interlace) {
        throw new Error('Unsupported PNG');
      }
      bpp = { 0: 1, 2: 3, 6: 4 }[colour] as number;
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    p += 12 + len;
  }
  const raw = await inflate(idat);
  const stride = width * bpp;
  const out = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = y * (stride + 1) + 1;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[y * stride + x - bpp] : 0;
      const b = y ? out[(y - 1) * stride + x] : 0;
      const c = x >= bpp && y ? out[(y - 1) * stride + x - bpp] : 0;
      let v = raw[line + x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      out[y * stride + x] = v & 255;
    }
  }
  return { width, height, bpp, data: out };
}

/** The tile and the pixel in it for a point, at a zoom */
export function tilePixel(p: LatLon, zoom: number) {
  const n = 2 ** zoom;
  const rad = (p.lat * Math.PI) / 180;
  const fx = ((p.lon + 180) / 360) * n;
  const fy =
    ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n;
  const x = Math.floor(fx);
  const y = Math.floor(fy);
  return {
    tile: `${zoom}/${x}/${y}`,
    px: Math.min(SIZE - 1, Math.floor((fx - x) * SIZE)),
    py: Math.min(SIZE - 1, Math.floor((fy - y) * SIZE))
  };
}

export const metresAt = (t: Pixels, px: number, py: number): number => {
  const i = (py * t.width + px) * t.bpp;
  return t.data[i] * 256 + t.data[i + 1] + t.data[i + 2] / 256 - 32768;
};

export type FetchTile = (tile: string) => Promise<Uint8Array>;

export const fetchTile: FetchTile = async (tile) => {
  const res = await fetch(`${TILES}/${tile}.png`, {
    headers: { 'User-Agent': 'weather-app-terrain' },
    signal: AbortSignal.timeout(30000)
  });
  if (!res.ok) throw new Error(`Terrain tile ${tile}: ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
};

/** Elevation in feet at a point, from tiles at `zoom`, each fetched once */
export function terrainElevation(zoom: number, get: FetchTile = fetchTile) {
  const tiles = new Map<string, Promise<Pixels>>();
  return async (p: LatLon): Promise<number> => {
    const { tile, px, py } = tilePixel(p, zoom);
    let pixels = tiles.get(tile);
    if (!pixels) {
      pixels = get(tile).then(decodePng);
      tiles.set(tile, pixels);
      pixels.catch(() => tiles.delete(tile));
    }
    return metresAt(await pixels, px, py) * FT_PER_M;
  };
}
