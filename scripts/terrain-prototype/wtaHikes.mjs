// WTA hike facts for the matching check: trailhead (JSON-LD geo), name,
// Highest Point, Elevation Gain, Length (one way, miles)
import fs from 'node:fs';
const slugs = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const out = [];
for (const slug of slugs) {
  const res = await fetch(`https://www.wta.org/go-hiking/hikes/${slug}`, { headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36' } });
  const html = await res.text();
  const geo = html.match(/"latitude":\s*"?([\d.-]+)"?,\s*"longitude":\s*"?([\d.-]+)/);
  const name = (html.match(/<h1[^>]*class="documentFirstHeading"[^>]*>([^<]+)/) || [])[1]?.trim();
  const stat = (label) => { const m = html.match(new RegExp(`${label}\\s*</(?:dt|span|div)>[\\s\\S]{0,200}?<dd>([^<]+)</dd>`, 'i')); return m ? m[1].trim() : undefined; };
  const num = (s) => (s ? Number((s.match(/[\d,.]+/) || ['0'])[0].replace(/,/g, '')) : undefined);
  const len = stat('Length');
  const roundtrip = /roundtrip/i.test(len || '');
  const h = { slug, status: res.status, name, lat: geo && +geo[1], lon: geo && +geo[2], topFt: num(stat('Highest Point')), gainFt: num(stat('Elevation Gain')),
    oneWayMi: len ? (roundtrip ? num(len) / 2 : /one-way/i.test(len) ? num(len) : num(len) / 2) : undefined, lengthText: len };
  out.push(h);
  console.error(slug, res.status, h.lat ? 'geo' : 'NO GEO', h.topFt, h.lengthText);
  await new Promise((r) => setTimeout(r, 1000));
}
fs.writeFileSync(process.argv[3], JSON.stringify(out, null, 1));
