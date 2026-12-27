# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Documentation Index

- **[README.md](README.md)** - Quick start and commands
- **[CI/CD](docs/CI-CD.md)** - Workflows, staging/prod deploys, rollback
- **[Cloudflare Migration](docs/CLOUDFLARE-MIGRATION.md)** - Milestone log, decisions, and the runbook (secrets, Turnstile, cache, rotation)
- **[Dependabot](docs/DEPENDABOT.md)** - Automated dependency updates with auto-merge
- **[Cloudflare zone as code](infra/cloudflare/README.md)** - Terraform: WAF rules, edge rate limit, Bot Fight Mode, Turnstile widgets

## Project Overview

Weather REST API in TypeScript, running as a **Cloudflare Worker** built with
[Hono](https://hono.dev). It fetches forecasts from the Visual Crossing API for
the regions and locations in `src/config/*.yml`, normalizes them into a
Redux-like structure (byId/allIds), and scrapes WTA trip reports. The frontend
is the separate `weather-react` repo (Vite SPA on Render).

The API used to run on Express + AWS Lambda (SAM). That code was removed in
M11; the history is in `docs/CLOUDFLARE-MIGRATION.md`.

## Environments

|             | staging                                             | prod                                                                |
| ----------- | --------------------------------------------------- | ------------------------------------------------------------------- |
| Worker      | `weather-cf-staging`                                | `weather-cf-prod`                                                   |
| URL         | `https://staging-weather-api.weekendwanderings.com` | `https://weather-api.weekendwanderings.com`                         |
| Deployed by | CI on every push to master (Worker files)           | Manual _Deploy Worker_ run (type `deploy`), GitHub env `production` |
| Frontend    | `dev-weather-react.onrender.com`                    | `weather.weekendwanderings.com`                                     |

Both are defined in `wrangler.toml` (`[env.staging]`, `[env.prod]`). Vars are
**not** inherited from the top level by environments, so set each var per env.

## Common Commands

```bash
yarn dev                  # wrangler dev (http://localhost:8787); secrets from .dev.vars
yarn lint                 # ESLint (+ security and no-secrets plugins) with auto-fix
yarn prettier-format      # Prettier (single quotes, 80 cols, semicolons)
yarn test                 # Jest: shared-core unit tests (*.test.ts)
yarn test:coverage
yarn tsc -p tsconfig.json # Typecheck the shared core (what CI's test job runs)
yarn cf:typecheck         # Typecheck the Worker (tsconfig.worker.json)
yarn cf:test              # Vitest in workerd: Worker integration tests (*.spec.ts)
yarn cf:test:coverage     # The same, with the coverage floor CI enforces
npx wrangler deploy --dry-run --env staging   # Bundle without deploying
```

Before committing, run: `yarn lint`, `yarn test`, `yarn cf:typecheck`,
`yarn cf:test`, and the staging/prod dry runs. The pre-commit hook runs
lint-staged, `yarn test` and `yarn cf:typecheck`; the pre-push hook runs
`yarn cf:test`. CI enforces coverage floors (`jest.config.js`,
`vitest.config.mts`).

## Layout

```
src/
  worker/            Cloudflare Worker (Hono)
    index.ts         Entry point
    app.ts           Middleware order, routes, auth guards, rate limits
    auth.ts          Turnstile verification; HMAC-signed session tokens
    middleware.ts    CORS, rate limiting, requireSession
    forecastService.ts  Whole-response edge cache + partial builds + Visual Crossing
    edgeCache.ts     Cache API wrapper (caches.default)
    regions.ts       RegionHash built from the bundled YAML
    routes/          geo, forecasts, wta, session
    app.spec.ts      Integration tests (Vitest + @cloudflare/vitest-plugin)
  api/weather/       forecastAssembler (normalization), visualCrossingClient
  api/wta/           wtaClient (fetch + cheerio), wtaTrails (report and hike pages)
  terrain/           OSM route matching and elevation for the terrain job
  config/            regions.yml, locations.yml, originList
  interfaces/        Shared types (forecast, geo, cache, wta)
  services/cache/    ResponseCache interface
  utils/             regionParser, locationLookup, requestValidation, jsonSerializer
```

Code outside `src/worker` is **runtime-agnostic** (no Node `fs`/`path`, no
Workers APIs) and unit-tested with Jest. The Worker imports the YAML config as
text (wrangler module rules) and parses it with `regionParser`.

## Routes

| Route                                           | Auth                            | Notes                                                                            |
| ----------------------------------------------- | ------------------------------- | -------------------------------------------------------------------------------- |
| `GET /`, `GET /health`                          | public                          | Health returns `{status, runtime, environment}`                                  |
| `POST /auth/session`                            | public, rate-limited (SESSION)  | Body `{turnstileToken}` → `{token, expiresAt}`                                   |
| `POST /auth/google`                             | public, rate-limited (SESSION)  | Body `{credential}` (Google ID token) → `{token, expiresAt, refreshToken, user}` |
| `POST /auth/refresh`, `POST /auth/signout`      | public, rate-limited (SESSION)  | Body `{refreshToken}`; refresh → new session with the role read again            |
| `GET/PUT/DELETE /admin/users[/:email]`          | session, admin                  | The allow-list of members (see Accounts)                                         |
| `GET /geo`, `GET /geo/:regionId`                | session                         | Regions and locations                                                            |
| `GET /forecasts/real`                           | session                         | All regions with daily + hourly data                                             |
| `GET /forecasts/hourly/real`                    | session                         | Hourly data from the same cache                                                  |
| `GET /forecasts/location/:locationName/real`    | session                         | One location                                                                     |
| `GET /forecasts/point/real?lat=&lon=[&hours=0]` | session                         | Any coordinates (see below)                                                      |
| `POST /forecasts/clear`                         | session, admin                  | Clears this data center's cache entries                                          |
| `GET /api/wta/reports`                          | session (+ `TRIP_REPORTS_ROLE`) | WTA trip reports (cached 30 min), each with `trails` (see below)                 |
| `GET /passes`                                   | session                         | WSDOT mountain pass conditions (cached 10 min; 503 without `WSDOT_ACCESS_CODE`)  |

### Accounts: Google sign-in and roles (`src/worker/accounts.ts`)

The web app's "Sign in with Google" gives it an ID token; `POST
/auth/google` checks it (RS256 against Google's JWKS, kept per isolate as
long as Google's Cache-Control says; `aud` = `GOOGLE_CLIENT_ID`, issuer,
expiry, verified email) and issues the usual session token with `email` and
`role` added: `admin` (in the `ADMIN_EMAILS` secret), `user` (allow-listed:
KV `ACCOUNTS` `user:<email>`, metadata `{addedBy, addedAt}`) or `none`.
Turnstile sessions have neither and count as anonymous. A refresh token
(`refresh:<43 chars>` → email, 90 days, started again on use after 30)
gets a new session from `POST /auth/refresh` without Google; the role is
read again then, so removing a member takes effect within
`SESSION_TTL_MINUTES`. `requireRole` (middleware.ts) guards `/admin/*`,
`POST /forecasts/clear` and, when the `TRIP_REPORTS_ROLE` var is set
(`"user"`), `/api/wta/*`. No email is committed: admins are a secret,
members are in KV and managed from the app.

### Pass conditions (`/passes`)

`src/api/wsdot/passConditionsClient.ts` calls WSDOT's Traveler API
(`GetMountainPassConditionsAsJson`) with the `WSDOT_ACCESS_CODE` secret and
normalizes every pass to `PassCondition` (`src/interfaces/passes`): `{id,
name, elevationFt, temperatureF, weather, roadCondition, restrictions:
[{direction, text}], travelAdvisory, updatedAt}`. Response: `{data: {passes,
fetchedAt}}`. The access code is in the upstream URL, so never log that URL.
Which passes belong to which region is up to the frontend.

### Trails on trip reports (`/api/wta/reports`, `/api/wta/trails`)

For the frontend's avalanche danger on each report. A report's trails
(`Trail[]`: WTA hike slug, name, trailhead lat/lon, `topFt`, `gainFt`,
`oneWayMi` when the page gives a length) live
in **Workers KV** (binding `WTA`, one namespace per env; no id in
wrangler.toml, so `wrangler deploy` creates it): `wta:report:<id>` →
`Trail[]` (no expiry; `[]` for none), `wta:hike:<slug>` → `Trail` (90 days).

- `/api/wta/reports` adds the trails KV already has and never waits on WTA,
  so the listing answers at once. A report not looked up yet has no `trails`.
- `GET /api/wta/trails?ids=a,b` (1 to `MAX_IDS` = 10 trip report ids, else
  400; session; `no-store`) returns `{ data: { trails: { [id]: Trail[] } } }`,
  looking missing reports up from WTA (`src/api/wta/wtaTrails.ts`: the
  report's "Trails Hiked", then each hike page's JSON-LD geo, Highest Point,
  Elevation Gain and Length), 3 at a time, at most 40 WTA pages a request. A
  report WTA couldn't be read for is left out and nothing is stored, so the
  app asks again later. A hike page without coordinates or high point is
  left out of the report's trails and not stored.

Both add `terrain` (`TrailTerrain`: route length, named trails, exposure)
to each trail as the response is built, from `wta:terrain:<slug>` (one
read per hike; a `good` match only; `trailTerrain` in
`src/worker/wtaTrails.ts`). It is never stored in `wta:report:*`, so a
hike the job works out later shows on old reports.

The listing's edge-cache entry stays without trails. KV outlives a Vitest
test, so tests use keys of their own.

### Terrain per hike (`src/terrain`, a nightly job)

For slope direction on each hike (plan: weather-react
`docs/AVALANCHE-TERRAIN-PLAN.md`). A job, not a route: `matchHike` finds a
WTA hike's route in OpenStreetMap's paths (`overpass.ts`, Overpass API, ODbL)
with elevations from AWS Terrain Tiles (`terrarium.ts`); only a `good`
verdict may be used. `names.ts` decides whether a trail is named for the
hike. Tests run on 39 real hikes saved in `src/terrain/__fixtures__/
hikes.json.gz` (each hike's verdict and main trail is pinned in
`match.test.ts`); rebuild it with `scripts/terrain/makeFixtures.ts` (see its
header) after changing how far the search reaches.
For a good match, `exposure.ts` (`routeExposure`) finds open steep slopes
that could send a slide onto the route: zoom-14 elevation (`grid.ts`) and
USDA Forest Service tree canopy (`canopy.ts`, GeoPlatform image service, CC
BY 4.0). It finds terrain; it never shows a route is safe (it misses some,
e.g. Lake 22). Check changes to it with `scripts/terrain/exposureCheck.ts`
(see its header) against the hand-kept classes.
`scripts/terrain-prototype/` is the throwaway prototype.

The job: `scripts/terrain/run.ts`, nightly in `.github/workflows/terrain.yml`
(staging, then prod). It writes `wta:terrain:<slug>` (`src/terrain/entry.ts`)
for hikes in KV without one, through wrangler. It runs in the qa and
production environments with `deployment: false` (a deployment record would
count as a deploy for the prod gate in deploy-worker.yml), with the
environment's `CLOUDFLARE_KV_TOKEN` if set, else its deploy token. An
environment whose token can't reach KV skips with a notice (docs/CI-CD.md).

### Point forecasts (`/forecasts/point/real`)

For the frontend's "current location". `lat` in [-90, 90] and `lon` in
[-180, 180], plain decimals (no exponents or hex); anything else is a 400
`{error, message, example}`. Both are rounded to 2 decimals (~1 km) before
use: the Location is `point_<lat>_<lon>` (e.g. `point_47.61_-122.33`,
`region: 'point'`, description "Current location"), cached like a named
location under `forecast:real:point_…`, so nearby requests share an entry.
Don't log the raw, unrounded coordinates.

Response: `{data: {location, forecast: days, alerts, metadata: {cached,
endpoint, expiresAt, timezone, tzoffset}}}`. Days and alerts have the same
shape as `/forecasts/location/:name/real`; there is no `region`. `timezone`
is Visual Crossing's IANA zone for the point, and its dates are local to it.
`hours=0` drops each day's `hours` (~12 KB → ~2–3 KB gzipped for 15 days);
`hours=1` or no `hours` keeps them. `POST /forecasts/clear` doesn't remove
point entries; they expire by TTL.

`AUTH_MODE=required` in staging and prod. Protected responses use
`Cache-Control: private` so shared caches never reuse them.

## Auth

1. The frontend runs an invisible Turnstile challenge and POSTs the token to
   `/auth/session`.
2. The Worker verifies it with Cloudflare `siteverify` (secret
   `TURNSTILE_SECRET_KEY`) and checks the hostname against `TURNSTILE_HOSTNAMES`
   or else the hostnames in `ALLOWED_ORIGINS`.
3. It returns a stateless token `base64url({sid,exp}).base64url(HMAC)` signed
   with `SESSION_SIGNING_KEY` (TTL `SESSION_TTL_MINUTES`: default 60 min,
   24 h on staging).
4. The client sends `Authorization: Bearer <token>`. On a 401 it gets a new
   session and retries once.

Turnstile widgets: `weather-staging` (site key `0x4AAAAAAGk4ITFEKE8PF9-e`) and
`weather-prod` (`0x4AAAAAAGm7yYB0QDKdjNZJ`). Site keys are public; the
frontend bakes them in at build time (`VITE_TURNSTILE_SITE_KEY`).

## Forecast caching (Workers Free limits)

- **50 subrequests per invocation** (Cache API calls count). A cold full build
  is at most 35: 1 whole read + 1 partial read + 32 Visual Crossing fetches + 1
  write. Do not add per-location cache reads/writes to the full build.
- **CPU:** the whole response is stored as the final serialized body, with its
  first date in `X-Forecast-First-Date`. Warm hits stream it without parsing
  (2–7 ms CPU).
- **Freshness:** cached data is stale when its first date isn't today in
  `America/Los_Angeles`. Visual Crossing dates are local to the locations, so
  never compare with UTC.
- Incomplete builds aren't cached as the whole response. Fetched locations go
  into a partial-build entry that the next request reuses.
- `FETCH_CONCURRENCY=3` (Visual Crossing returns 429 at 6) and a 5 s upstream
  timeout.
- The Cache API does nothing on `*.workers.dev`, so the Workers are served only
  on their custom domains (`workers_dev = false`).
- To invalidate in every data center, bump `CACHE_VERSION` for the env and
  deploy.

## Data Normalization

`ForecastResponse` (`src/interfaces/forecast/ForecastResponse.ts`):

```typescript
{
  dates: string[],
  locations: { byId: {...}, allIds: [...] },
  regions: { byId: {...}, allIds: [...] },
  forecasts: { byId: {...} },
  alertsById: {...},
  allAlertIds: [...]
}
```

Locations hold `alertIds` that reference `alertsById`. Daily forecasts carry
24 hourly entries (`hours`).

## Secrets

Per environment with `npx wrangler secret put <NAME> --env <staging|prod>`:
`VC_API_KEY`, `TURNSTILE_SECRET_KEY`, `SESSION_SIGNING_KEY`,
`WSDOT_ACCESS_CODE` (free, https://wsdot.wa.gov/traffic/api/). For `yarn dev`,
put them in `.dev.vars` (git-ignored; see `.dev.vars.example`). Never print
secret values.

CI (`deploy-worker.yml`) uses `CLOUDFLARE_API_TOKEN` (Workers Editor scoped to
the account) and `CLOUDFLARE_ACCOUNT_ID`, stored in the GitHub environments
`qa` (staging deploys) and `production` (prod deploys).

## Testing

- **Jest** (`*.test.ts`, ts-jest, `tsconfig.json`): shared core.
- **Vitest** (`*.spec.ts`, `vitest.config.mts`): the Worker inside workerd via
  Miniflare, with Turnstile test keys and stubbed upstream fetches. Includes a
  subrequest-budget test for the cold build.

## Gotchas

- Bot Fight Mode is on for the zone and challenges curl from cloud IPs
  (GitHub runners). The CI smoke test then falls back to checking the deployed
  version through the Cloudflare API.
- The master ruleset requires a PR with the `test` and `security` checks,
  but repo admins bypass it and push directly. Every push to master runs CI
  and deploys to staging; prod deploys the last successful staging commit
  (see docs/CI-CD.md).
- The old AWS stacks (`weather-expressjs-{dev,qa,prod}`) are still deployed but
  unused. Tear them down with `sam delete` when no longer needed.
