// configParser.ts

import fs from 'fs';
import path from 'path';

import { RegionHash } from '../../interfaces/geo/Region';
import { parseRegions } from './regionParser';

export { parseRegions };

const configDir = 'config';
const locationFileName = 'locations.yml';
const regionFileName = 'regions.yml';

function readConfigFile(fileName: string): string {
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  return fs.readFileSync(
    path.resolve(__dirname, `../../${configDir}/` + fileName),
    'utf8'
  );
}

/**
 * Node entry point: reads the YAML config from disk (dist/config or src/config)
 * and builds the RegionHash. Used by the Express/Lambda app.
 */
export function loadRegions(): RegionHash {
  return parseRegions(
    readConfigFile(regionFileName),
    readConfigFile(locationFileName)
  );
}
