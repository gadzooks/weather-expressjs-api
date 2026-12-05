// locationLookup.ts
// Runtime-agnostic helpers for looking up configured locations and validating
// request parameters. Shared by the Express/Lambda app and the Worker.

import { Region, RegionHash } from '../../interfaces/geo/Region';
import { Location } from '../../interfaces/geo/Location';

export function findLocationByName(
  regionHash: RegionHash,
  locationName: string
): Location | null {
  for (const regionKey in regionHash) {
    // eslint-disable-next-line security/detect-object-injection
    const region = regionHash[regionKey];
    const location = region.locations.find((loc) => loc.name === locationName);
    if (location) return location;
  }
  return null;
}

export function findRegionForLocation(
  regionHash: RegionHash,
  locationName: string
): Region | null {
  for (const regionKey in regionHash) {
    // eslint-disable-next-line security/detect-object-injection
    const region = regionHash[regionKey];
    if (region.locations.some((loc) => loc.name === locationName)) {
      return region;
    }
  }
  return null;
}

export function getAllLocationNames(regionHash: RegionHash): string[] {
  const names: string[] = [];
  for (const regionKey in regionHash) {
    // eslint-disable-next-line security/detect-object-injection
    const region = regionHash[regionKey];
    region.locations.forEach((loc) => names.push(loc.name));
  }
  return names.sort();
}

// Validates YYYY-MM-DD dates
export function isValidISODate(dateString: string): boolean {
  const regex = /^\d{4}-\d{2}-\d{2}$/;
  if (!regex.test(dateString)) return false;
  const date = new Date(dateString);
  return date instanceof Date && !isNaN(date.getTime());
}
