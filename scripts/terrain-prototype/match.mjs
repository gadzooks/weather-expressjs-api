// Matching check: can each WTA hike be found in OSM's path network?
// From the path nearest the trailhead, find the route that best fits WTA's
// one-way length and high point (elevation from AWS Terrain Tiles, z12).
// node match.mjs hikes.json out.json
import fs from 'node:fs';
import zlib from 'node:zlib';

const hikes = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')).filter((h) => h.lat);
const rad = Math.PI / 180, R = 6371000, FT = 3.28084;
const distM = (a, b) => { const x = (b.lon - a.lon) * rad * Math.cos(((a.lat + b.lat) / 2) * rad), y = (b.lat - a.lat) * rad; return Math.hypot(x, y) * R; };

// ---- elevation (terrarium tiles, cached) ----
const Z = 12; const tiles = new Map();
function decodePng(buf) { let p = 8, w, h, ct; const idat = [];
  while (p < buf.length) { const len = buf.readUInt32BE(p), type = buf.toString('ascii', p + 4, p + 8), data = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); ct = data[9]; } if (type === 'IDAT') idat.push(data); p += 12 + len; }
  const bpp = ct === 6 ? 4 : 3, raw = zlib.inflateSync(Buffer.concat(idat)), out = Buffer.alloc(w * h * bpp), stride = w * bpp;
  for (let y = 0; y < h; y++) { const f = raw[y * (stride + 1)], line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) { const a = x >= bpp ? out[y * stride + x - bpp] : 0, b = y ? out[(y - 1) * stride + x] : 0, c = x >= bpp && y ? out[(y - 1) * stride + x - bpp] : 0;
      let v = line[x]; if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1; else if (f === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      out[y * stride + x] = v & 255; } }
  return { bpp, px: out }; }
