// locationLookup.test.ts

import 'jest';
import { RegionHash } from '../../interfaces/geo/Region';
import {
  findLocationByName,
  findRegionForLocation,
  getAllLocationNames,
  isValidISODate
} from './locationLookup';

const loc = (name: string, region: string) => ({
  name,
  region,
  description: name,
  latitude: 0,
  longitude: 0
});

const regionHash: RegionHash = {
  cities: {
    name: 'cities',
    description: 'Cities',
    locations: [loc('seattle', 'cities'), loc('bellevue', 'cities')]
  },
  mountains: {
    name: 'mountains',
    description: 'Mountains',
    locations: [loc('rainier', 'mountains')]
  }
};

describe('locationLookup', () => {
  it('finds a location by name', () => {
    expect(findLocationByName(regionHash, 'rainier')?.region).toBe('mountains');
    expect(findLocationByName(regionHash, 'nope')).toBeNull();
  });

  it('finds the region for a location', () => {
    expect(findRegionForLocation(regionHash, 'bellevue')?.name).toBe('cities');
    expect(findRegionForLocation(regionHash, 'nope')).toBeNull();
  });

  it('lists all location names sorted', () => {
    expect(getAllLocationNames(regionHash)).toEqual([
      'bellevue',
      'rainier',
      'seattle'
    ]);
  });

  it.each([
    ['2026-01-11', true],
    ['2026-1-11', false],
    ['2026-13-40', false],
    ['not-a-date', false]
  ])('isValidISODate(%s) === %s', (input, expected) => {
    expect(isValidISODate(input)).toBe(expected);
  });
});
