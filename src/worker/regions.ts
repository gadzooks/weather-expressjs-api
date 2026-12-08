// Region config bundled into the Worker (parsed once per isolate).
import regionsYml from '../config/regions.yml';
import locationsYml from '../config/locations.yml';
import { parseRegions } from '../utils/forecast/regionParser';
import { RegionHash } from '../interfaces/geo/Region';

export const regionHash: RegionHash = parseRegions(regionsYml, locationsYml);
