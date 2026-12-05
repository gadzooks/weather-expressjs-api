// responseCache.test.ts

import 'jest';
import { getOrBuildForecastResponse, ResponseCache } from './responseCache';
import { initializeForecastResponse } from '../../api/weather/forecastAssembler';
import { ForecastResponse } from '../../interfaces/forecast/ForecastResponse';

const today = () => new Date().toISOString().split('T')[0];

function responseWithDate(date: string): ForecastResponse {
  const fr = initializeForecastResponse();
  fr.dates = [date];
  return fr;
}

function memoryCache(initial?: ForecastResponse) {
  const store = new Map<string, unknown>();
  if (initial) store.set('k', initial);
  const get = jest.fn(async (key: string) => store.get(key) ?? null);
  const set = jest.fn(async (key: string, data: unknown) => {
    store.set(key, data);
  });
  const cache = { get, set } as unknown as ResponseCache;
  return cache;
}

describe('getOrBuildForecastResponse', () => {
  let logSpy: jest.SpyInstance;
  beforeEach(() => {
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => logSpy.mockRestore());

  it('returns a current cached response without building', async () => {
    const cached = responseWithDate(today());
    const cache = memoryCache(cached);
    const build = jest.fn();

    await expect(
      getOrBuildForecastResponse(cache, 'k', 3, build)
    ).resolves.toBe(cached);
    expect(build).not.toHaveBeenCalled();
    expect(cache.set).not.toHaveBeenCalled();
  });

  it('rebuilds and stores on a miss', async () => {
    const cache = memoryCache();
    const fresh = responseWithDate(today());
    const build = jest.fn().mockResolvedValue(fresh);

    await expect(
      getOrBuildForecastResponse(cache, 'k', 3, build)
    ).resolves.toBe(fresh);
    expect(cache.set).toHaveBeenCalledWith('k', fresh, 3);
  });

  it('rebuilds when the cached response is stale', async () => {
    const cache = memoryCache(responseWithDate('2000-01-01'));
    const fresh = responseWithDate(today());
    const build = jest.fn().mockResolvedValue(fresh);

    await expect(
      getOrBuildForecastResponse(cache, 'k', 3, build)
    ).resolves.toBe(fresh);
    expect(build).toHaveBeenCalledTimes(1);
  });

  it('does not store a response rejected by shouldCache', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const cache = memoryCache();
    const fresh = responseWithDate(today());

    await getOrBuildForecastResponse(
      cache,
      'k',
      3,
      async () => fresh,
      () => false
    );

    expect(cache.set).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });
});
