# CI/CD

The API runs as a Cloudflare Worker in two environments. Changes are pushed
straight to master (no PR needed); every push runs the full test suite and,
when it passes, deploys to staging. Prod is a manual promotion of whatever
staging runs.

```
push to master ─► CI ─► staging deploy ─► smoke test ─(fail)─► auto-rollback
                                │
"Deploy Worker" run (type "deploy") ─► gate: last successful staging SHA ─► prod deploy of that SHA ─► smoke test ─(fail)─► auto-rollback
```

| Environment | API | Frontend | Deployed by |
|---|---|---|---|
| staging | `https://staging-weather-api.weekendwanderings.com` | `dev-weather-react.onrender.com` | Every push to master that changes Worker files, after CI passes |
| prod | `https://weather-api.weekendwanderings.com` | `weather.weekendwanderings.com` | Manual run of *Deploy Worker* (type `deploy`) |

## Workflows

### `ci.yml`: the test suite

Runs on pull requests (in practice, Dependabot's) and is called by
`deploy-worker.yml` before every staging deploy.

| Job | What it runs | Required to merge a PR |
|---|---|---|
| `test` | `yarn lint`, `yarn tsc -p tsconfig.json`, `yarn test:coverage` (Jest, shared core) | ✅ |
| `security` | `yarn audit`, Trivy filesystem scan (report only, never fails) | ✅ |
| `worker` | `yarn cf:typecheck`, `yarn cf:test:coverage` (Vitest in workerd), `wrangler deploy --dry-run` for staging and prod | — |

**Coverage floors.** Both test runs fail when coverage drops below the floor:
Jest in `jest.config.js` (`coverageThreshold`, shared core only) and Vitest in
`vitest.config.mts` (`coverage.thresholds`, `src/worker` only). The floors are
set at the coverage when they were added, rounded down. Raise them when you add
tests.

### `deploy-worker.yml`: staging and prod deploys

- **Push to master** (when `src/`, `scripts/`, `wrangler.toml`, the package
  files, tsconfigs, test configs or either workflow change): the `ci` job runs
  `ci.yml`; if it passes, `deploy` runs typecheck, Worker tests,
  `wrangler deploy --env staging` and the smoke test in the GitHub environment
  `qa`. Docs-only pushes run nothing.
- **Manual run** (Actions → *Deploy Worker* → Run workflow on master, type
  `deploy`): the `gate` job finds the newest `qa` deployment whose status is
  `success` and checks that its commit is on master. Its job summary shows that
  commit, when it reached staging, and any master commits that will **not**
  ship. `deploy` then checks out that commit and deploys it to prod in the
  `production` environment. That environment has no required reviewer (removed
  2026-12-26, so the nightly terrain job can use it); it accepts only
  `master`. Typing `deploy` is the confirmation, so read what staging runs
  first; the gate summary says what shipped.

So prod only ever gets a commit that passed CI, deployed to staging, and passed
the staging smoke test. To ship something newer, push it and wait for its
staging deploy to go green first.

**Smoke test:** `/health` 200 with the right `environment`, `/geo` and
`/forecasts/real` 401 without a token, preflight 204, and the deployed version
serving 100% of traffic (`wrangler deployments status`). Bot Fight Mode
challenges curl from GitHub's runners. When that happens, only the version
check runs.

**Auto-rollback:** if the smoke test fails after a successful
`wrangler deploy`, the job runs `wrangler rollback` to the previous version
and fails. The failed `qa` deployment is never picked by the prod gate.

**Secrets:** `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in the `qa` and
`production` environments. The token needs **Workers Editor** scoped to the
account (not just the zone), plus **Workers KV Storage · Edit**: a deploy
creates a KV namespace the first time an environment gets a new binding
(prod's first deploy with `WTA` failed with "Authentication error [code:
10000]" at `/storage/kv/namespaces` until the token had it). Worker secrets (`VC_API_KEY`,
`TURNSTILE_SECRET_KEY`, `SESSION_SIGNING_KEY`, `WSDOT_ACCESS_CODE`) are set once
per environment with `wrangler secret put` and never pass through CI.

### `terrain.yml`

Nightly (2:23am PST), and by hand (Actions → *Terrain per hike* → Run
workflow; `dry_run` only prints). Works out the OSM route and avalanche
terrain of new hikes into each Worker's KV, staging then prod, in the `qa`
and `production` environments with `deployment: false`, so it never counts
as a deploy for the prod gate.

Each environment uses `CLOUDFLARE_KV_TOKEN` (a token with only Account ·
Workers KV Storage · Edit) if it has one, else its `CLOUDFLARE_API_TOKEN`.
An environment whose token can't reach KV skips with a notice. Since
2026-12-26 both deploy tokens reach KV, so neither environment needs
`CLOUDFLARE_KV_TOKEN`. If a token is replaced without KV Edit, give it KV
Edit, or add a KV-only token with
`gh secret set CLOUDFLARE_KV_TOKEN --env <qa|production>` (Cloudflare → My
Profile → API Tokens → Create Token → Custom token → Account · Workers KV
Storage · Edit, this account).

Prod's KV starts empty and fills as people open trip reports there; the job
only works out hikes already in KV.

### `dependabot-auto-merge.yml`

Auto-approves Dependabot PRs and merges them once the required checks pass. See
[DEPENDABOT.md](DEPENDABOT.md).

## Master ruleset

Settings → Rules → Rulesets → `master`: PRs with the `test` and `security`
checks are required, except for repository admins, who bypass the ruleset and
push directly. Force pushes and deletion are blocked for everyone. See
[BRANCH-PROTECTION-SETUP.md](BRANCH-PROTECTION-SETUP.md).

## Development flow

```bash
# edit on master (or a local branch you fast-forward into master)
git commit        # pre-commit: lint-staged, Jest, Worker typecheck
git push          # pre-push: Worker tests. Then CI → staging deploy
# verify staging, then Actions → Deploy Worker → Run workflow (type "deploy")
# → read the gate summary
```

A PR is still fine for larger changes you want CI to check before they reach
staging.

## Rollback

- **Worker:** `npx wrangler rollback --env <staging|prod>`, or Dashboard →
  Workers → the Worker → Deployments.
- **Frontend:** redeploy the previous build on Render.

More detail (secret rotation, cache invalidation, Turnstile keys) is in the
runbook in [CLOUDFLARE-MIGRATION.md](CLOUDFLARE-MIGRATION.md#runbook).
