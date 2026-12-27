# State lives in the R2 bucket weather-tfstate (S3-compatible API). The
# endpoint and keys come from the environment, so nothing account-specific is
# committed:
#   AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY  an R2 API token for the bucket
#   AWS_ENDPOINT_URL_S3  https://<account id>.r2.cloudflarestorage.com
# R2 is not AWS, hence the skip_* flags. Two applies never overlap: the
# workflow's concurrency group (and use_lockfile, R2 supports the
# conditional writes it needs).
terraform {
  backend "s3" {
    bucket = "weather-tfstate"
    key    = "cloudflare/terraform.tfstate"
    region = "auto"

    use_path_style              = true
    use_lockfile                = true
    skip_credentials_validation = true
    skip_metadata_api_check     = true
    skip_region_validation      = true
    skip_requesting_account_id  = true
    skip_s3_checksum            = true
  }
}
