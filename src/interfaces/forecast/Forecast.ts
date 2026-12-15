import Alert from './Alert';
import DailyForecastWithHours from './DailyForecastWithHours';

interface Forecast {
  latitude: number;
  longitude: number;
  description: string;
  /** IANA zone of the location, e.g. America/Los_Angeles */
  timezone?: string;
  /** Hours from UTC at the time of the request, e.g. -8 */
  tzoffset?: number;
  days: DailyForecastWithHours[];
  alerts: Alert[];
}

export default Forecast;
