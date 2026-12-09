// regionParser.test.ts

import 'jest';
import { parseRegions } from './regionParser';

const REGIONS_YML = `
cities:
  description: 'Cities'
mountains:
  search_key: 'abc123'
  description: 'Mountains'
`;

const LOCATIONS_YML = `
seattle:
  region: cities
  description: 'Seattle city'
  latitude: 47.6
  longitude: -122.3
rainier:
  region: mountains
  description: 'Mt Rainier'
  latitude: 46.8
  longitude: -121.7
  sub_region: 'sub1'
`;

describe('parseRegions', () => {
  it('builds a RegionHash from YAML strings', () => {
    const hash = parseRegions(REGIONS_YML, LOCATIONS_YML);

    expect(Object.keys(hash)).toEqual(['cities', 'mountains']);
    expect(hash.cities.search_key).toBeUndefined();
    expect(hash.mountains.search_key).toBe('abc123');
    expect(hash.cities.locations).toEqual([
      {
        name: 'seattle',
        description: 'Seattle city',
        latitude: 47.6,
        longitude: -122.3,
        sub_region: undefined,
        region: 'cities'
      }
    ]);
    expect(hash.mountains.locations[0].sub_region).toBe('sub1');
  });

  it('throws when a location references an unknown region', () => {
    const badLocations = `
x:
  region: nowhere
  description: 'X'
  latitude: 1
  longitude: 2
`;
    expect(() => parseRegions(REGIONS_YML, badLocations)).toThrow();
  });

  it('parses the real config files the Worker bundles', () => {
    const fs = jest.requireActual('fs');
    const path = jest.requireActual('path');
    const dir = path.resolve(__dirname, '../../config');
    const hash = parseRegions(
      fs.readFileSync(path.join(dir, 'regions.yml'), 'utf8'),
      fs.readFileSync(path.join(dir, 'locations.yml'), 'utf8')
    );

    const locations = Object.values(hash).flatMap((r) => r.locations);
    expect(Object.keys(hash).length).toBeGreaterThan(0);
    expect(locations.length).toBeGreaterThan(0);
    for (const location of locations) {
      expect(typeof location.latitude).toBe('number');
      expect(typeof location.longitude).toBe('number');
      expect(hash[location.region]).toBeDefined();
    }
  });
});
