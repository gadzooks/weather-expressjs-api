import { fetchPaths, overpassQuery } from './overpass';

const hike = {
  slug: 'mount-si',
  name: 'Mount Si',
  lat: 47.488,
  lon: -121.723,
  topFt: 3900,
  oneWayMi: 4
};

describe('overpassQuery', () => {
  it('asks for paths around each trailhead, by its length', () => {
    const q = overpassQuery([hike, { ...hike, oneWayMi: 0.5 }]);
    expect(q).toContain(
      'way(around:7081,47.488,-121.723)["highway"~"^(path|footway|track|steps|bridleway|unclassified)$"];'
    );
    expect(q).toContain('way(around:1500,');
    expect(q).toMatch(/out body geom;$/);
  });
});

describe('fetchPaths', () => {
  const way = {
    id: 1,
    nodes: [1, 2],
    geometry: [
      { lat: 1, lon: 1 },
      { lat: 1, lon: 2 }
    ]
  };
  const ok = (elements: unknown[]) =>
    ({ ok: true, json: async () => ({ elements }) }) as Response;

  it('retries a busy server, and drops ways without geometry', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 502 } as Response)
      .mockRejectedValueOnce(new Error('reset'))
      .mockResolvedValue(ok([way, { id: 2, nodes: [], geometry: [] }]));
    const ways = await fetchPaths([hike], { fetchImpl, waitMs: 0 });
    expect(ways).toEqual([way]);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://overpass-api.de/api/interpreter');
    expect(init.headers['User-Agent']).toBe('weather-app-terrain');
  });

  it('gives up after its tries', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValue({ ok: false, status: 504 } as Response);
    await expect(
      fetchPaths([hike], { fetchImpl, tries: 2, waitMs: 0 })
    ).rejects.toThrow('Overpass failed: HTTP 504');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
