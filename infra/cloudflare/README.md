# Cloudflare zone as code

Terraform for `weekendwanderings.com`: what protects the API before a
request reaches the Worker. The Worker itself (routes, custom domains, KV,
rate-limit bindings) stays in `wrangler.toml`; nothing here touches it.

| File | What |
| --- | --- |
| `waf.tf` | Custom rules: API calls without a token, methods the API doesn't use, scanner paths |
| `ratelimit.tf` | Over 60 requests in 10 s from one IP to an API host → blocked for 10 s |
| `bots.tf` | Bot Fight Mode |
| `zone.tf` | Zone settings (HTTPS only, TLS 1.2+, security level, browser check) |
| `dns.tf` | The web app's CNAME to Render (DNS only) |
| `turnstile.tf` | The web app's invisible Turnstile widgets and their hostnames |
| `notifications.tf` | HTTP DDoS alert (off until the plan is known to offer it) |
| `imports.tf` | Adopts what already existed; ids are looked up at plan time |

Free plan limits: 5 custom rules, 1 rate-limit rule (10 s period and
timeout). Requests blocked here never reach the Worker, so they don't count
toward Workers Free's 100k requests a day.

## Setup (once)

1. **R2 bucket** `weather-tfstate` (dashboard → R2), then an R2 API token with
   Object Read & Write on that bucket only. Its access key id and secret are
   `R2_STATE_ACCESS_KEY_ID` / `R2_STATE_SECRET_ACCESS_KEY`.
2. **API token** `CLOUDFLARE_INFRA_API_TOKEN` (My Profile → API Tokens →
   Custom), limited to this account and the zone:
   - Zone: Zone Read, Zone Settings Edit, DNS Edit, Zone WAF Edit, Bot
     Management Edit
   - Account: Turnstile Edit, Notifications Edit, Account Rulesets Read
3. Add both (and optionally `CLOUDFLARE_ALERT_EMAIL`) as GitHub secrets:
   repository secrets for the PR plan, environment `production` for apply.

## Running it

From a laptop:

```bash
cd infra/cloudflare
export CLOUDFLARE_API_TOKEN=…            # the infra token
export AWS_ACCESS_KEY_ID=… AWS_SECRET_ACCESS_KEY=…   # the R2 token
export AWS_ENDPOINT_URL_S3=https://<account id>.r2.cloudflarestorage.com
terraform init
terraform plan
```

In CI: a pull request touching `infra/` shows the plan in the job summary;
**Actions → Cloudflare infra → Run workflow**, typing `apply`, applies it.

## First run: adopt what exists

The first plan imports the zone's existing records, rulesets, Bot
Management, zone settings and Turnstile widgets. Before the first apply,
read it: any `~ update in-place` on an imported resource is a difference
between the dashboard and this code. Change the code to match the dashboard
unless the change is wanted. New resources (`+ create`) are the new WAF and
rate-limit rules.

## Checking the rules

From a home connection (Bot Fight Mode challenges curl from cloud IPs such as
GitHub's runners):

```bash
curl -si https://weather-api.weekendwanderings.com/geo | head -1     # 403 from Cloudflare
curl -si https://weather-api.weekendwanderings.com/health | head -1  # 200
```

Then open the app: forecasts, passes and trip reports must still load.
Security → Events lists what each rule blocked.
