// forecastAssembler.test.ts

import 'jest';
import Forecast from '../../interfaces/forecast/Forecast';
import { RegionHash } from '../../interfaces/geo/Region';
import { Location } from '../../interfaces/geo/Location';
import {
  buildForecastForAllRegions,
  initializeForecastResponse,
  isForecastCurrent
} from './forecastAssembler';

const loc = (name: string, region: string): Location => ({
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
  }
};

const forecastFor = (date: string) =>
  ({ days: [{ datetime: date }], alerts: [] }) as unknown as Forecast;

describe('buildForecastForAllRegions', () => {
  it('normalizes every location and skips ones that fail', async () => {
    const fetcher = jest.fn(async (l: Location) => {
      if (l.name === 'bellevue') throw new Error('boom');
      return forecastFor('2026-12-04');
    });
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    const result = await buildForecastForAllRegions(regionHash, fetcher);

    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(result.locations.allIds).toEqual(['seattle']);
    expect(result.regions.allIds).toEqual(['cities']);
    expect(result.dates).toEqual(['2026-12-04']);
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });

  it('ignores null responses', async () => {
    const result = await buildForecastForAllRegions(
      regionHash,
      async () => null
    );
    expect(result.locations.allIds).toEqual([]);
  });
});

describe('isForecastCurrent', () => {
  it('is true when the first date is today (UTC)', () => {
    const fr = initializeForecastResponse();
    fr.dates = [new Date().toISOString().split('T')[0]];
    expect(isForecastCurrent(fr)).toBe(true);
  });

  it('is false for empty or stale dates', () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const fr = initializeForecastResponse();
    expect(isForecastCurrent(fr)).toBe(false);
    fr.dates = ['2000-01-01'];
    expect(isForecastCurrent(fr)).toBe(false);
    logSpy.mockRestore();
  });
});
