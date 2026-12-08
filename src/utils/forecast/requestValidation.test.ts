// requestValidation.test.ts

import 'jest';
import { RegionHash } from '../../interfaces/geo/Region';
import { validateHourlyRequest } from './requestValidation';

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
