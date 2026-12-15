// requestValidation.test.ts

import 'jest';
import { RegionHash } from '../../interfaces/geo/Region';
import {
  pointLocation,
  validateHourlyRequest,
  validatePointRequest
} from './requestValidation';

const regionHash: RegionHash = {
  cities: {
    name: 'cities',
    description: 'Cities',
    locations: [
      {
        name: 'seattle',
        region: 'cities',
        description: 'Seattle',
        latitude: 0,
        longitude: 0
      }
    ]
  }
};

const validate = (query: Record<string, unknown>) =>
  validateHourlyRequest(regionHash, query, '/forecasts/hourly/real');

describe('validateHourlyRequest', () => {
  it('accepts a known location and optional date range', () => {
    const result = validate({
      location: 'seattle',
      startDate: '2026-01-01',
      endDate: '2026-01-02'
    });
    expect(result).toMatchObject({
      ok: true,
      startDate: '2026-01-01',
      endDate: '2026-01-02'
    });
  });

  it('400s when location is missing, with an endpoint-specific example', () => {
    const result = validate({});
    expect(result).toMatchObject({
      ok: false,
      status: 400,
      body: { example: '/forecasts/hourly/real?location=san_juan' }
    });
  });

  it('404s for unknown locations and lists the valid ones', () => {
    expect(validate({ location: 'nowhere' })).toMatchObject({
      ok: false,
      status: 404,
      body: { availableLocations: ['seattle'] }
    });
  });

  it.each([
    [{ startDate: 'bad' }, 'Invalid startDate format'],
    [{ endDate: '2026-1-1' }, 'Invalid endDate format'],
    [{ startDate: '2026-01-05', endDate: '2026-01-01' }, 'Invalid date range']
  ])('400s for bad dates %j', (dates, error) => {
    expect(validate({ location: 'seattle', ...dates })).toMatchObject({
      ok: false,
      status: 400,
      body: { error }
    });
  });
});

describe('validatePointRequest', () => {
  const validatePoint = (query: Record<string, unknown>) =>
    validatePointRequest(query, '/forecasts/point/real');

  it('rounds to 2 decimals and names the location after the rounded values', () => {
    expect(validatePoint({ lat: '47.6062', lon: '-122.3321' })).toEqual({
      ok: true,
      includeHours: true,
      location: {
        name: 'point_47.61_-122.33',
        region: 'point',
        description: 'Current location',
        latitude: 47.61,
        longitude: -122.33
      }
    });
  });

  it('gives nearby points the same name', () => {
    expect(pointLocation(47.6062, -122.3321).name).toBe(
      pointLocation(47.6149, -122.3298).name
    );
    expect(pointLocation(-0.001, 0.004).name).toBe('point_0.00_0.00');
    expect(pointLocation(47.6, -122).name).toBe('point_47.60_-122.00');
  });

  it.each([
    [{ lat: '90', lon: '180' }],
    [{ lat: '-90', lon: '-180' }],
    [{ lat: ' 47.5 ', lon: '+12' }],
    [{ lat: '.5', lon: '5.' }]
  ])('accepts %j', (query) => {
    expect(validatePoint(query)).toMatchObject({ ok: true });
  });

  it('hours=0 drops hourly data; hours=1 keeps it', () => {
    const q = { lat: '1', lon: '2' };
    expect(validatePoint({ ...q, hours: '0' })).toMatchObject({
      includeHours: false
    });
    expect(validatePoint({ ...q, hours: '1' })).toMatchObject({
      includeHours: true
    });
  });

  it.each([
    [{}, 'Missing required parameter: lat and lon'],
    [{ lat: '47' }, 'Missing required parameter: lat and lon'],
    [{ lat: '90.01', lon: '0' }, 'Invalid lat'],
    [{ lat: '-91', lon: '0' }, 'Invalid lat'],
    [{ lat: '', lon: '0' }, 'Invalid lat'],
    [{ lat: 'abc', lon: '0' }, 'Invalid lat'],
    [{ lat: '0x10', lon: '0' }, 'Invalid lat'],
    [{ lat: '1e1', lon: '0' }, 'Invalid lat'],
    [{ lat: 'Infinity', lon: '0' }, 'Invalid lat'],
    [{ lat: '0', lon: '180.5' }, 'Invalid lon'],
    [{ lat: '0', lon: 'NaN' }, 'Invalid lon'],
    [{ lat: '0', lon: '1', hours: 'none' }, 'Invalid hours']
  ])('400s for %j', (query, error) => {
    expect(validatePoint(query)).toMatchObject({
      ok: false,
      status: 400,
      body: { error }
    });
  });
});
