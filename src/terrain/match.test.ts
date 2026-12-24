import { readFileSync } from 'fs';
import { join } from 'path';
import { gunzipSync } from 'zlib';
import { deltas, readFixtures, undeltas } from './fixtures';
import { LatLon } from './geo';
import { HikeFacts, matchHike, OsmWay, searchRadiusM, Verdict } from './match';

// A made-up mountain: the summit 2.2 km north of the trailhead, height
// rising with latitude. "Zebra Peak Old Trail" goes straight up; "Zebra Peak
// Trail" goes round by the west, 3.7 km (2.3 mi).
const TH = { lat: 47, lon: -121 };
const elevationFt = async (p: LatLon) => 1000 + (p.lat - 47) * 1e5;

let nextNode = 100;
const ids = new Map<string, number>();
const nodeAt = (p: LatLon) => {
  const k = `${p.lat},${p.lon}`;
  if (!ids.has(k)) ids.set(k, nextNode++);
  return ids.get(k) as number;
};
/** A way through the corners, a point every ~110 m */
function way(
  id: number,
  corners: LatLon[],
  tags: Record<string, string>
): OsmWay {
  const geometry: LatLon[] = [corners[0]];
  for (let i = 1; i < corners.length; i++) {
    const [a, b] = [corners[i - 1], corners[i]];
    const steps = Math.round(
      Math.max(Math.abs(b.lat - a.lat), Math.abs(b.lon - a.lon)) / 0.001
    );
    for (let s = 1; s <= steps; s++) {
      geometry.push({
        lat: Math.round((a.lat + ((b.lat - a.lat) * s) / steps) * 1e6) / 1e6,
        lon: Math.round((a.lon + ((b.lon - a.lon) * s) / steps) * 1e6) / 1e6
      });
    }
  }
  return {
    id,
    tags: { highway: 'path', ...tags },
    nodes: geometry.map(nodeAt),
    geometry
  };
}
const SUMMIT = { lat: 47.02, lon: -121 };
const oldTrail = (tags = { name: 'Zebra Peak Old Trail' }) =>
  way(1, [TH, SUMMIT], tags);
const newTrail = (
  tags: Record<string, string> = { name: 'Zebra Peak Trail' }
) =>
  way(
    2,
    [TH, { lat: 47, lon: -121.01 }, { lat: 47.02, lon: -121.01 }, SUMMIT],
    tags
  );
const hike: HikeFacts = {
  slug: 'zebra-peak',
  name: 'Zebra Peak',
  ...TH,
  topFt: 3000,
  oneWayMi: 2.3
};

describe('matchHike', () => {
  it('follows the trail named for the hike, not a shorter other branch', async () => {
    const m = await matchHike(hike, [oldTrail(), newTrail()], elevationFt);
    expect(m.verdict).toBe('good');
    expect(m.along?.[0]).toEqual({ name: 'Zebra Peak Trail', mi: 2.3 });
    expect(m.wayIds).toEqual([2]);
    expect(m.route?.[0]).toEqual(TH);
    // Ends on the top (the last leg is level)
    expect(m.route?.at(-1)?.lat).toBe(SUMMIT.lat);
    expect(m.topFt).toBe(3000);
    expect(m.startM).toBe(0);
  });

  it("is unconfirmed when no trail carries the hike's name", async () => {
    const m = await matchHike(
      hike,
      [oldTrail({ name: 'Other Trail' }), newTrail({})],
      elevationFt
    );
    expect(m.verdict).toBe('unconfirmed');
    expect(m.along?.map((a) => a.name)).toContain('(unnamed path)');
  });

  it("is fair or poor when the named route is off WTA's numbers", async () => {
    const ways = [oldTrail(), newTrail()];
    expect(
      (await matchHike({ ...hike, topFt: 3500 }, ways, elevationFt)).verdict
    ).toBe('fair');
    expect(
      (await matchHike({ ...hike, topFt: 6000 }, ways, elevationFt)).verdict
    ).toBe('poor');
  });

  it("accepts a named route that ends on WTA's high point, when the length is a bit off", async () => {
    const m = await matchHike(
      { ...hike, oneWayMi: 3.5 },
      [newTrail()],
      elevationFt
    );
    expect(m.verdict).toBe('good');
  });

  it('holds a winter route back unless a way is marked for winter', async () => {
    const winter = { ...hike, slug: 'zebra-peak-snowshoe' };
    expect((await matchHike(winter, [newTrail()], elevationFt)).verdict).toBe(
      'winter'
    );
    const marked = newTrail({ name: 'Zebra Peak Trail', 'piste:type': 'hike' });
    expect((await matchHike(winter, [marked], elevationFt)).verdict).toBe(
      'good'
    );
  });

  it("needs a path near the trailhead, and WTA's length", async () => {
    const far = { ...hike, lat: 47.1 };
    expect(await matchHike(far, [newTrail()], elevationFt)).toEqual({
      verdict: 'no-path',
      startM: Infinity
    });
    const m = await matchHike(
      { ...hike, oneWayMi: undefined },
      [newTrail()],
      elevationFt
    );
    expect(m).toEqual({ verdict: 'no-length', startM: 0 });
  });

  it('searches further for longer hikes, within limits', () => {
    expect(searchRadiusM({ ...hike, oneWayMi: 0.2 })).toBe(1500);
    expect(Math.round(searchRadiusM(hike))).toBe(4072);
    expect(searchRadiusM({ ...hike, oneWayMi: 20 })).toBe(12000);
  });
});

