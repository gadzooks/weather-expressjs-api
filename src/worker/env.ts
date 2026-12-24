// Bindings and vars available to the Worker (see wrangler.toml).
export interface Env {
  ENVIRONMENT: string;
  CACHE_TTL_HOURS: string;
  ALLOWED_ORIGINS: string;
  /** Part of every edge-cache key; bump to invalidate globally */
  CACHE_VERSION?: string;
  VC_API_KEY?: string; // secret
  /** WSDOT Traveler API access code, for GET /passes */
  WSDOT_ACCESS_CODE?: string; // secret

  /** "required": API routes need a session token; "off" (default): open */
  AUTH_MODE?: string;
  /** Session token lifetime (default 60) */
  SESSION_TTL_MINUTES?: string;
  /**
   * Hostnames a Turnstile challenge may be solved on (comma-separated).
   * Default: the hostnames of ALLOWED_ORIGINS.
   */
  TURNSTILE_HOSTNAMES?: string;
  TURNSTILE_SECRET_KEY?: string; // secret
  SESSION_SIGNING_KEY?: string; // secret

  /** Trip reports' trails (src/worker/wtaTrails.ts) */
  WTA?: KVNamespace;

  GLOBAL_RATE_LIMITER?: RateLimit;
  FORECAST_RATE_LIMITER?: RateLimit;
  SESSION_RATE_LIMITER?: RateLimit;
}
