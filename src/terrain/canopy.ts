// Tree canopy cover (percent of the ground under tree crowns, 30 m), from
// the USDA Forest Service's TCC data (NLCD version), served by the federal
// GeoPlatform's image service. Forest holds snow in place: an avalanche
// rarely starts in dense trees.

import { Grid, mercatorBounds } from './grid';
import { decodePng } from './terrarium';

const SERVICE = [
  'https://imagery.geoplatform.gov/iipp/rest/services',
  'Vegetation',
  'USFS_EDW_NLCD_TCC_CONUS',
  'ImageServer'
].join('/');
const HEADERS = { 'User-Agent': 'weather-app-terrain' };
/** Grid cells per canopy pixel: z14 cells are ~6.5 m, canopy is 30 m */
export const CANOPY_FACTOR = 4;

/** Canopy percent at a grid cell (0–100; no data counts as open) */
export type CanopyAt = (x: number, y: number) => number;

async function getOk(
  url: string,
  fetchImpl: typeof fetch,
  tries = 3
): Promise<Response> {
  let last = '';
  for (let i = 0; i < tries; i++) {
    if (i) await new Promise((r) => setTimeout(r, 5000 * i));
    try {
      const res = await fetchImpl(url, {
        headers: HEADERS,
        signal: AbortSignal.timeout(60000)
      });
      if (res.ok) return res;
      last = `HTTP ${res.status}`;
    } catch (err) {
      last = String(err);
    }
  }
  throw new Error(`Canopy service failed: ${last}`);
}

/** The newest year the service has */
export async function latestCanopyYear(
  fetchImpl: typeof fetch = fetch
): Promise<number> {
  const query = new URLSearchParams({
    where: '1=1',
    outFields: 'beginyear',
    returnGeometry: 'false',
    orderByFields: 'beginyear DESC',
    resultRecordCount: '1',
    f: 'json'
  });
  const res = await getOk(`${SERVICE}/query?${query}`, fetchImpl);
  const year = (
    (await res.json()) as {
      features?: { attributes?: { beginyear?: number } }[];
    }
  ).features?.[0]?.attributes?.beginyear;
  if (!year) throw new Error('Canopy service: no years');
  return year;
}

/** The canopy over the grid, one pixel per CANOPY_FACTOR × CANOPY_FACTOR cells */
export async function fetchCanopy(
  grid: Grid,
  year: number,
  fetchImpl: typeof fetch = fetch
): Promise<CanopyAt> {
  const b = mercatorBounds(grid);
  const width = grid.width / CANOPY_FACTOR;
  const height = grid.height / CANOPY_FACTOR;
  const query = new URLSearchParams({
    bbox: [b.xmin, b.ymin, b.xmax, b.ymax].join(','),
    bboxSR: '3857',
    imageSR: '3857',
    size: `${width},${height}`,
    format: 'png',
    pixelType: 'U8',
    interpolation: 'RSP_NearestNeighbor',
    mosaicRule: JSON.stringify({ where: `beginyear=${year}` }),
    renderingRule: JSON.stringify({ rasterFunction: 'None' }),
    f: 'image'
  });
  const res = await getOk(`${SERVICE}/exportImage?${query}`, fetchImpl);
  const img = await decodePng(new Uint8Array(await res.arrayBuffer()));
  if (img.width !== width || img.height !== height || img.bpp !== 1) {
    throw new Error(
      `Canopy image ${img.width}×${img.height}×${img.bpp}, not ${width}×${height}×1`
    );
  }
  return (x, y) => {
    const v =
      img.data[
        Math.floor(y / CANOPY_FACTOR) * width + Math.floor(x / CANOPY_FACTOR)
      ];
    return v > 100 ? 0 : v; // 254, 255: no data
  };
}
