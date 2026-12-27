# One rate-limit rule (Free plan: 1 rule, 10 s period and timeout, counted per
# IP and data centre). Generous on purpose: it stops floods at the edge, and
# the Worker's own limits (wrangler.toml) do the fine-grained work.
resource "cloudflare_ruleset" "rate_limit" {
  zone_id = local.zone_id
  name    = "default"
  kind    = "zone"
  phase   = "http_ratelimit"

  rules = [
    {
      ref         = "api_flood"
      description = "API: over 60 requests in 10 s from one IP"
      action      = "block"
      expression  = "(http.host in {${local.api_hosts}})"
      ratelimit = {
        characteristics     = ["cf.colo.id", "ip.src"]
        period              = 10
        requests_per_period = 60
        mitigation_timeout  = 10
      }
    },
  ]
}
