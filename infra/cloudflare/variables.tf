variable "account_id" {
  description = "Cloudflare account id"
  type        = string
  default     = "dd97897d699a8aed8fcf745b85596bf4"
}

variable "zone_name" {
  description = "The zone that holds the API hostnames"
  type        = string
  default     = "weekendwanderings.com"
}

variable "api_hostnames" {
  description = "The Worker's custom domains (created by wrangler, not here)"
  type        = list(string)
  default = [
    "weather-api.weekendwanderings.com",
    "staging-weather-api.weekendwanderings.com",
  ]
}

variable "alert_email" {
  description = "Where Cloudflare sends notifications (GitHub secret, not committed)"
  type        = string
  default     = ""
}

variable "enable_ddos_alert" {
  description = "HTTP DDoS attack alert; turn on only if the zone's plan offers it"
  type        = bool
  default     = false
}
