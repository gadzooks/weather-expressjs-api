// regionParser.ts
// Runtime-agnostic config parsing (no fs/path). The Worker bundles the YAML
// files as text and parses them here.

import { load } from 'js-yaml';

import { Location } from '../../interfaces/geo/Location';
import { Region, RegionHash } from '../../interfaces/geo/Region';

function parseYaml(yamlText: string): Record<string, unknown> {
  // Get document, or throw exception on error
  return load(yamlText) as Record<string, unknown>;
}

// regions: {
//   byId: {
//     central_cascades: {
//       id: "central_cascades",
//       description: "Central Cascades",
//       regionId: "central_cascades",
//       locations: ["renton", "yakima"],
//     },
//     western_wa: {
//       id: "western_wa",
//       description: "Western WA",
//       regionId: "western_wa",
//       locations: ["seattle", "bellevue"],
//     },
//   },
//   allIds: ["central_cascades", "western_wa"],
// },
// locations: {
//   byId: {
//     renton: {
//       id: "renton",
//       description: "Renton",
//       regionId: "central_cascades",
//     },

// forecasts: {
//   byId: {
//     renton: [
//       {
//         time: "2021-04-17T07:00:00.000+00:00",
//         summary: "Clear conditions throughout the day.",
//         icon: "day-hail",
//         precipProbability: 0.0,
//         temperature: 60.9,
//         precipAmount: 0.0,
//       },
//       {
//         time: "2021-04-18T07:00:00.000+00:00",
//         summary: "Clear conditions throughout the day.",
//         icon: "day-sunny",

/**
 * Runtime-agnostic: builds the RegionHash from YAML strings.
 * Used by the Cloudflare Worker, which bundles the YAML as text modules.
 */
export function parseRegions(
  regionsYml: string,
  locationsYml: string
): RegionHash {
  const regions: Region[] = [];
  const regionsHash: RegionHash = {};
  const config = parseYaml(regionsYml);
  // let count = 0;
  for (const property in config) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any, security/detect-object-injection
    const regionObject = config[property] as any;
    const region: Region = {
      name: property,
      search_key: regionObject.search_key,
      description: regionObject.description,
      locations: []
    };
    regions.push(region);
    // eslint-disable-next-line security/detect-object-injection
    regionsHash[property] = region;
    // count++;
  }

  loadLocationConfiguration(locationsYml, regionsHash);

  // console.log(`loaded ${count} regions.`);
  return regionsHash;
}

function loadLocationConfiguration(
  locationsYml: string,
  regionsHash: RegionHash
): RegionHash {
  const config = parseYaml(locationsYml);
  // let count = 0;
  for (const property in config) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any, security/detect-object-injection
    const locationObject = config[property] as any;

    const region: Region = regionsHash[locationObject.region];

    const location: Location = {
      name: property,
      description: locationObject.description,
      latitude: locationObject.latitude,
      longitude: locationObject.longitude,
      sub_region: locationObject.sub_region,
      region: region.name
    };

    // console.log(`loaded ${property} location`);
    // count++;

    region.locations.push(location);
  }

  // console.log(`loaded ${count} locations.`);
  return regionsHash;
}
