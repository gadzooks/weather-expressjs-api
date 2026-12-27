# Custom WAF rules (Free plan: at most 5). Blocked requests stop at the edge:
# they never reach the Worker, so they don't count toward Workers Free's
# 100k requests a day and cost nothing.
#
# No managed challenge on the API hosts: the app calls them with fetch(),
# which can't answer one.
resource "cloudflare_ruleset" "waf" {
  zone_id = local.zone_id
  name    = "default"
  kind    = "zone"
  phase   = "http_request_firewall_custom"

  rules = [
    {
      ref         = "api_requires_token"
      description = "API: block calls without a token (the Worker would answer 401)"
      action      = "block"
      expression = join(" ", [
        "(http.host in {${local.api_hosts}}",
        "and http.request.method ne \"OPTIONS\"",
        "and not http.request.uri.path in {\"/\" \"/health\"}",
        "and not starts_with(http.request.uri.path, \"/auth/\")",
        "and not any(lower(http.request.headers.names[*])[*] eq \"authorization\"))",
      ])
    },
    {
      ref         = "api_methods"
      description = "API: block methods it doesn't use"
      action      = "block"
      expression = join(" ", [
        "(http.host in {${local.api_hosts}}",
        "and not http.request.method in {\"GET\" \"HEAD\" \"POST\" \"PUT\" \"DELETE\" \"OPTIONS\"})",
      ])
    },
    {
      ref         = "scanner_paths"
      description = "Block common vulnerability-scanner paths"
      action      = "block"
      expression = join(" ", [
        "(ends_with(http.request.uri.path, \".php\")",
        "or starts_with(http.request.uri.path, \"/wp-\")",
        "or starts_with(http.request.uri.path, \"/.env\")",
        "or starts_with(http.request.uri.path, \"/.git\"))",
      ])
    },
  ]
}
