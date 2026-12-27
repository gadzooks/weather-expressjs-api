terraform {
  required_version = ">= 1.10"

  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5.30"
    }
  }
}

# Reads CLOUDFLARE_API_TOKEN from the environment (see README.md for the
# permissions it needs).
provider "cloudflare" {}
