# CI/CD

The API runs as a Cloudflare Worker in two environments. Every change takes
one automatic hop to staging; prod is deployed by hand.

| Environment | API | Frontend | Deployed by |
|---|---|---|---|
| staging | `https://staging-weather-api.weekendwanderings.com` | `dev-weather-react.onrender.com` | Every push to master that changes Worker files |
| prod | `https://weather-api.weekendwanderings.com` | `weather.weekendwanderings.com` | Manual run of *Deploy Worker*, approved in the `production` environment |

## Workflows

### `ci.yml`: pull requests to master

| Job | What it runs | Required to merge |
|---|---|---|
| `test` | `yarn lint`, `yarn tsc -p tsconfig.json`, `yarn test:coverage` (Jest, shared core) | ✅ |
| `security` | `yarn audit`, Trivy filesystem scan | ✅ |
| `worker` | `yarn cf:typecheck`, `yarn cf:test` (Vitest in workerd), `wrangler deploy --dry-run` for staging and prod | — |

Required checks are set in the repository ruleset for `master` (Settings →
Rules → Rulesets), which also requires a pull request.

### `deploy-worker.yml`: staging and prod deploys

- **Push to master** (when `src/`, `wrangler.toml`, `package.json`, `yarn.lock`,
  the Worker tsconfig, the Vitest config or this workflow change): typecheck,
  Worker tests, `wrangler deploy --env staging`, smoke test. Runs in the GitHub
  environment `qa`.
- **Manual run** (Actions → *Deploy Worker* → Run workflow on master, type
  `deploy`): the same steps for prod. Runs in the GitHub environment
  `production`, whose required reviewer approves each run.

**Smoke test:** `/health` 200 with the right `environment`, `/geo` and
`/forecasts/real` 401 without a token, preflight 204, and the deployed version
serving 100% of traffic (`wrangler deployments status`). Bot Fight Mode
challenges curl from GitHub's runners. When that happens, only the version
check runs.

**Secrets:** `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in the `qa` and
`production` environments. The token needs **Workers Editor** scoped to the
account (not just the zone). Worker secrets (`VC_API_KEY`,
`TURNSTILE_SECRET_KEY`, `SESSION_SIGNING_KEY`) are set once per environment
with `wrangler secret put` and never pass through CI.

### `dependabot-auto-merge.yml`

Auto-approves Dependabot PRs and merges them once the required checks pass. See
[DEPENDABOT.md](DEPENDABOT.md).

## Development flow

```bash
git checkout -b feature/my-change
# ... edit, then run the checks the pre-commit hook and CI run:
yarn lint && yarn test && yarn cf:typecheck && yarn cf:test
git push -u origin feature/my-change   # open a PR; CI runs
# merge → staging deploys automatically
# verify staging → Actions → Deploy Worker → Run workflow (type "deploy") → approve
```

## Rollback

- **Worker:** `npx wrangler rollback --env <staging|prod>`, or Dashboard →
  Workers → the Worker → Deployments.
- **Frontend:** redeploy the previous build on Render.

More detail (secret rotation, cache invalidation, Turnstile keys) is in the
runbook in [CLOUDFLARE-MIGRATION.md](CLOUDFLARE-MIGRATION.md#runbook).
