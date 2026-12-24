import {
  entryFor,
  hikeSlug,
  TERRAIN_VERSION,
  terrainKey,
  terrainSlug
} from './entry';

const now = new Date('2026-12-24T10:00:00Z');

describe('entryFor', () => {
  it('keeps the route, without its geometry, and at most 5 trail names', () => {
    const along = Array.from({ length: 7 }, (_, i) => ({
      name: `T${i}`,
      mi: 1
    }));
    const entry = entryFor(
      {
        verdict: 'good',
        startM: 12,
        lengthMi: 3.71,
        topFt: 3898,
        along,
        wayIds: [1, 2],
        route: [{ lat: 1, lon: 2 }]
      },
      4,
      now
    );
    expect(entry).toEqual({
      v: TERRAIN_VERSION,
      verdict: 'good',
      oneWayMi: 4,
      startM: 12,
      lengthMi: 3.71,
      topFt: 3898,
      along: along.slice(0, 5),
      wayIds: [1, 2],
      computedAt: '2026-12-24T10:00:00.000Z'
    });
  });

  it('keeps the exposure', () => {
    const exposure = {
      exposedMi: 1.2,
      exposedShare: 0.4,
      crossesMi: 0.1,
      startHa: 12.5,
      startHaByAspect: { N: 10, NE: 2.5 },
      startFt: [4200, 5600] as [number, number]
    };
    const entry = entryFor(
      { verdict: 'good', startM: 12, lengthMi: 3 },
      3,
      now,
      {
        exposure,
        canopyYear: 2025
      }
    );
    expect(entry.exposure).toEqual(exposure);
    expect(entry.canopyYear).toBe(2025);
  });

  it('stores a hike without a route, and without a length', () => {
    expect(
      entryFor({ verdict: 'no-path', startM: 900 }, undefined, now)
    ).toEqual({
      v: TERRAIN_VERSION,
      verdict: 'no-path',
      startM: 900,
      computedAt: '2026-12-24T10:00:00.000Z'
    });
  });
});

describe('keys', () => {
  it('names and reads keys', () => {
    expect(terrainKey('mount-si')).toBe('wta:terrain:mount-si');
    expect(terrainSlug('wta:terrain:mount-si')).toBe('mount-si');
    expect(hikeSlug('wta:hike:mt.-mccausland')).toBe('mt.-mccausland');
  });
});
