// Trails on trip reports: the hikes a report names under "Trails Hiked", and
// each hike's trailhead, elevations and length from its WTA page. The frontend uses
// them to find the avalanche danger where a hike goes. Parsing and fetching
// only; storing them is the Worker's (src/worker/wtaTrails.ts).
//
// A thrown error means "try again later" (WTA down, a page that isn't the one
// asked for); a page that is read but lacks what we need gives [] or null,
// which is final.

import * as cheerio from 'cheerio';
import { Trail } from '../../interfaces/wta/TripReport';

const WTA = 'https://www.wta.org';
const REPORT_ID = /^trip_report-[\d.-]+$/;
const HIKE_PATH = /\/go-hiking\/hikes\/([a-z0-9._-]+)\/?$/i;

/** A hike named in a report, before its page is read */
export interface HikeRef {
  slug: string;
  name: string;
}

export const isReportId = (id: string): boolean => REPORT_ID.test(id);

/**
 * The page's own type, from its <body> class ("portaltype-hike"). Throws for
 * any other page: an error page, a login wall, a redesign.
 */
function checkPageType(html: string, portalType: string) {
  const body = html.match(/<body\b[^>]*>/i)?.[0] || '';
  const classes = body.match(/\bclass="([^"]*)"/)?.[1].split(/\s+/) || [];
  if (!classes.includes(`portaltype-${portalType}`)) {
    throw new Error(`Not a WTA ${portalType} page`);
  }
}

/**
 * The part of the page from `start` to `end` (or 20 KB on), so cheerio parses
 * a few KB, not the whole 100+ KB page (Workers Free: 10 ms CPU a request).
 */
function section(html: string, start: RegExp, end: RegExp): string {
  const from = html.search(start);
  if (from < 0) return '';
  const rest = html.slice(from);
  const to = rest.slice(1).search(end);
  return to < 0 ? rest.slice(0, 20000) : rest.slice(0, to + 1);
}

/** The hikes under "Trails Hiked", in order; [] when there are none */
export function parseTrailsHiked(html: string): HikeRef[] {
  checkPageType(html, 'trip-report');
  const $ = cheerio.load(
    section(html, /<div id="tr-related-hikes"/, /<div id="hike-rating"/)
  );
  const refs: HikeRef[] = [];
  $('#tr-related-hikes .hike-list-banner h3 a').each((_, el) => {
    const slug = ($(el).attr('href') || '').match(HIKE_PATH)?.[1];
    if (slug && !refs.some((r) => r.slug === slug)) {
      refs.push({ slug, name: $(el).text().trim() });
    }
  });
  return refs;
}

/** "4,822 feet" → 4822 */
function feet(text: string): number | undefined {
  const m = text.replace(/,/g, '').match(/([\d.]+)\s*feet/i);
  return m ? Math.round(Number(m[1])) : undefined;
}

/**
 * "8.0 miles, roundtrip" → 4, "3.5 miles, one-way" → 3.5. Undefined for
 * anything else ("12.0 miles of trails" on an area's page is no one route).
 * A loop is "roundtrip" too: half of it is about the distance to its far end.
 */
export function oneWayMiles(text: string): number | undefined {
  const m = text
    .replace(/(\d),(\d)/g, '$1$2')
    .match(/([\d.]+)\s*miles?\s*,\s*(roundtrip|one-way)/i);
  if (!m) return undefined;
  const miles = Number(m[1]);
  if (!Number.isFinite(miles) || miles <= 0) return undefined;
  return m[2].toLowerCase() === 'roundtrip' ? miles / 2 : miles;
}

/** The trailhead and name from the page's schema.org data */
function placeOf(html: string) {
  const scripts = html.matchAll(
    /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g
  );
  for (const [, json] of scripts) {
    try {
      const data = JSON.parse(json);
      const geo = data?.geo;
      if (geo?.latitude != null && geo?.longitude != null) {
        const lat = Number(geo.latitude);
        const lon = Number(geo.longitude);
        if (Number.isFinite(lat) && Number.isFinite(lon)) {
          return { name: data.name as string | undefined, lat, lon };
        }
      }
    } catch {
      // Not JSON we can read: look at the next one
    }
  }
  return undefined;
}

/**
 * The hike's trailhead, highest point, gain and one-way length. null when the page has no
 * coordinates or highest point (some hikes are only a description).
 */
export function parseHikePage(html: string, ref: HikeRef): Trail | null {
  checkPageType(html, 'hike');
  const place = placeOf(html);
  const $ = cheerio.load(section(html, /<dl class="hike-stats/, /<\/dl>/));
  const stats: Record<string, string> = {};
  $('.hike-stats__stat').each((_, el) => {
    stats[$(el).find('dt').text().trim()] = $(el).find('dd').text();
  });
  const topFt = feet(stats['Highest Point'] || '');
  if (!place || topFt === undefined) return null;
  const oneWayMi = oneWayMiles(stats.Length || '');
  return {
    slug: ref.slug,
    name: place.name || ref.name,
    lat: place.lat,
    lon: place.lon,
    topFt,
    gainFt: feet(stats['Elevation Gain'] || '') ?? 0,
    ...(oneWayMi !== undefined && { oneWayMi })
  };
}

async function fetchHtml(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
      Accept: 'text/html'
    },
    signal: AbortSignal.timeout(10000)
  });
  if (!res.ok) throw new Error(`WTA ${res.status} for ${url}`);
  return res.text();
}

export async function fetchTrailsHiked(reportId: string): Promise<HikeRef[]> {
  if (!isReportId(reportId)) throw new Error(`Bad report id ${reportId}`);
  return parseTrailsHiked(
    await fetchHtml(`${WTA}/go-hiking/trip-reports/${reportId}`)
  );
}

export async function fetchHike(ref: HikeRef): Promise<Trail | null> {
  return parseHikePage(
    await fetchHtml(`${WTA}/go-hiking/hikes/${ref.slug}`),
    ref
  );
}
