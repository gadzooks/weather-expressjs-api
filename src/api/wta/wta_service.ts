// WTA Trip Report Service (Express/Lambda): wtaClient + in-memory cache

import * as cacheManager from '../../utils/cache/cacheManager';
import {
  TripReportResponse,
  WtaQueryParams
} from '../../interfaces/wta/TripReport';
import { fetchTripReports, getWtaCacheKey } from './wtaClient';

export async function getTripReports(
  params: WtaQueryParams
): Promise<TripReportResponse> {
  const cacheKey = getWtaCacheKey(params);

  // Check cache first
  const cached = cacheManager.get<TripReportResponse>(cacheKey);
  if (cached) {
    console.log(`WTA cache hit: ${cacheKey}`);
    return cached;
  }

  console.log(`WTA cache miss: ${cacheKey}, fetching from WTA...`);

  const result = await fetchTripReports(params);

  // Cache the result with custom TTL (30 minutes)
  cacheManager.set(cacheKey, result);

  return result;
}

export function clearWtaCache(): number {
  const keys = cacheManager.getKeys().filter((k) => k.startsWith('wta:'));
  keys.forEach((key) => cacheManager.del(key));
  console.log(`WTA cache cleared: ${keys.length} keys removed`);
  return keys.length;
}
