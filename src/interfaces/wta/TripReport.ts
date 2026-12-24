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
