import {
  fetchPassConditions,
  normalizePassCondition,
  parseWsdotDate
} from './passConditionsClient';

const snoqualmie = {
  DateUpdated: '/Date(1797375638000-0800)/',
  ElevationInFeet: 3022,
  MountainPassId: 11,
  MountainPassName: 'Snoqualmie Pass I-90',
  RestrictionOne: {
    RestrictionText: 'Traction Tires Advised,  Oversize Vehicles Prohibited. ',
    TravelDirection: 'Eastbound'
  },
  RestrictionTwo: { RestrictionText: '', TravelDirection: 'Westbound' },
  RoadCondition: 'Bare and wet',
  TemperatureInFahrenheit: 33,
  TravelAdvisoryActive: true,
  WeatherCondition: 'Overcast'
};

describe('parseWsdotDate', () => {
  it('reads WCF dates (ms are UTC; the offset is ignored)', () => {
    expect(parseWsdotDate('/Date(1797375638000-0800)/')).toBe(
      new Date(1797375638000).toISOString()
    );
    expect(parseWsdotDate('/Date(0)/')).toBe('1970-01-01T00:00:00.000Z');
  });

  it('reads ISO dates and rejects junk', () => {
    expect(parseWsdotDate('2026-12-15T23:00:38Z')).toBe(
      '2026-12-15T23:00:38.000Z'
    );
    expect(parseWsdotDate('soon')).toBeNull();
    expect(parseWsdotDate(null)).toBeNull();
  });
});

describe('normalizePassCondition', () => {
  it('cleans text and drops empty restrictions', () => {
    expect(normalizePassCondition(snoqualmie)).toEqual({
      id: 11,
      name: 'Snoqualmie Pass I-90',
      elevationFt: 3022,
      temperatureF: 33,
      weather: 'Overcast',
      roadCondition: 'Bare and wet',
      restrictions: [
        {
          direction: 'Eastbound',
          text: 'Traction Tires Advised, Oversize Vehicles Prohibited.'
        }
      ],
      travelAdvisory: true,
      updatedAt: new Date(1797375638000).toISOString()
    });
  });

  it('copes with missing fields', () => {
    expect(normalizePassCondition({ MountainPassId: 7 })).toEqual({
      id: 7,
      name: '',
      elevationFt: null,
      temperatureF: null,
      weather: '',
      roadCondition: '',
      restrictions: [],
      travelAdvisory: false,
      updatedAt: null
    });
  });
});

describe('fetchPassConditions', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  it('sends the access code and returns passes sorted by id', async () => {
    const fetchMock = jest.fn(async () =>
      Response.json([snoqualmie, { ...snoqualmie, MountainPassId: 1 }, {}])
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const passes = await fetchPassConditions('a b');
    expect(passes.map((p) => p.id)).toEqual([1, 11]);
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toContain(
      'AccessCode=a%20b'
    );
  });

  it('throws on an HTTP error or a body that is not a list', async () => {
    global.fetch = jest.fn(
      async () => new Response('no', { status: 401 })
    ) as unknown as typeof fetch;
    await expect(fetchPassConditions('x')).rejects.toThrow('HTTP 401');

    global.fetch = jest.fn(async () =>
      Response.json({ Message: 'error' })
    ) as unknown as typeof fetch;
    await expect(fetchPassConditions('x')).rejects.toThrow('unexpected');
  });
});
