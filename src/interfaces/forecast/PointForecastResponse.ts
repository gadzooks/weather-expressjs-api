import { Location } from '../geo/Location';
import Alert from './Alert';
import DailyForecastWithHours from './DailyForecastWithHours';

/** GET /forecasts/point/real: like LocationForecastResponse, without region */
export interface PointForecastResponse {
  location: Location;
  /** `hours` is left out for `?hours=0` */
  forecast: DailyForecastWithHours[];
  alerts: Alert[];
  metadata: {
    cached: boolean;
    endpoint: string;
    expiresAt?: number;
    /** IANA zone of the point (it may not be in America/Los_Angeles) */
    timezone?: string;
    tzoffset?: number;
  };
}
