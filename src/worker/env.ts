// Bindings and vars available to the Worker (see wrangler.toml).
export interface Env {
  ENVIRONMENT: string;
  CACHE_TTL_HOURS: string;
  ALLOWED_ORIGINS: string;
  /** Part of every edge-cache key; bump to invalidate globally */
  CACHE_VERSION?: string;
  VC_API_KEY?: string; // secret
  GLOBAL_RATE_LIMITER?: RateLimit;
  FORECAST_RATE_LIMITER?: RateLimit;
}
