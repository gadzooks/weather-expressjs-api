# The web app. DNS only (grey cloud): Render serves it through its own CDN,
# so this zone's WAF rules don't apply to it. The Worker's records are made
# by wrangler (custom_domain routes) and are not managed here.
resource "cloudflare_dns_record" "weather_app" {
  zone_id = local.zone_id
  name    = "weather.${var.zone_name}"
  type    = "CNAME"
  content = "weather-react-static.onrender.com"
  proxied = false
  ttl     = 1
}
