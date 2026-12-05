// Bindings and vars available to the Worker (see wrangler.toml).
export interface Env {
  ENVIRONMENT: string;
  CACHE_TTL_HOURS: string;
  ALLOWED_ORIGINS: string;
  VC_API_KEY?: string; // secret
}
