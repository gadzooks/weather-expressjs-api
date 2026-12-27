# Everything that existed before Terraform, adopted without being recreated.
# Ids are looked up at plan time, so no record or ruleset id is committed.

data "cloudflare_dns_records" "weather_app" {
  zone_id = local.zone_id
  type    = "CNAME"
  name = {
    exact = "weather.${var.zone_name}"
  }
}

data "cloudflare_rulesets" "zone" {
  zone_id = local.zone_id
}

locals {
  # A zone has at most one entry-point ruleset per phase; none yet means
  # Terraform creates it.
  existing_ruleset = {
    for r in data.cloudflare_rulesets.zone.rulesets : r.phase => r.id
    if r.kind == "zone"
  }
}

import {
  for_each = { for r in data.cloudflare_dns_records.weather_app.result : r.id => r }
  to       = cloudflare_dns_record.weather_app
  id       = "${local.zone_id}/${each.key}"
}

import {
  for_each = { for p, id in local.existing_ruleset : p => id if p == "http_request_firewall_custom" }
  to       = cloudflare_ruleset.waf
  id       = "zones/${local.zone_id}/${each.value}"
}

import {
  for_each = { for p, id in local.existing_ruleset : p => id if p == "http_ratelimit" }
  to       = cloudflare_ruleset.rate_limit
  id       = "zones/${local.zone_id}/${each.value}"
}

import {
  to = cloudflare_bot_management.this
  id = local.zone_id
}

import {
  for_each = local.zone_settings
  to       = cloudflare_zone_setting.this[each.key]
  id       = "${local.zone_id}/${each.key}"
}

# Site keys are public (the web app ships them)
import {
  to = cloudflare_turnstile_widget.staging
  id = "${var.account_id}/0x4AAAAAAGk4ITFEKE8PF9-e"
}

import {
  to = cloudflare_turnstile_widget.prod
  id = "${var.account_id}/0x4AAAAAAGm7yYB0QDKdjNZJ"
}
