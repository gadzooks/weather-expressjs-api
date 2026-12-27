# Bot Fight Mode (Free plan). It sends a managed challenge to some clients
# it thinks are bots, such as curl from GitHub's runners; the Worker deploy's
# smoke test copes (docs/CI-CD.md). Free has no per-path exemption.
resource "cloudflare_bot_management" "this" {
  zone_id    = local.zone_id
  fight_mode = true
}
