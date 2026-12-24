// Parsers for trip report and hike pages, on pages saved from wta.org on
// 2026-12-23 and trimmed to the parts read (scratch script: the <body> tag,
// Trails Hiked, the JSON-LD and the hike stats).
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  fetchHike,
  fetchTrailsHiked,
  isReportId,
  oneWayMiles,
  parseHikePage,
  parseTrailsHiked
} from './wtaTrails';

const page = (name: string) =>
  readFileSync(join(__dirname, '__fixtures__', `${name}.html`), 'utf8');

describe('parseTrailsHiked', () => {
  it('reads the one hike of the Mailbox Peak report', () => {
    expect(parseTrailsHiked(page('report-mailbox'))).toEqual([
      { slug: 'mailbox-peak-old-trail', name: 'Mailbox Peak - Old Trail' }
    ]);
  });

  it('reads two hikes, in order', () => {
    expect(parseTrailsHiked(page('report-two-trails'))).toEqual([
      { slug: 'lake-valhalla', name: 'Lake Valhalla via Smithbrook' },
      { slug: 'mt.-mccausland', name: 'Mount McCausland' }
    ]);
  });

  it('gives [] for a report that names no WTA hike', () => {
    expect(parseTrailsHiked(page('report-no-trails'))).toEqual([]);
  });

  it('throws for a page that is not a trip report', () => {
    expect(() => parseTrailsHiked('<html><body>Error</body></html>')).toThrow(
      'Not a WTA trip-report page'
    );
    expect(() => parseTrailsHiked(page('hike-mount-si'))).toThrow();
  });
});

describe('parseHikePage', () => {
  it('reads the trailhead, highest point and gain', () => {
    expect(
      parseHikePage(page('hike-mount-si'), { slug: 'mount-si', name: 'x' })
    ).toEqual({
      slug: 'mount-si',
      name: 'Mount Si',
      lat: 47.4879799075,
      lon: -121.723121166,
      topFt: 3900,
      gainFt: 3150,
      oneWayMi: 4
    });
    expect(
      parseHikePage(page('hike-mailbox-peak-old-trail'), {
        slug: 'mailbox-peak-old-trail',
        name: 'x'
      })
    ).toEqual({
      slug: 'mailbox-peak-old-trail',
      name: 'Mailbox Peak - Old Trail',
      lat: 47.4674166667,
      lon: -121.67485,
      topFt: 4822,
      gainFt: 4000,
      oneWayMi: 2.7
    });
  });

  it('reads the length one way', () => {
    expect(oneWayMiles('8.0 miles, roundtrip')).toBe(4);
    expect(oneWayMiles(' 3.5 miles, one-way ')).toBe(3.5);
    expect(oneWayMiles('1 mile, one-way')).toBe(1);
    expect(oneWayMiles('12.0 miles of trails')).toBeUndefined();
    expect(oneWayMiles('')).toBeUndefined();
  });

  it('gives null for a hike page without coordinates or high point', () => {
    expect(
      parseHikePage(page('hike-first-creek'), {
        slug: 'first-creek',
        name: 'First Creek'
      })
    ).toBeNull();
  });

  it('throws for a page that is not a hike', () => {
    expect(() =>
      parseHikePage(page('report-mailbox'), { slug: 's', name: 'n' })
    ).toThrow('Not a WTA hike page');
  });
});

describe('fetching', () => {
  const fetchMock = jest.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock;
  });

  it('only fetches report ids it recognises', async () => {
    expect(isReportId('trip_report-2026-12-23.192810312455')).toBe(true);
    expect(isReportId('https://example.com/x')).toBe(false);
    await expect(fetchTrailsHiked('../evil')).rejects.toThrow('Bad report id');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fetches the report and hike pages', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(page('report-mailbox')))
      .mockResolvedValueOnce(new Response(page('hike-mailbox-peak-old-trail')));
    const [ref] = await fetchTrailsHiked('trip_report-2026-12-23.192810312455');
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://www.wta.org/go-hiking/trip-reports/trip_report-2026-12-23.192810312455'
    );
    expect((await fetchHike(ref))?.topFt).toBe(4822);
    expect(fetchMock.mock.calls[1][0]).toBe(
      'https://www.wta.org/go-hiking/hikes/mailbox-peak-old-trail'
    );
  });

  it('throws on an HTTP error', async () => {
    fetchMock.mockResolvedValueOnce(new Response('busy', { status: 503 }));
    await expect(
      fetchHike({ slug: 'mount-si', name: 'Mount Si' })
    ).rejects.toThrow('WTA 503');
  });
});
