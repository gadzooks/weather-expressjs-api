// Prototype: which steep slopes (30–50°) are on or above a trail, by aspect
// and elevation. Trail from OSM (Overpass), elevation from AWS Terrain Tiles
// (terrarium, z14, public domain USGS 3DEP in the US).
// node exposure.mjs "<OSM trail name regex>" <lat> <lon> [radiusM]
import zlib from 'node:zlib';

const [, , NAME, LAT, LON, RADIUS = '6000'] = process.argv;
const Z = 14;
const BUFFER_M = 250; // how far from the trail a slope can be and still matter
const UA = { 'User-Agent': 'weather-app-terrain-prototype' };

// --- trail geometry ---
const q = `[out:json][timeout:60];way(around:${RADIUS},${LAT},${LON})["highway"~"path|footway|track"]["name"~"${NAME}"];out geom;`;
const osm = await (await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', headers: UA, body: new URLSearchParams({ data: q }) })).json();
const ways = osm.elements.filter((e) => e.geometry);
// Densify to a point every ~20 m
const pts = [];
let lengthM = 0;
const R = 6371000, rad = Math.PI / 180;
const distM = (a, b) => { const x = (b.lon - a.lon) * rad * Math.cos(((a.lat + b.lat) / 2) * rad), y = (b.lat - a.lat) * rad; return Math.hypot(x, y) * R; };
for (const w of ways) for (let i = 1; i < w.geometry.length; i++) {
  const a = w.geometry[i - 1], b = w.geometry[i], d = distM(a, b); lengthM += d;
  const n = Math.max(1, Math.ceil(d / 20));
  for (let k = 0; k < n; k++) pts.push({ lat: a.lat + ((b.lat - a.lat) * k) / n, lon: a.lon + ((b.lon - a.lon) * k) / n });
}

// --- elevation tiles ---
const tileX = (lon) => ((lon + 180) / 360) * 2 ** Z;
const tileY = (lat) => ((1 - Math.log(Math.tan(lat * rad) + 1 / Math.cos(lat * rad)) / Math.PI) / 2) * 2 ** Z;
function decodePng(buf) { // 8-bit RGB/RGBA, non-interlaced
  let p = 8, w, h, ct; const idat = [];
  while (p < buf.length) { const len = buf.readUInt32BE(p), type = buf.toString('ascii', p + 4, p + 8), data = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); ct = data[9]; } if (type === 'IDAT') idat.push(data); p += 12 + len; }
  const bpp = ct === 6 ? 4 : 3, raw = zlib.inflateSync(Buffer.concat(idat)), out = Buffer.alloc(w * h * bpp), stride = w * bpp;
  for (let y = 0; y < h; y++) { const f = raw[y * (stride + 1)], line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) { const a = x >= bpp ? out[y * stride + x - bpp] : 0, b = y ? out[(y - 1) * stride + x] : 0, c = x >= bpp && y ? out[(y - 1) * stride + x - bpp] : 0;
      let v = line[x]; if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1; else if (f === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      out[y * stride + x] = v & 255; } }
  return { w, h, bpp, px: out };
}
const lats = pts.map((p) => p.lat), lons = pts.map((p) => p.lon);
const padDeg = 0.006;
const x0 = Math.floor(tileX(Math.min(...lons) - padDeg)), x1 = Math.floor(tileX(Math.max(...lons) + padDeg));
const y0 = Math.floor(tileY(Math.max(...lats) + padDeg)), y1 = Math.floor(tileY(Math.min(...lats) - padDeg));
const W = (x1 - x0 + 1) * 256, H = (y1 - y0 + 1) * 256, elev = new Float32Array(W * H);
let bytes = 0;
for (let tx = x0; tx <= x1; tx++) for (let ty = y0; ty <= y1; ty++) {
  const buf = Buffer.from(await (await fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${Z}/${tx}/${ty}.png`)).arrayBuffer()); bytes += buf.length;
  const { px, bpp } = decodePng(buf);
  for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) { const i = (y * 256 + x) * bpp;
    elev[((ty - y0) * 256 + y) * W + (tx - x0) * 256 + x] = px[i] * 256 + px[i + 1] + px[i + 2] / 256 - 32768; }
}
const cell = (40075016.686 * Math.cos(Number(LAT) * rad)) / (256 * 2 ** Z);
const gx = (lon) => Math.floor((tileX(lon) - x0) * 256), gy = (lat) => Math.floor((tileY(lat) - y0) * 256);

// --- slope and aspect (Horn), cells near and above the trail ---
const DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const trailElev = new Float32Array(W * H).fill(NaN); // nearest trail point's elevation per cell in the buffer
const r = Math.ceil(BUFFER_M / cell);
for (const p of pts) { const cx = gx(p.lon), cy = gy(p.lat), e = elev[cy * W + cx];
  for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { if (dx * dx + dy * dy > r * r) continue;
    const i = (cy + dy) * W + cx + dx; if (Number.isNaN(trailElev[i]) || e < trailElev[i]) trailElev[i] = e; } }
const byDir = Object.fromEntries(DIRS.map((d) => [d, 0])), byBand = {}, onTrail = Object.fromEntries(DIRS.map((d) => [d, 0]));
let steep = 0; let maxSlope = 0;
const onTrailCells = new Set(pts.map((p) => gy(p.lat) * W + gx(p.lon)));
for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
  const i = y * W + x; if (Number.isNaN(trailElev[i])) continue;
  const e = (dx, dy) => elev[(y + dy) * W + x + dx];
  const dzdx = (e(1, -1) + 2 * e(1, 0) + e(1, 1) - (e(-1, -1) + 2 * e(-1, 0) + e(-1, 1))) / (8 * cell);
  const dzdn = -(e(-1, 1) + 2 * e(0, 1) + e(1, 1) - (e(-1, -1) + 2 * e(0, -1) + e(1, -1))) / (8 * cell);
  const slope = Math.atan(Math.hypot(dzdx, dzdn)) / rad;
  if (slope < 30 || slope > 50) continue;
  const isOnTrail = onTrailCells.has(i);
  if (!isOnTrail && elev[i] < trailElev[i]) continue; // below the trail: can't bury it
  const aspect = (Math.atan2(-dzdx, -dzdn) / rad + 360) % 360, dir = DIRS[Math.round(aspect / 45) % 8];
  steep++; byDir[dir]++; if (isOnTrail) onTrail[dir]++; maxSlope = Math.max(maxSlope, slope);
  const ft = Math.round((elev[i] * 3.281) / 500) * 500; byBand[ft] = (byBand[ft] || 0) + 1;
}
const area = (n) => `${Math.round((n * cell * cell) / 1000) / 10} ha`;
console.log(JSON.stringify({ trail: NAME, ways: ways.length, lengthMi: +(lengthM / 1609).toFixed(1), tiles: (x1 - x0 + 1) * (y1 - y0 + 1), downloadKB: Math.round(bytes / 1024), cellM: +cell.toFixed(1),
  steepAboveOrOnTrail: area(steep), maxSlope: Math.round(maxSlope),
  byAspect: Object.fromEntries(DIRS.map((d) => [d, area(byDir[d])])),
  trailItselfCrossesSteep: Object.fromEntries(DIRS.filter((d) => onTrail[d]).map((d) => [d, onTrail[d]])),
  byElevationFt: Object.fromEntries(Object.entries(byBand).sort((a, b) => a[0] - b[0]).map(([k, v]) => [k, area(v)])) }, null, 1));
