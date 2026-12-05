// visualCrossingClient.test.ts

import 'jest';
import {
  buildForecastUrl,
  createVisualCrossingClient,
  VC_URL
} from './visualCrossingClient';

const location = {
  name: 'seattle',
  region: 'cities',
  description: 'Seattle',
  latitude: 47.6,
  longitude: -122.3
};

describe('visualCrossingClient', () => {
  const originalFetch = global.fetch;
  let logSpy: jest.SpyInstance;

  beforeEach(() => {
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    global.fetch = originalFetch;
    logSpy.mockRestore();
  });

  it('builds the URL from coordinates and key', () => {
    const url = buildForecastUrl(location, 'KEY');
    expect(url.startsWith(`${VC_URL}47.6,-122.3?key=KEY&include=`)).toBe(true);
  });

  it('passes fetchInit through and returns parsed JSON', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ days: [] })
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const client = createVisualCrossingClient({
      apiKey: 'SECRET',
      fetchInit: { cf: { cacheTtl: 60 } }
    });
    await expect(client.getForecast(location)).resolves.toEqual({ days: [] });

    const [, init] = fetchMock.mock.calls[0];
    expect(init.cf).toEqual({ cacheTtl: 60 });
    expect(init.signal).toBeDefined();
    // API key is masked in logs
    expect(logSpy.mock.calls[0][0]).not.toContain('SECRET');
  });

  it('throws on non-OK responses', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 429,
      statusText: 'Too Many Requests'
    }) as unknown as typeof fetch;

    const client = createVisualCrossingClient({ apiKey: 'k' });
    await expect(client.getForecast(location)).rejects.toThrow('429');
  });
});
