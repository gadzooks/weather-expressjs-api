data "cloudflare_zone" "main" {
  filter = {
    name = var.zone_name
  }
}

locals {
  zone_id = data.cloudflare_zone.main.zone_id

  # For rule expressions: {"a" "b"}
  api_hosts = join(" ", [for h in var.api_hostnames : "\"${h}\""])

  # Zone-wide settings kept in code. They apply to every proxied hostname in
  # the zone; review a plan that changes one.
  zone_settings = {
    always_use_https = "on"
    min_tls_version  = "1.2"
    security_level   = "medium"
    browser_check    = "on"
  }
}

resource "cloudflare_zone_setting" "this" {
  for_each   = local.zone_settings
  zone_id    = local.zone_id
  setting_id = each.key
  value      = each.value
}