describe('fixtures', () => {
  it('delta-encode and decode', () => {
    const values = [47123456, -121000001, 47123460, -121000010];
    expect(undeltas(deltas(values, 2), 2)).toEqual(values);
    expect(undeltas(deltas([5, 3, 9]))).toEqual([5, 3, 9]);
  });
});

/**
 * 39 WTA hikes and the route each should match, checked by hand against the
 * trail names (2026-12-24). [verdict, the longest named trail on the route].
 * A change to the matcher must not turn a right answer wrong.
 */
const EXPECTED: Record<string, [Verdict, string?]> = {
  'annette-lake': ['good', 'Annette Lake Trail'],
  'big-four-ice-caves': ['good', 'Big Four Ice Caves Trail'],
  'bridal-veil-falls': ['good', 'Lake Serene Trail'], // then Bridal Veil Falls Trail
  'chain-lakes-loop': ['good', 'Chain Lakes Trail'],
  'colchuck-lake': ['good', 'Stuart Lake Trail'], // then Colchuck Lake Trail
  'dirty-harrys-peak': ['good', "Dirty Harry's Peak Trail"],
  'franklin-falls': ['good', 'Franklin Falls Trail'],
  'franklin-falls-winter': ['winter'],
  'gold-creek-pond': ['good', 'Gold Creek Trail'],
  'granite-mountain': ['good', 'Granite Mountain Trail'],
  'heather-lake-mountain-loop': ['good', 'Heather Lake Trail'],
  'heliotrope-ridge': ['good', 'Heliotrope Ridge Trail'],
  'hurricane-hill': ['good', 'Hurricane Hill Nature Trail'],
  'iron-goat-trail': ['good', 'Iron Goat Trail'],
  'kendall-katwalk': ['unconfirmed'], // on the PCT; no trail named Kendall
  'lake-22-lake-twenty-two': ['good', 'Lake Twenty Two Trail'],
  'lake-angeles': ['good', 'Lake Angeles Trail'],
  'lake-ingalls': ['good', 'Longs Pass Trail'], // then Ingalls Way Trail
  'lake-serene': ['good', 'Lake Serene Trail'],
  'lake-valhalla': ['good', 'Pacific Crest Trail'],
  'little-si': ['good', 'Little Si Trail'],
  'mailbox-peak': ['good', 'Mailbox Peak Trail'],
  'mailbox-peak-old-trail': ['good', 'Mailbox Peak Old Trail'],
  'mount-dickerman': ['good', 'Dickerman Mountain Trail'],
  'mount-ellinor': ['good', 'Mount Ellinor Trail #812'],
  'mount-pilchuck': ['good', 'Mount Pilchuck Trail #700'],
  'mount-si': ['good', 'Mount Si Trail'],
  'mount-si-old-trail': ['good', 'Old Si Trail'],
  'mount-washington-snoqualmie': ['unconfirmed'], // route not in OSM
  'mt.-mccausland': ['good', 'Pacific Crest Trail'], // then Mount McCausland Trail
  'otter-falls-taylor-river': ['good', 'Snoqualmie Lake Trail'],
  'rattlesnake-ledge': ['good', 'Rattlesnake Ledge Trail'],
  'rattlesnake-mountain-grand-prospect': ['good', 'Rattlesnake Mountain Trail'],
  'skyline-trail-loop': ['good', 'Skyline Trail'],
  'snow-lake': ['good', 'Snow Lake Trail'],
  'snow-lake-snowshoe': ['winter'],
  'source-lake': ['good', 'Snow Lake Trail'], // then Source Lake Trail
  'tolmie-peak': ['good', 'Tolmie Peak Trail'],
  'wallace-falls': ['good', 'Wallace Falls Mainline']
};

describe('39 WTA hikes (OSM and elevations saved 2026-12-24)', () => {
  const file = join(__dirname, '__fixtures__', 'hikes.json.gz');
  const fixtures = readFixtures(
    JSON.parse(gunzipSync(readFileSync(file)).toString())
  );

  it('has every hike', () => {
    expect(fixtures.map((f) => f.hike.slug).sort()).toEqual(
      Object.keys(EXPECTED).sort()
    );
  });

  it.each(fixtures.map((f) => [f.hike.slug, f] as const))(
    '%s',
    async (slug, f) => {
      const m = await matchHike(f.hike, f.ways, f.elevationFt);
      const [verdict, trail] = EXPECTED[slug];
      expect(m.verdict).toBe(verdict);
      if (trail)
        expect(m.along?.find((a) => !a.name.startsWith('('))?.name).toBe(trail);
    }
  );

  it("keeps a summer page off a winter route (Mount Ellinor's chute)", async () => {
    const f = fixtures.find((x) => x.hike.slug === 'mount-ellinor');
    const m = await matchHike(f!.hike, f!.ways, f!.elevationFt);
    const winter = m.along?.find((a) => /winter/i.test(a.name));
    expect(winter?.mi ?? 0).toBeLessThan(0.1);
    expect(m.lengthMi).toBeGreaterThan(2.9);
  });

  it('matches at least 85% of them', async () => {
    let good = 0;
    for (const f of fixtures) {
      if ((await matchHike(f.hike, f.ways, f.elevationFt)).verdict === 'good')
        good += 1;
    }
    expect(good / fixtures.length).toBeGreaterThanOrEqual(0.85);
  });
});
