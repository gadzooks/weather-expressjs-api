# HTTP DDoS attack alert by email. Off by default: check that the zone's plan
# offers it (Notifications → Add in the dashboard) before turning it on.
resource "cloudflare_notification_policy" "ddos_l7" {
  count      = var.enable_ddos_alert && var.alert_email != "" ? 1 : 0
  account_id = var.account_id
  name       = "HTTP DDoS attack on ${var.zone_name}"
  alert_type = "dos_attack_l7"
  enabled    = true
  mechanisms = {
    email = [{ id = var.alert_email }]
  }
}
