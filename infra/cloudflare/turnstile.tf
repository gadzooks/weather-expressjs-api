# The invisible Turnstile widgets the web app solves before it gets an API
# session (weather-react src/api/session.ts). A hostname missing here makes
# the challenge fail there.
resource "cloudflare_turnstile_widget" "staging" {
  account_id = var.account_id
  name       = "weather-staging"
  mode       = "invisible"
  region     = "world"
  domains = [
    "beta-weather-react.onrender.com",
    "dev-weather-react.onrender.com",
    "localhost",
  ]
}

resource "cloudflare_turnstile_widget" "prod" {
  account_id = var.account_id
  name       = "weather-prod"
  mode       = "invisible"
  region     = "world"
  domains = [
    "weather-react.onrender.com",
    "weather.weekendwanderings.com",
  ]
}
