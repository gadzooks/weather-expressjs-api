# Weather API

[![CI](https://github.com/gadzooks/weather-expressjs-api/actions/workflows/ci.yml/badge.svg)](https://github.com/gadzooks/weather-expressjs-api/actions/workflows/ci.yml)
[![Deploy Worker](https://github.com/gadzooks/weather-expressjs-api/actions/workflows/deploy-worker.yml/badge.svg)](https://github.com/gadzooks/weather-expressjs-api/actions/workflows/deploy-worker.yml)

The backend for [Weekend Wanderings](https://weather.weekendwanderings.com): a
TypeScript REST API that runs on Cloudflare Workers and serves mountain weather
forecasts, WSDOT pass conditions and WTA trip reports for the Pacific Northwest.
The web client lives in the separate `weather-react` repository.

## Features

- **Forecasts** for configured regions and locations, and for any coordinates,
  from the [Visual Crossing](https://www.visualcrossing.com/) API. Daily and
  hourly data and weather alerts are normalized into a `byId` / `allIds` shape.
- **Mountain pass conditions** from the WSDOT Traveler API.
- **WTA trip reports**, each with the trails it covers (trailhead, high point,
  elevation gain, length) for avalanche-danger context in the client.
- **Avalanche terrain per hike**, computed by a nightly job that matches each
  route in OpenStreetMap and finds open, steep slopes above it.
- **Edge caching** sized to the Workers Free plan: whole-response cache with
  partial-build recovery, stale-by-date invalidation and a subrequest budget.
- **Authentication** with Cloudflare Turnstile or Google sign-in, short-lived
  HMAC-signed session tokens, refresh tokens, and `admin` / `user` roles.
- **Zone as code**: WAF rules, edge rate limits, Bot Fight Mode and Turnstile
  widgets managed with Terraform.

## Tech stack

| Concern        | Choice                                                               |
| -------------- | -------------------------------------------------------------------- |
| Runtime        | Cloudflare Workers (`workerd`)                                       |
| Framework      | [Hono](https://hono.dev)                                             |
| Language       | TypeScript                                                           |
| Storage        | Cache API (forecasts), Workers KV (trails, terrain, accounts)        |
| Testing        | Jest (shared core), Vitest with `@cloudflare/vitest-plugin` (Worker) |
| Infrastructure | Wrangler, Terraform (Cloudflare provider), GitHub Actions            |

## Environments

| Environment | URL                                               | Deployed                                                                        |
| ----------- | ------------------------------------------------- | ------------------------------------------------------------------------------- |
| Staging     | https://staging-weather-api.weekendwanderings.com | Automatically on every push to `master`                                         |
| Production  | https://weather-api.weekendwanderings.com         | Manually: Actions → _Deploy Worker_ (promotes the last verified staging commit) |

`GET /health` on either environment reports the deployed commit and recent
changes.

## Getting started

### Prerequisites

- Node.js 24 or later
- Yarn 4 (enable with `corepack enable`)
- A [Visual Crossing](https://www.visualcrossing.com/) API key
- Optional: a [WSDOT Traveler API](https://wsdot.wa.gov/traffic/api/) access
  code for `/passes`

### Run locally

```sh
yarn install
cp .dev.vars.example .dev.vars   # then fill in VC_API_KEY (and WSDOT_ACCESS_CODE)
yarn dev                         # http://localhost:8787
```

`.dev.vars` uses Cloudflare's Turnstile test secret, which always passes. Use
the matching test site key `1x00000000000000000000AA` in the frontend.

## API overview

All routes except health and authentication require
`Authorization: Bearer <session token>`.

| Route                                         | Description                                                |
| --------------------------------------------- | ---------------------------------------------------------- |
| `GET /health`                                 | Status, environment and deployed build                     |
| `POST /auth/session`                          | Exchange a Turnstile token for a session                   |
| `POST /auth/google`                           | Exchange a Google ID token for a session and refresh token |
| `POST /auth/refresh`, `POST /auth/signout`    | Refresh or revoke a session                                |
| `GET /geo`, `GET /geo/:regionId`              | Regions and locations                                      |
| `GET /forecasts/real`                         | All regions, daily and hourly                              |
| `GET /forecasts/location/:locationName/real`  | One location                                               |
| `GET /forecasts/point/real?lat=&lon=`         | Any coordinates                                            |
| `GET /passes`                                 | WSDOT mountain pass conditions                             |
| `GET /api/wta/reports`, `GET /api/wta/trails` | WTA trip reports and their trails                          |
| `GET/PUT/DELETE /admin/users`                 | Member allow-list (admin only)                             |

The full route reference, including caching and rate limits, is in
[CLAUDE.md](CLAUDE.md#routes).

## Development

```sh
yarn lint                 # ESLint (with security and secret scanning) and auto-fix
yarn prettier-format      # Format with Prettier
yarn test                 # Jest: shared-core unit tests (*.test.ts)
yarn test:coverage        # ... with coverage
yarn cf:typecheck         # Typecheck the Worker
yarn cf:test              # Vitest in workerd: Worker integration tests (*.spec.ts)
yarn cf:test:coverage     # ... with the coverage floor CI enforces
npx wrangler deploy --dry-run --env staging   # Bundle without deploying
```

Git hooks run lint-staged, `yarn test` and `yarn cf:typecheck` before each
commit, and `yarn cf:test` before each push.

### Project layout

```
src/
  worker/       Cloudflare Worker: app, routes, auth, middleware, caching
  api/          Upstream clients: Visual Crossing, WSDOT, WTA
  terrain/      Route matching and slope exposure for the nightly terrain job
  config/       Regions and locations (YAML)
  interfaces/   Shared types
  utils/        Parsing, validation, serialization
infra/cloudflare/   Terraform for the Cloudflare zone
scripts/terrain/    Terrain job and its maintenance tools
```

Code outside `src/worker` is runtime-agnostic and unit-tested with Jest.

## Deployment

CI runs lint, tests, type checks and a security audit on every push and pull
request. A push to `master` deploys to staging; production is deployed by
running the _Deploy Worker_ workflow, which only promotes a commit that has
already passed on staging. Secrets are set per environment with
`npx wrangler secret put <NAME> --env <staging|prod>`.

See [docs/CI-CD.md](docs/CI-CD.md) for the workflows, smoke tests and rollback.

## Documentation

| Document                                                     | Contents                                             |
| ------------------------------------------------------------ | ---------------------------------------------------- |
| [CLAUDE.md](CLAUDE.md)                                       | Architecture, routes, caching, auth and conventions  |
| [docs/CI-CD.md](docs/CI-CD.md)                               | Workflows, staging and production deploys, rollback  |
| [docs/CLOUDFLARE-MIGRATION.md](docs/CLOUDFLARE-MIGRATION.md) | Migration from AWS Lambda and the operations runbook |
| [docs/DEPENDABOT.md](docs/DEPENDABOT.md)                     | Automated dependency updates                         |
| [infra/cloudflare/README.md](infra/cloudflare/README.md)     | Terraform for WAF, rate limits, bots and Turnstile   |

## Data sources

- Weather: [Visual Crossing](https://www.visualcrossing.com/)
- Pass conditions: [WSDOT Traveler Information API](https://wsdot.wa.gov/traffic/api/)
- Trip reports and hikes: [Washington Trails Association](https://www.wta.org/)
- Trails: [OpenStreetMap](https://www.openstreetmap.org/) contributors (ODbL)
- Elevation: AWS Terrain Tiles
- Tree canopy: USDA Forest Service (CC BY 4.0)
