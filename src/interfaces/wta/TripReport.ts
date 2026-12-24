// WTA Trip Report interfaces

export interface TripReportAuthor {
  name: string;
  profileUrl: string;
}

export interface TripReport {
  id: string;
  title: string;
  date: string;
  trailName: string;
  region: string;
  subregion: string;
  author: TripReportAuthor;
  photoCount: number;
  thumbnailUrl: string | null;
  conditions: string[];
  helpfulCount: number;
  body: string;
  reportUrl: string;
  /**
   * The hikes in the report's "Trails Hiked" section. Missing while the
   * report is still being looked up (see src/worker/wtaTrails.ts); [] when it
   * names none.
   */
  trails?: Trail[];
}

/** A WTA hike, as the frontend needs it for avalanche danger */
export interface Trail {
  /** WTA hike slug: /go-hiking/hikes/<slug> */
  slug: string;
  /** As WTA titles it */
  name: string;
  /** Trailhead */
  lat: number;
  lon: number;
  /** "Highest Point" */
  topFt: number;
  /** "Elevation Gain" (0 when the page has none) */
  gainFt: number;
  /**
   * "Length", one way: half a round trip or loop. Absent when the page
   * gives none or only an area's total ("miles of trails"), and on hikes
   * stored before it was read.
   */
  oneWayMi?: number;
  /**
   * The hike's route in OpenStreetMap and the open steep slopes above it,
   * from the nightly terrain job (src/terrain). Only for a confident match;
   * added when the response is built, never stored with the report.
   */
  terrain?: TrailTerrain;
}

/** Points of the compass a slope faces */
export type Aspect = 'N' | 'NE' | 'E' | 'SE' | 'S' | 'SW' | 'W' | 'NW';

export interface TrailTerrain {
  /** The route found, one way */
  lengthMi: number;
  /** Named trails it follows, longest first (at most 3) */
  along: string[];
  /**
   * Open steep slopes (30–55°, little forest) that could send an avalanche
   * onto the route. Absent when the route was too big to work out. A route
   * with none is not shown to be safe: the model misses some terrain.
   */
  exposure?: {
    /** Route length such a slope could reach, one way, and its share */
    exposedMi: number;
    exposedShare: number;
    /** Route length across such slopes */
    crossesMi: number;
    /** Their area, hectares: in all, and by the way they face */
    startHa: number;
    startHaByAspect: Partial<Record<Aspect, number>>;
    /** Their elevation range, feet */
    startFt?: [number, number];
  };
}

export interface TripReportResponse {
  totalCount: number;
  page: number;
  pageSize: number;
  reports: TripReport[];
}

export interface WtaQueryParams {
  region: string;
  subregion?: string;
  page?: number;
}