let tileBytes = 0;
async function elevFt(lat, lon) {
  const fx = ((lon + 180) / 360) * 2 ** Z, fy = ((1 - Math.log(Math.tan(lat * rad) + 1 / Math.cos(lat * rad)) / Math.PI) / 2) * 2 ** Z;
  const tx = Math.floor(fx), ty = Math.floor(fy), key = `${tx}/${ty}`;
  if (!tiles.has(key)) { const buf = Buffer.from(await (await fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${Z}/${key}.png`)).arrayBuffer()); tileBytes += buf.length; tiles.set(key, decodePng(buf)); }
  const { px, bpp } = tiles.get(key), x = Math.min(255, Math.floor((fx - tx) * 256)), y = Math.min(255, Math.floor((fy - ty) * 256)), i = (y * 256 + x) * bpp;
  return (px[i] * 256 + px[i + 1] + px[i + 2] / 256 - 32768) * FT;
}

// ---- OSM paths around each trailhead, a few hikes per Overpass request ----
const KINDS = 'path|footway|track|steps|bridleway|unclassified';
const radiusOf = (h) => Math.min(Math.max(h.oneWayMi * 1609 * 1.1, 1500), 12000);
async function overpass(group) {
  const file = `osm-${group.map((h) => h.slug).join('_').slice(0, 120)}.json`;
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  const q = `[out:json][timeout:180];(${group.map((h) => `way(around:${Math.round(radiusOf(h))},${h.lat},${h.lon})["highway"~"^(${KINDS})$"];`).join('')});out body geom;`;
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', headers: { 'User-Agent': 'weather-app-terrain-check' }, body: new URLSearchParams({ data: q }) });
    if (res.ok) { const el = (await res.json()).elements; fs.writeFileSync(file, JSON.stringify(el)); return el; }
    console.error('overpass', res.status, 'retrying'); await new Promise((r) => setTimeout(r, 20000));
  }
  throw new Error('overpass failed');
}
const NUMBERS = { 22: 'twenty two', 4: 'four' };
const tokens = (s) => (s || '').toLowerCase().replace(/\b(22|4)\b/g, (n) => NUMBERS[n]).replace(/\bmt\.?\b/g, 'mount').replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((t) => t && !['trail', 'via', 'the', 'to', 'and', 'of', 'trailhead', 'route', 'tr', 'no', 'winter', 'snowshoe'].includes(t));

const GENERIC = new Set(['lake', 'lakes', 'mount', 'mountain', 'peak', 'falls', 'ridge', 'loop', 'pond', 'creek', 'river', 'basin', 'hill', 'old', 'new', 'ice', 'caves', 'point', 'pass', 'park', 'ledge', 'way', 'road', 'forest', 'national']);
const distinctive = (name) => tokens(name).filter((t) => !GENERIC.has(t));
const results = [];
const GROUP = 5;
for (let g = 0; g < hikes.length; g += GROUP) {
  const group = hikes.slice(g, g + GROUP);
  const ways = await overpass(group);
  console.error(`group ${g / GROUP + 1}: ${ways.length} ways`);
  for (const h of group) {
    // Graph of ways near this hike
    const near = ways.filter((w) => w.geometry.some((p) => distM(h, p) < radiusOf(h) * 1.05));
    const adj = new Map(), pos = new Map();
    const add = (a, b, d, wi) => { if (!adj.has(a)) adj.set(a, []); adj.get(a).push([b, d, wi]); };
    near.forEach((w, wi) => w.nodes.forEach((n, i) => { pos.set(n, w.geometry[i]);
      if (i) { const d = distM(w.geometry[i - 1], w.geometry[i]); add(w.nodes[i - 1], n, d, wi); add(n, w.nodes[i - 1], d, wi); } }));
    // Start: the nearest path node to the trailhead
    let start, startD = Infinity; const starts = []; pos.forEach((p, n) => { const d = distM(h, p); if (d < startD) { startD = d; start = n; } if (d <= 300) starts.push([n, d]); });
    const r = { slug: h.slug, name: h.name, topFt: h.topFt, oneWayMi: h.oneWayMi, startM: Math.round(startD) };
    if (!start || startD > 500) { results.push({ ...r, verdict: 'no path at trailhead' }); continue; }
    // Dijkstra within 1.5 × WTA's one-way length
    const limit = h.oneWayMi * 1609 * 1.5, prev = new Map(), done = new Set();
    const firsts = starts.length ? starts : [[start, startD]];
    const dist = new Map(firsts.map(([n, d]) => [n, d])), cost = new Map(firsts.map(([n, d]) => [n, d]));
    const queue = firsts.map(([n, d]) => [d, n]);
    const wantEarly = new Set(distinctive(h.name));
    const own = (wi) => tokens(near[wi].tags.name).some((t) => wantEarly.has(t));
    while (queue.length) { queue.sort((a, b) => a[0] - b[0]); const [c, n] = queue.shift(); if (done.has(n)) continue; done.add(n);
      for (const [m, w, wi] of adj.get(n) || []) { const nc = c + w * (own(wi) ? 0.5 : 1), nd = dist.get(n) + w;
        if (nd < limit && nc < (cost.get(m) ?? Infinity)) { cost.set(m, nc); dist.set(m, nd); prev.set(m, [n, wi, w]); queue.push([nc, m]); } } }
    // Elevation of reached nodes (sampled: every node is fine at these sizes)
    const elev = new Map(); for (const n of done) { const p = pos.get(n); elev.set(n, await elevFt(p.lat, p.lon)); }
    // Route max elevation per node, along the shortest-path tree
    const order = [...done].sort((a, b) => cost.get(a) - cost.get(b)), maxE = new Map(), named = new Map();
    const want = new Set(distinctive(h.name));
    const isNamed = (wi) => tokens(near[wi].tags.name).some((t) => want.has(t));
    for (const n of order) { const pr = prev.get(n); maxE.set(n, Math.max(elev.get(n), pr ? maxE.get(pr[0]) : -Infinity));
      named.set(n, pr ? named.get(pr[0]) || isNamed(pr[1]) : false); }
    const anyNamed = order.some((n) => named.get(n));
    // Best end: high point near WTA's, length near WTA's one way
    let best, bestScore = Infinity;
    for (const n of order) { if (anyNamed && !named.get(n)) continue; const lenMi = dist.get(n) / 1609;
      const s = Math.abs(maxE.get(n) - h.topFt) / 250 + Math.abs(lenMi - h.oneWayMi) / (0.25 * h.oneWayMi);
      if (s < bestScore) { bestScore = s; best = n; } }
    // Names along the chosen route
    const byName = new Map(); let namedLen = 0, total = 0;
    for (let n = best; prev.has(n); n = prev.get(n)[0]) { const [, wi, w] = prev.get(n); const nm = near[wi].tags.name || '(unnamed ' + near[wi].tags.highway + ')';
      byName.set(nm, (byName.get(nm) || 0) + w); total += w; if (near[wi].tags.name) namedLen += w; }
    const wtaT = new Set(tokens(h.name));
    let nameHit = 0; byName.forEach((w, nm) => { if (tokens(nm).some((t) => wtaT.has(t))) nameHit += w; });
    const routeMi = dist.get(best) / 1609, topErr = Math.round(maxE.get(best) - h.topFt), lenErr = (routeMi - h.oneWayMi) / h.oneWayMi;
    const good = startD <= 250 && Math.abs(topErr) <= 300 && Math.abs(lenErr) <= 0.25;
    const fair = startD <= 500 && Math.abs(topErr) <= 600 && Math.abs(lenErr) <= 0.5;
    results.push({ ...r, routeMi: +routeMi.toFixed(1), routeTopFt: Math.round(maxE.get(best)), topErr, lenErrPct: Math.round(lenErr * 100),
      nameMatchPct: total ? Math.round((nameHit / total) * 100) : 0,
      along: [...byName.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([nm, w]) => `${nm} ${(w / 1609).toFixed(1)}mi`),
      confirmed: anyNamed, verdict: !anyNamed ? 'unconfirmed' : good ? 'good' : fair ? 'fair' : 'poor' });
    console.error(h.slug, results.at(-1).verdict);
  }
}
fs.writeFileSync(process.argv[3], JSON.stringify({ tileMB: +(tileBytes / 1e6).toFixed(1), results }, null, 1));
