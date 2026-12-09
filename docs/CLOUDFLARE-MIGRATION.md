# Cloudflare Workers Migration

This doc tracks the port of the weather API from AWS Lambda (SAM) to Cloudflare Workers.
The Worker is built **side by side** with the existing Lambda deployment. Lambda stays live and
unchanged until the cutover is decided separately.

- **Branch:** `feature/cloudflare-workers`
- **Environments:** staging (`staging-weather-api.weekendwanderings.com`, auto on master) and prod (`weather-api.weekendwanderings.com`, manual). See M10 for the runbook.
- **Started:** 2026-12-04

## Decisions

| Decision | Choice | Why |
|---|---|---|
| Rollout | Side by side with Lambda | Keep prod serving traffic while the Worker is built and verified |
| Environments | **staging + prod** only (M10) | One hop per change: master → staging automatically, prod by manual workflow. Lambda keeps its dev/qa/prod stacks until cutover |
| Framework | [Hono](https://hono.dev) | Built for Workers, small, and the routes are thin |
| Caching | Cloudflare edge cache (Cache API, `caches.default`) | Free and unmetered. A per-data-center cache is fine for a mostly PNW audience |
| Shared code | Runtime-agnostic core (config parsing, forecast normalization, lookups) | Lambda and the Worker use the same business logic |
| Mock data | Not served by the Worker (use `yarn start` for mock endpoints) | `tests/mock_service_data` is 8.1 MB, above the Worker bundle limits |
| Plan | Workers Free for now (decided in M6) | A cold forecast build was reworked to fit the 50-subrequest limit (35 worst case). Free never bills; past 100k requests/day the account's Workers fail until 00:00 UTC. Paid ($5/mo) has no cap and bills overage, with no spend limit |

### Edge cache caveats
- The Cache API does **nothing on `*.workers.dev`**. The Worker needs a custom domain whose DNS is on Cloudflare.
- The cache is per data center and can be evicted. The first request after expiry in each data center fans out to Visual Crossing.
- `cache.delete()` only clears the local data center. Global invalidation uses a cache-key version bump (or the purge API).

## Milestone checks
These run before every milestone commit:
1. `yarn lint`
2. `yarn test`
3. `yarn build`
4. `yarn sam:validate`
5. From M2 on: `yarn cf:typecheck` and `npx wrangler deploy --dry-run --env dev`
6. From M5 on: `yarn cf:test`

## Milestones

| # | Milestone | Status |
|---|---|---|
| M0 | Kickoff: branch and this doc | ✅ Done |
| M1 | Shared core refactor (runtime-agnostic) | ✅ Done |
| M2 | Worker scaffold (wrangler, Hono, `/health`, `/geo`) | ✅ Done |
| M3 | Forecast routes + edge cache | ✅ Done |
| M4 | Remaining routes + middleware (wta, CORS, headers, rate limit) | ✅ Done |
| M5 | Worker tests + CI job | ✅ Done |
| M6 | Deploy to dev (custom domain) + fit Workers Free | ✅ Done |
| M7 | Session auth on the Worker (Turnstile + signed session token) | ✅ Done |
| M8 | Frontend (weather-react): Turnstile session + shared API client | ✅ Done (local branch, not pushed) |
| M9 | Warm-path CPU (stream the cached body) + Pacific-date freshness | ✅ Done |
| M10 | Staging + prod environments, deploy workflow, runbook | ✅ Staging and prod live; both frontends switched |
| M11 | Remove Lambda/SAM and the Express app | ✅ Done (AWS stacks left running, unused) |

Out of scope: cutover and removal of the SAM files.

---

## M0: Kickoff

**Goal:** create the working branch and this tracking doc.

**Changes**
- New branch `feature/cloudflare-workers` from `master` (`dba65ab`).
- `docs/CLOUDFLARE-MIGRATION.md` (this file).
- `CLAUDE.md`: link to this doc in the Documentation Index.

**Checks (baseline on unchanged code)**
| Check | Result |
|---|---|
| `yarn lint` | ✅ clean |
| `yarn test` | ✅ 14 suites, 155 tests passed |
| `yarn build` | ✅ |
| `yarn sam:validate` | ✅ valid SAM template |

**Follow-ups:** none.

---

## M1: Shared core refactor

**Goal:** move the business logic that the Worker needs into modules with no Node, AWS, or in-memory-cache
dependencies. Lambda behavior stays the same.

**Changes**
| File | Change |
|---|---|
| `src/utils/forecast/regionParser.ts` (new) | `parseRegions(regionsYml, locationsYml)`: pure YAML → `RegionHash` |
| `src/utils/forecast/configParser.ts` | `loadRegions()` is now a thin `fs` wrapper around `parseRegions` (and re-exports it) |
| `src/api/weather/forecastAssembler.ts` (new) | Pure normalization: `buildForecastForAllRegions(regionHash, fetcher)`, `initializeForecastResponse`, `parseResponse`, `buildHourlyResponse`, `isForecastCurrent` (moved from `routes/forecasts.ts`) |
| `src/api/weather/weather_service.ts` | `getForecastForAllRegions` wraps the fetcher with the NodeCache per-location cache and delegates to the assembler. Re-exports the moved functions for existing callers |
| `src/api/weather/visualCrossingClient.ts` (new) | `createVisualCrossingClient({ apiKey, timeoutMs, fetchInit })`: no `process.env`; `fetchInit` lets the Worker pass `cf.cacheTtl` |
| `src/api/weather/visual_crossing.ts` | `VisualCrossingApi` = client factory configured from `process.env` (same URL, timeout, and logging) |
| `src/utils/forecast/locationLookup.ts` (new) | `findLocationByName`, `findRegionForLocation`, `getAllLocationNames`, `isValidISODate` (moved out of `routes/forecasts.ts`) |
| `src/services/cache/responseCache.ts` (new) | `ResponseCache` interface + `getOrBuildForecastResponse()` (cache → staleness check → build → store) |
| `src/services/s3CacheService.ts` | Adds `s3ResponseCache` adapter implementing `ResponseCache` |
| `src/routes/forecasts.ts` | Uses the shared helpers; the duplicated region-lookup loops and S3 get/stale/set blocks are removed |
| `eslint.config.mjs` | Extends the existing `no-secrets` override for `visual_crossing.ts` to `visualCrossingClient.ts` (same Visual Crossing URL strings moved there) |
| Tests (new) | `regionParser`, `locationLookup`, `forecastAssembler`, `visualCrossingClient`, `responseCache` |

**Decisions**
- The Worker will import only the new pure modules. Modules that pull in `fs`, `node-cache`, or `@aws-sdk` stay on the Lambda path.
- Locations are still fetched one at a time in `buildForecastForAllRegions`, so Lambda behavior is unchanged. Parallel fetching can be considered for the Worker later.
- `regionParser.test.ts` asserts that `parseRegions(files) === loadRegions()` for the real config, which guards the refactor.

**Checks**
| Check | Result |
|---|---|
| `yarn lint` | ✅ clean (after extending the `no-secrets` override) |
| `yarn test` | ✅ 19 suites, 175 tests passed (was 14 / 155) |
| `yarn build` | ✅ new modules emitted to `dist/` |
| `yarn sam:validate` | ✅ valid |
| simplify pass | ✅ net −377 lines in existing files; no dead imports |

**Follow-ups:** none. Pre-existing: `npx tsc -p tsconfig.json` fails on `scripts/generate-mock-hourly-data.ts` (outside `rootDir`). This was already the case on `master`, and the build uses `tsconfig.build.json`, which passes.

---

## M2: Worker scaffold

**Goal:** a deployable (dry-run) Worker that reuses the shared core, with no effect on the Lambda build.

**Changes**
| File | Change |
|---|---|
| `wrangler.toml` (new) | Worker `weather-cf` with `dev`/`qa`/`prod` envs (`weather-cf-<env>`), `nodejs_compat`, `*.yml` Text rule, per-env `ENVIRONMENT`/`CACHE_TTL_HOURS`/`ALLOWED_ORIGINS` (same values as the SAM deploy scripts) |
| `src/worker/index.ts` (new) | Worker entry point (exports the Hono app) |
| `src/worker/app.ts` (new) | Hono app: `GET /`, `GET /health`, mounts `/geo` |
| `src/worker/routes/geo.ts` (new) | `GET /geo`, `GET /geo/:regionId`; same response shape as `src/routes/geo.ts` |
| `src/worker/regions.ts` (new) | Imports `regions.yml`/`locations.yml` as text, calls the shared `parseRegions` |
| `src/worker/env.ts`, `src/worker/modules.d.ts` (new) | `Env` bindings type; `*.yml` module declaration |
| `tsconfig.worker.json` (new) | Typecheck-only config (ES2022, bundler resolution, `@cloudflare/workers-types`) |
| `tsconfig.build.json` | Excludes `src/worker/**` so the Lambda `dist/` stays the same |
| `package.json` | Deps: `hono`; devDeps: `wrangler`, `@cloudflare/workers-types`. Scripts: `cf:dev`, `cf:typecheck`, `cf:deploy:dev/qa/prod` |
| `.gitignore` | `.wrangler/`, `.dev.vars` |

**Decisions**
- **`/geo` instead of `/regions`:** the Express `regions` router is not mounted in `src/index.ts`, and region data is served from `/geo`. The Worker mirrors what is actually live.
- `app.ts` is separate from `index.ts` so M5 tests can import the app directly.
- The location count is **32**, not 36 as estimated in the plan (the earlier grep counted commented-out entries). That leaves more headroom under the free-plan limit of 50 subrequests.
- `VC_API_KEY` is a secret (`wrangler secret put`). For local dev, use `.dev.vars`, which is git-ignored.

**Checks**
| Check | Result |
|---|---|
| `yarn lint` | ✅ clean |
| `yarn test` | ✅ 19 suites, 175 tests |
| `yarn build` | ✅ no worker files in `dist/` |
| `yarn sam:validate` | ✅ valid |
| `yarn cf:typecheck` | ✅ |
| `wrangler deploy --dry-run --env dev` | ✅ 172.8 KiB (38.6 KiB gzip) |
| Smoke: `wrangler dev` | ✅ `/health` → `UP`; `/geo` → 9 regions / 32 locations; `/geo/cities` matches Express shape |

**Follow-ups:** none.

---

## M3: Forecast routes + edge cache

**Goal:** serve the real forecast endpoints from the Worker, cached in Cloudflare's edge cache.

**Changes**
| File | Change |
|---|---|
| `src/worker/edgeCache.ts` (new) | `createEdgeResponseCache()`: `ResponseCache` on `caches.default`. Keys are `<origin>/__cache/<CACHE_VERSION>/<key>`; `max-age` = TTL; writes go through `ctx.waitUntil`; adds `delete()` |
| `src/worker/forecastService.ts` (new) | Two cache layers that mirror Lambda: whole response (`forecasts-real`) → per location (`forecast:real:<name>`, a `CachedForecast` envelope) → Visual Crossing. Concurrency 3, 5 s upstream timeout |
| `src/worker/routes/forecasts.ts` (new) | `GET /forecasts/real`, `GET /forecasts/hourly/real`, `GET /forecasts/location/:name/real`, `POST /forecasts/clear`. Same headers, serializer, and error bodies as Express |
| `src/utils/forecast/requestValidation.ts` (new) | Shared `validateHourlyRequest` and `locationNotFound` |
| `src/routes/forecasts.ts` | Express hourly and location routes use the shared validator (resolves the "duplicate code" FIXME) |
| `src/api/weather/forecastAssembler.ts` | `buildForecastForAllRegions(…, concurrency = 1)`: bounded parallel fetch; results are parsed in config order, so output is identical. Lambda still uses 1 (sequential) |
| `src/services/cache/responseCache.ts` | `getOrBuildForecastResponse(…, shouldCache?)`: optional guard, default "always" (Lambda unchanged) |
| `src/worker/env.ts`, `wrangler.toml` | `CACHE_VERSION = "v1"` in all envs |
| Tests | Concurrency and order, `shouldCache`, `requestValidation` |

**Decisions**
- **Two edge-cache layers instead of `fetch(…, { cf: { cacheTtl } })`:** the per-location envelope gives `/location/:name/real` a real `metadata.cached` and `expiresAt`, as Lambda's NodeCache does. It also lets the full build reuse entries that already loaded.
- **Partial responses are not cached:** the whole-response entry is stored only when all 32 locations succeeded. Failed locations are retried on the next request, and the rest come from the per-location cache.
- **Concurrency 3, timeout 5 s:** found in the smoke tests below. A 1 s timeout dropped 2 locations, and concurrency 6 got HTTP 429 from Visual Crossing.
- **`POST /forecasts/clear`** clears only the local data center and says so in the response. For global invalidation, bump `CACHE_VERSION`.
- **Mock routes are not ported:** mock data is not bundled (see the Decisions table).
- **Small behavior change in Express:** a repeated `?location=a&location=b` now returns 400 ("missing location") instead of 404 ("not found").

**Smoke tests (`wrangler dev`, local Cache API simulation, real Visual Crossing key from `.dev.vars`)**
| Run | Cold `/forecasts/real` | Warm | Locations |
|---|---|---|---|
| Sequential, 1 s timeout | 22.0 s | n/a | 30/32 (2 timeouts, **cached anyway**) |
| Concurrency 6, 5 s timeout | 4.8 s | n/a | 29/32 (3 × HTTP 429) |
| **Concurrency 3, 5 s timeout, no partial caching** | **9.9 s** | **86 ms** | **32/32**, warm identical to cold |

Also verified: hourly date filtering (48 hours for 2 days), the 400/404 validation bodies, location `metadata.cached` = true on the second call, and `/clear` cleared 33 keys.

**Checks**
| Check | Result |
|---|---|
| `yarn lint` | ✅ clean |
| `yarn test` | ✅ 20 suites, 184 tests |
| `yarn build` | ✅ no worker files in `dist/` |
| `yarn sam:validate` | ✅ valid |
| `yarn cf:typecheck` | ✅ |
| `wrangler deploy --dry-run --env dev` | ✅ 190.3 KiB (43.2 KiB gzip) |

**Follow-ups (existing Lambda issues found while testing; not changed, because Lambda must stay as it is)**
1. **`isForecastCurrent` compares against the UTC date.** *(Fixed for the Worker in M9; Lambda unchanged.)* Visual Crossing's first date is the location's local (Pacific) date, so from about 4–5 pm Pacific until midnight every cached whole response counts as stale and is rebuilt. Both runtimes are affected (cheap rebuilds from the per-location cache, but the S3/edge whole-response layer is bypassed). Fix: compare against the forecast's own timezone (`tzoffset`) or allow "yesterday UTC".
2. **Lambda's 1 s Visual Crossing timeout** can drop locations on a cold build, and the S3 layer then **caches the partial response** for the full TTL. Fix: raise the timeout and pass a `shouldCache` guard as the Worker does.

---

## M4: Remaining routes + middleware

**Goal:** match the rest of the Express surface the frontend uses: WTA trip reports, CORS, security headers, and rate limiting.

**Changes**
| File | Change |
|---|---|
| `src/api/wta/wtaClient.ts` (new) | URL building, cheerio parsing, and `fetchTripReports()` moved out of `wta_service.ts` (runtime-agnostic); `getWtaCacheKey()` exported |
| `src/api/wta/wta_service.ts` | Now just the NodeCache wrapper around `fetchTripReports` (same behavior) |
| `src/worker/routes/wta.ts` (new) | `GET /api/wta/reports` (edge cache, 30 min); `GET /api/wta/clear` explains that keys can't be enumerated |
| `src/config/originList.ts` (new) | `parseOriginList()`, used by `corsConfig.ts` and the Worker |
| `src/worker/middleware.ts` (new) | `corsMiddleware` (same allowed origins, methods, headers, and maxAge as Express), `rateLimit(binding)` keyed on `CF-Connecting-IP` |
| `src/worker/app.ts` | `cors`, `secureHeaders()` (in place of helmet), global rate limit, stricter `/forecasts/*` rate limit, mounts `/api/wta` |
| `wrangler.toml` | `[[ratelimits]]` per env: global 100/min, forecasts 20/min, with unique `namespace_id`s |

**Decisions**
- **Rate limits are approximations:** Workers rate limits only allow 10 s or 60 s windows. Express allows 1000 per 15 min (about 67/min) globally and 100/hour for forecasts. The Worker uses 100/min and 20/min. The forecast limit is looser per hour but blocks bursts sooner. Since forecasts are cached, normal clients are far below either limit.
- **CORS rejection:** a disallowed origin gets no `Access-Control-Allow-Origin` header and the browser blocks it. Express instead throws, which ends in a 500. The security result is the same.
- **Not ported:** compression (Cloudflare compresses at the edge), `body-parser` (no request bodies are read), `express-actuator` (`/info`, `/metrics`, `/dependencies`; the Worker has `/health`), Swagger UI (non-prod only in Express), and the mock routes (data not bundled).
- **Bundle size:** cheerio adds about 640 KiB. The total is 832 KiB (203 KiB gzip), within the 3 MB free / 10 MB paid limits.

**Smoke tests (`wrangler dev`)**
- CORS: an allowed origin gets ACAO, credentials, and expose headers; a disallowed origin gets no ACAO; preflight returns 204.
- `secureHeaders`: HSTS, `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN` present.
- WTA: 50 reports returned; second call is an edge-cache hit; a missing `region` returns 400.
- Rate limit: 25 rapid `/forecasts/*` requests gave 20 normal responses, then 5 × 429.

**Checks**
| Check | Result |
|---|---|
| `yarn lint` | ✅ clean |
| `yarn test` | ✅ 21 suites, 186 tests |
| `yarn build` | ✅ no worker files in `dist/` |
| `yarn sam:validate` | ✅ valid |
| `yarn cf:typecheck` | ✅ |
| `wrangler deploy --dry-run --env dev` | ✅ 832 KiB (203 KiB gzip), both rate-limit bindings listed |

**Follow-ups:** the Express WTA comment says "custom TTL (30 minutes)", but `cacheManager.set` uses the default `CACHE_TTL_HOURS` (this was already the case). The Worker uses 30 minutes as intended.

---

## M5: Worker tests + CI

**Goal:** automated tests that run the Worker in the real Workers runtime (workerd, with the Cache API and rate-limit bindings), plus a CI job.

**Changes**
| File | Change |
|---|---|
| `vitest.config.mts` (new) | `@cloudflare/vitest-plugin` (`cloudflareTest`) reads `wrangler.toml`; a small Vite plugin loads `*.yml` as text, mirroring the wrangler Text rule |
| `src/worker/app.spec.ts` (new) | 15 integration tests (below). Visual Crossing and WTA are mocked with `vi.spyOn(globalThis, 'fetch')`. Each test uses its own client IP and `CACHE_VERSION`, so rate limits and cache entries stay isolated |
| `src/worker/test-env.d.ts` (new) | Types `env` from `cloudflare:test` as the Worker `Env` |
| `package.json` | `cf:test` (`vitest run`); devDeps `vitest@^4.1`, `@cloudflare/vitest-plugin` |
| `tsconfig.worker.json` | Adds the vitest-plugin types, so spec files are type-checked too |
| `tsconfig.build.json` | Excludes `vitest.config.mts` (otherwise `yarn build` fails with TS6059) |
| `.github/workflows/ci.yml` | New `worker` job: `cf:typecheck`, `cf:test`, `wrangler deploy --dry-run`. Existing `test`, `security`, and `deploy-dev` jobs are unchanged |

**What the tests cover**
- `/health`, `/geo`, `/geo/:regionId`
- `/forecasts/real`: a cold build fetches each location once; the warm request makes **zero** upstream calls and returns an identical body
- Partial failure: the response is not cached, and the next request re-fetches **only** the failed location
- Upstream fully down: 200 with an empty body, nothing cached
- `/location/:name/real`: `metadata.cached` false → true, `expiresAt` in the future; 404 for unknown locations
- `/hourly/real`: hours returned; 400/404 validation
- `POST /forecasts/clear`: clears the entry, and the next call refetches
- `/api/wta/reports`: 400 without `region`; second call is a cache hit
- CORS allowed/denied, security headers, and the forecast rate limit (21st request → 429)

**Decisions**
- **`@cloudflare/vitest-plugin`, not `@cloudflare/vitest-pool-workers`:** the latter is deprecated (its README points to the plugin). The plugin needs vitest 4 or 5; vitest is pinned to `^4.1`, which the plugin supports.
- **Spec naming:** Worker tests are `*.spec.ts`, so Jest (`*.test.ts`) and Vitest never pick up each other's files, and `tsconfig.build.json` already excludes `*.spec.ts`.

**Checks**
| Check | Result |
|---|---|
| `yarn lint` | ✅ clean |
| `yarn test` | ✅ 21 suites, 186 tests (Jest; unchanged) |
| `yarn build` | ✅ (after excluding `vitest.config.mts`); no worker/spec/vitest files in `dist/` |
| `yarn sam:validate` | ✅ valid |
| `yarn sam:build` | ✅ local build only, no deploy; package 42 MB (`hono` is now a runtime dependency) |
| `yarn cf:typecheck` | ✅ including `app.spec.ts` |
| `yarn cf:test` | ✅ 15 passed |
| `wrangler deploy --dry-run --env dev` | ✅ 832 KiB (203 KiB gzip) |

**Follow-ups:** none.

---

## M6: Deploy to dev

**Goal:** run the Worker on a real custom domain (so the edge cache works) and verify it against Visual Crossing.

**Setup**
- `weekendwanderings.com` is already an active zone in the Cloudflare account (Free website plan). The Worker uses a **Workers Custom Domain**: wrangler creates the DNS record and certificate on deploy.
- Dev URL: **`https://dev-weather-api.weekendwanderings.com`** (Worker `weather-cf-dev`).
- `VC_API_KEY` set with `wrangler secret put --env dev` (same key as `.dev.vars`).

**Changes**
| File | Change |
|---|---|
| `wrangler.toml` | `[env.dev]`: `routes = [{ pattern = "dev-weather-api.weekendwanderings.com", custom_domain = true }]`, `workers_dev = false` (the edge cache is a no-op on `*.workers.dev`, so serve only on the custom domain) |
| `src/worker/forecastService.ts` | Full build (`/forecasts/real`) no longer reads or writes per-location entries. On a whole-response miss it reads **one** partial-build entry (`forecasts-real-partial`), fetches only the missing locations, and stores either the whole response (complete) or the partial entry (incomplete) |
| `src/worker/routes/forecasts.ts` | `POST /forecasts/clear` also deletes the partial-build entry |
| `src/worker/app.spec.ts` | New test: cold build = 32 fetches + 2 cache reads + 1 cache write (≤ 50) |

**Finding: the Workers Free subrequest limit**
- The account is on **Workers Free**: 50 subrequests per invocation, and **Cache API calls count**.
- The M3 design did a cache read + Visual Crossing fetch + cache write per location: about 97 subrequests on a cold build.
- On the first deploy, a cold `/forecasts/real` returned **17/32 locations**. Logs showed 64 × `Too many subrequests by single Worker invocation`. (The partial response wasn't cached, so it filled in after 2–3 requests.)
- **Decision:** stay on Free and fit the limit. Worst case is now 1 whole read + 1 partial read + 32 fetches + 1 write = **35**.
- Behavior kept: partial responses aren't cached and only failed locations are re-fetched (M5 test still passes). `/location/:name/real` and `/hourly/real` keep their own per-location entries (2–3 subrequests each).

**Free vs Paid (for the qa/prod decision)**
| | Workers Free | Workers Paid ($5/mo, whole account) |
|---|---|---|
| Daily cap | 100k requests/day across the account; then **all** the account's Workers fail until 00:00 UTC | None |
| Bill | Always $0 | 10M requests + 30M CPU-ms included, then ~$0.30/M requests; **no spending cap** |
| Limits | 50 subrequests, 10 ms CPU (nominal) | 10,000 subrequests (configurable), 30 s CPU |

Requests blocked by Cloudflare's DDoS protection or a zone WAF rule never reach the Worker and are not billed on either plan.

**Smoke tests (`https://dev-weather-api.weekendwanderings.com`)**
| Check | Result |
|---|---|
| `/health` | ✅ `UP`, `environment: dev` |
| `/geo` | ✅ all regions |
| Cold `/forecasts/real` (fresh `CACHE_VERSION` probe, after the fix) | ✅ **32/32**, 0 subrequest errors, ~3.1 s |
| Warm `/forecasts/real` | ✅ identical body, ~0.5 s (5.1 MB) |
| `/forecasts/hourly/real`, 400 / 404 validation | ✅ |
| CORS allowed / denied | ✅ ACAO only for allowed origins |
| Security headers | ✅ HSTS, nosniff, SAMEORIGIN |
| WTA | ✅ 400 without region; second call 0.11 s vs 0.97 s (edge cache) |
| `weather-cf-dev.karwande.workers.dev` | ✅ 404 (disabled) |

**Checks**
| Check | Result |
|---|---|
| `yarn lint` | ✅ clean |
| `yarn test` | ✅ 21 suites, 186 tests |
| `yarn build` | ✅ |
| `yarn sam:validate` | ✅ valid |
| `yarn cf:typecheck` | ✅ |
| `yarn cf:test` | ✅ 16 passed |
| `wrangler deploy --dry-run --env dev` | ✅ 833 KiB (203 KiB gzip) |

**Follow-ups**
1. ~~**CPU time on Free.**~~ Fixed in M9. Tail logs showed ~100–126 ms CPU for both cold and warm `/forecasts/real` (the warm path parses and re-serializes the 5.1 MB cached response). Requests succeed today, but Free's nominal limit is 10 ms. Possible fix: on a warm hit, stream the cached body directly (store the first forecast date in a header for the freshness check), which takes CPU near zero. A cold build still parses 32 upstream payloads.
2. qa/prod custom domains (`qa-weather-api…`, `weather-api…`) are added when those envs are deployed.

---

## M7: Session auth on the Worker

**Goal:** only browsers running the website can use the API, with throttling per user session instead of only per IP.

**Why Turnstile and not an API key:** anything shipped to a browser can be copied (the frontend's current `VITE_WEATHER_JWT_TOKEN` is in the public bundle, and the API never checked it). Instead, the browser passes an invisible **Cloudflare Turnstile** challenge (free), the Worker verifies it with Cloudflare and issues a **short-lived signed session token**, and API calls carry that token. Scripts must solve a Turnstile challenge for every session, which makes bulk abuse expensive. It cannot prove that a request came from our code.

**Flow**
1. The browser gets a Turnstile token (invisible widget, site key in the frontend).
2. `POST /auth/session` with `{ "turnstileToken": "…" }`. The Worker calls `siteverify` with the secret and requires `success` and a `hostname` from our sites. It returns `{ token, expiresAt }` (60 min, `Cache-Control: no-store`).
3. API calls send `Authorization: Bearer <token>`. The token is `base64url({sid, exp}).base64url(HMAC-SHA256)`, verified with `crypto.subtle.verify` (constant-time). Nothing is stored server side.

**Changes**
| File | Change |
|---|---|
| `src/worker/auth.ts` (new) | `issueSession`, `verifySession`, `bearerToken`, `verifyTurnstile`, `allowedHostnames` (Web Crypto only, no new deps) |
| `src/worker/routes/session.ts` (new) | `POST /auth/session` (400 missing token, 403 failed challenge or foreign hostname, 500 misconfigured) |
| `src/worker/middleware.ts` | `requireSession` (401 `{ error: 'unauthorized' }`, when `AUTH_MODE = "required"`); `rateLimit()` takes a key function (`byIp`, `bySessionOrIp`); CORS allows `POST` |
| `src/worker/app.ts` | `/auth/*` limited by `SESSION_RATE_LIMITER` (10/min per IP); `requireSession` on `/geo`, `/geo/*`, `/forecasts/*`, `/api/wta/*`; the forecast limit (20/min) is now **per session** (per IP without one) |
| `src/worker/env.ts` | `AUTH_MODE`, `SESSION_TTL_MINUTES`, `TURNSTILE_HOSTNAMES`, secrets `TURNSTILE_SECRET_KEY` / `SESSION_SIGNING_KEY`, `SESSION_RATE_LIMITER` |
| `wrangler.toml` | `AUTH_MODE`: local and dev `required`, qa/prod `off` until their frontends send tokens. `SESSION_RATE_LIMITER` per env (namespace ids 1003/1013/1023/1033). Local `TURNSTILE_HOSTNAMES = "localhost,example.com"` (test keys report `example.com`) |
| `vitest.config.mts` | Test bindings for the two new secrets |
| `src/worker/app.spec.ts` | Requests carry a session by default (`auth: false` to opt out); 15 new tests (below) |

**Open vs protected**
- Open: `/`, `/health`, `POST /auth/session`, and every CORS preflight (`OPTIONS` is answered by the CORS middleware before the session check).
- Protected: `/geo`, `/geo/:id`, all `/forecasts/*` (including `POST /forecasts/clear`), `/api/wta/*`.

**Dev setup (done)**
- Turnstile widget **`weather-dev`** (invisible) created through the API. Site key `0x4AAAAAAGk4ITFEKE8PF9-e` (public, goes in the frontend). Hostnames: `dev-weather-react.onrender.com`, `beta-weather-react.onrender.com`, `localhost`.
- Secrets on `weather-cf-dev`: `TURNSTILE_SECRET_KEY` (from the widget; also visible in the dashboard under Turnstile) and `SESSION_SIGNING_KEY` (`openssl rand -base64 32`). Neither was printed or stored. Rotating the signing key logs out every session.
- Local `wrangler dev`: add `TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA` and any `SESSION_SIGNING_KEY` to `.dev.vars`, and use the test site key `1x00000000000000000000AA` in the frontend.

**What the tests cover (30 total, 15 new)**
- 401 without a token on every protected path; `/` and `/health` stay open
- Rejected tokens: forged payload, altered signature, signed with another key, expired, malformed
- Valid token accepted; `AUTH_MODE = "off"` skips the check
- `/auth/session`: issues a working token (siteverify mocked); 403 for a failed challenge and for a foreign hostname; 400 without a token or with a non-JSON body; 429 on the 11th request in a minute
- Forecast rate limit is per session: a second session from the same IP has its own budget
- Preflights answered (204) for `POST /auth/session` and protected routes

**Smoke tests (`https://dev-weather-api.weekendwanderings.com`)**
| Request | Result |
|---|---|
| `/health`, `/` | ✅ 200 |
| `/geo`, `/geo/cities`, `/forecasts/real`, `/forecasts/hourly/real`, `/forecasts/location/seattle/real`, `/api/wta/reports`, `POST /forecasts/clear` without a token | ✅ 401 |
| Bad bearer token | ✅ 401 |
| `POST /auth/session` with no body | ✅ 400 |
| `POST /auth/session` with a bogus Turnstile token | ✅ 403 (real `siteverify` call with the real secret) |
| Preflight on `/forecasts/real` | ✅ 204 |

The full flow (real Turnstile token → session → data) is verified in M8 with the frontend.

**Optional WAF rule (dashboard: weekendwanderings.com → Security → WAF → Custom rules → Block)**
Requests without any `Authorization` header are blocked at the edge, before the Worker, so they are not billed and don't count toward the 100k/day Free limit. Forged tokens still reach the Worker and get a cheap 401.
```
(http.host eq "dev-weather-api.weekendwanderings.com"
 and http.request.method ne "OPTIONS"
 and not http.request.uri.path in {"/" "/health" "/auth/session"}
 and not any(lower(http.request.headers.names[*])[*] eq "authorization"))
```
Not applied: the wrangler token has `zone (read)` only, and the expression was not tested here. Paste it into the expression editor (which validates it), then check that `curl …/geo` returns Cloudflare's block page (403) and `/health` still returns 200.

**Checks**
| Check | Result |
|---|---|
| `yarn lint` | ✅ clean |
| `yarn test` | ✅ 21 suites, 186 tests |
| `yarn build` | ✅ |
| `yarn sam:validate` | ✅ valid |
| `yarn cf:typecheck` | ✅ |
| `yarn cf:test` | ✅ 30 passed |
| `wrangler deploy --dry-run --env dev` | ✅ 839 KiB (205 KiB gzip), 3 rate-limit bindings |

**Follow-ups**
1. The frontend must send session tokens (M8) before qa/prod can use `AUTH_MODE = "required"`.
2. qa/prod need their own Turnstile widgets (or the same widget with more hostnames) and secrets when they are deployed.

---

## M8: Frontend session client (weather-react)

**Goal:** the website gets a session from the Worker and sends it on every API call, while still working unchanged against Lambda.

**Repo:** `weather-react`, branch **`feature/turnstile-session`** (from `master`, committed locally, **not pushed or deployed**).

**Changes (weather-react)**
| File | Change |
|---|---|
| `src/api/session.ts` (new) | `createSessionManager()`: loads Turnstile (`render=explicit`), runs the invisible widget, POSTs to `/auth/session`, keeps `{token, expiresAt}` in memory and `sessionStorage`, renews 1 min before expiry, and shares one in-flight request between callers. **Disabled when `VITE_TURNSTILE_SITE_KEY` is unset** (`getSession()` → `null`) |
| `src/api/apiFetch.ts` (new) | Wraps `fetchWithRetries`: adds `Authorization: Bearer <session>`; on 401 clears the session, gets a new one and retries **once**. With sessions disabled it sends the legacy `VITE_WEATHER_JWT_TOKEN` (if set), as before |
| `SummaryTableLoader.tsx`, `LocationDetailWrapper.tsx`, `HourlyForecastPage.tsx`, `src/api/hourlyForecast.ts`, `src/api/locationForecast.ts` | `fetchWithRetries` + hand-built JWT header → `apiFetch` (the duplicated `WEATHER_JWT_TOKEN` constants are gone) |
| `TripReports.tsx` | Plain `fetch` → `apiFetch(…, { maxRetries: 0 })` (WTA calls now carry the session too) |
| `render.yaml`, `.env.example` | Document `VITE_TURNSTILE_SITE_KEY` (set it only where `VITE_WEATHER_API` points at the Worker) |
| `src/api/session.test.ts`, `src/api/apiFetch.test.ts` (new) | 13 unit tests |

**Decisions**
- **The site key is not committed in `.env.development`.** That file still points at the dev Lambda, which has no `/auth/session`; with a key set, every page load would run Turnstile and fail the session call first. For local testing against the Worker, `.env.development.local` (git-ignored) sets `VITE_WEATHER_API=https://dev-weather-api.weekendwanderings.com` and the dev site key.
- If a session can't be created (e.g. Turnstile blocked by an extension), the request goes out without a token, and the page shows its usual error.

**Worker change found during this milestone (this repo)**
- Forecast and WTA responses were `Cache-Control: public, …, s-maxage=…` (copied from Express). With auth, a shared cache could hand an authenticated response to a client without a token. They are now **`private, max-age=…`** (the browser still caches them). `src/worker/routes/forecasts.ts`, `src/worker/routes/wta.ts`; the test asserts the header. Deployed to dev.

**End-to-end check (Chrome, local frontend → dev Worker, storage cleared)**
| Step | Result |
|---|---|
| Page load | ✅ Turnstile script + invisible challenge → `POST /auth/session` 200 → `GET /forecasts/real` 200; summary table rendered with all regions |
| Stale token (`sessionStorage` set to an invalid token), then open Leavenworth → Trip Reports | ✅ `/api/wta/reports` 401 (×2, React StrictMode), **one** new Turnstile challenge + `/auth/session` 200, both retries 200, 6,588 trip reports rendered |
| Forecast reload with the invalid token | 200 from the **browser's HTTP cache** (the Worker was never called), which is what led to the `private` change above |

**Checks (weather-react)**
| Check | Result |
|---|---|
| `npm test` (vitest) | ✅ 13 files, 154 tests (13 new) |
| `npm run lint` | ✅ no errors |
| `npm run build` | ✅ |
| `tsc --noEmit` | 8 errors, all pre-existing in old test files (same count on `master`); none in changed files |

`yarn test` fails locally with "command not found: vitest" (yarn install state); `npm test` runs the same script.

**Checks (this repo, after the `private` change)**
| Check | Result |
|---|---|
| `yarn lint` | ✅ clean |
| `yarn cf:typecheck` | ✅ |
| `yarn cf:test` | ✅ 30 passed |

**Follow-ups**
1. **Rollout (needs a decision):** point the dev frontend at the Worker, i.e. set `VITE_WEATHER_API` and `VITE_TURNSTILE_SITE_KEY` on the Render dev service, then push and merge `feature/turnstile-session`. The branch is safe to merge before that: without the site key it behaves as today.
2. Production widget/hostnames for qa/prod, then `AUTH_MODE = "required"` there.
3. Unrelated, seen while testing: `/location/seattle` shows "Location not found" because slugs come from the description (`seattle-city`).

---

## M9: Warm-path CPU + Pacific-date freshness

**Goal:** fit warm `/forecasts/real` requests within Workers Free's 10 ms CPU budget (M6 follow-up 1).

**Changes**
| File | Change |
|---|---|
| `src/worker/forecastService.ts` | The whole response is cached as the **final serialized body** (`{"data": …}`, no nulls) under `forecasts-real-body`, with its first forecast date in an `X-Forecast-First-Date` header. A current hit returns the cached stream as is, with no parse or re-serialize. `getAllRegions()` → `getAllRegionsBody()` |
| `src/worker/edgeCache.ts` | `getRaw()` (the stored `Response`) and `setRaw()` (serialized body + extra headers); `set()` uses `setRaw()` |
| `src/worker/routes/forecasts.ts` | `/forecasts/real` sends the body directly; response headers shared in `RESPONSE_HEADERS` |
| `src/api/weather/forecastAssembler.ts` | New `todayIn(timeZone)` and `isFirstDateCurrent(firstDate, timeZone = 'UTC')`; `isForecastCurrent` delegates to it (Lambda keeps UTC) |
| Tests | Worker: warm hit is byte-identical; previous-day and headerless (old-format) entries are rebuilt; mock dates use the Pacific date. Jest: `todayIn` / `isFirstDateCurrent` |

**Bug found and fixed: UTC vs Pacific date (M3 follow-up 1)**
- Visual Crossing's first date is each location's local (Pacific) date; the freshness check compared it with the **UTC** date. From ~4 pm Pacific to midnight every cached whole response counted as stale.
- **M6 had made this much worse.** Before, a stale rebuild reused the per-location entries. After M6, a full rebuild only reuses the partial-build entry, which is written only for incomplete builds. So every request in that window re-fetched all 32 locations: the probe at 4:01 pm Pacific showed **128 Visual Crossing calls for 4 requests**.
- The Worker now compares with today in `America/Los_Angeles` (`FORECAST_TIME_ZONE`; all locations are in Washington).

**Live probe (dev, fresh `CACHE_VERSION`, at ~4 pm Pacific / after midnight UTC)**
| Request | CPU | Wall | Visual Crossing calls |
|---|---|---|---|
| Before: warm × 3 | 107–146 ms | 3.1–4.0 s | 32 each (rebuilt every time) |
| After: cold | 90 ms | 2.6 s | 32 |
| After: warm × 3 | **2–6 ms** | 0.7–0.8 s (5.1 MB download) | **0** |

Warm body byte-identical to the cold one; 32/32 locations. The probe deploys `AUTH_MODE=off` for about a minute (no way to mint a session from the CLI); dev was restored to `required` and verified with 401s.

**Remaining CPU note:** a cold build (≈90 ms) is still above the nominal 10 ms. It happens once per TTL per data center and succeeded every time. If Cloudflare starts enforcing it on cold builds, the options are Workers Paid or splitting the build across requests.

**Checks**
| Check | Result |
|---|---|
| `yarn lint` | ✅ clean |
| `yarn test` | ✅ 21 suites, 189 tests |
| `yarn build` | ✅ |
| `yarn sam:validate` | ✅ valid |
| `yarn cf:typecheck` | ✅ |
| `yarn cf:test` | ✅ 33 passed |
| `wrangler deploy --dry-run --env dev` | ✅ 839 KiB (205 KiB gzip) |

---

## M10: Staging + prod and the deploy workflow

**Goal:** two Worker environments with one hop per change, deployed by CI.

**Environments**
| | Staging | Prod |
|---|---|---|
| Worker | `weather-cf-staging` | `weather-cf-prod` |
| API URL | `https://staging-weather-api.weekendwanderings.com` | `https://weather-api.weekendwanderings.com` |
| Frontend (Render) | `dev-weather-react.onrender.com` (also beta, localhost) | `weather.weekendwanderings.com`, `weather-react.onrender.com` |
| Deployed by | Every push to master (`deploy-worker.yml`) | Manual run of `deploy-worker.yml` (type `deploy`) |
| Cache TTL | 12 h | 3 h |
| Turnstile widget | `weather-staging` (site key `0x4AAAAAAGk4ITFEKE8PF9-e`) | `weather-prod` (site key `0x4AAAAAAGm7yYB0QDKdjNZJ`) |

**Changes**
| File | Change |
|---|---|
| `wrangler.toml` | `[env.dev]` and `[env.qa]` replaced by `[env.staging]` (route, `workers_dev = false`, `AUTH_MODE = "required"`, rate-limit namespaces 1041–1043). `[env.prod]` gets its route, `workers_dev = false`, `AUTH_MODE = "required"`, and `weather-react.onrender.com` in `ALLOWED_ORIGINS` |
| `package.json` | `cf:deploy:dev` / `cf:deploy:qa` → `cf:deploy:staging` (`cf:deploy:prod` kept) |
| `.github/workflows/deploy-worker.yml` (new) | Push to master → typecheck, `cf:test`, deploy staging, smoke test. `workflow_dispatch` with `confirm: deploy` → the same for prod (master only). Smoke test: `/health` 200 with the right `environment`, `/geo` and `/forecasts/real` 401, preflight 204 |
| `.github/workflows/ci.yml` | The `worker` job dry-runs both staging and prod |

**Done in Cloudflare**
- Deployed `weather-cf-staging` and set its secrets. `TURNSTILE_SECRET_KEY` was read from the widget through the API; `SESSION_SIGNING_KEY` is new; `VC_API_KEY` came from `.dev.vars`. None were printed.
- Renamed Turnstile widget `weather-dev` → `weather-staging`. The site key and hostnames are unchanged.
- **Deleted `weather-cf-dev`** and its custom domain. `dev-weather-api.weekendwanderings.com` no longer resolves.

**Staging verification**
| Check | Result |
|---|---|
| `/health` | ✅ 200, `environment: staging` |
| `/geo`, `/forecasts/real`, `/api/wta/reports` without a token | ✅ 401 |
| Preflight (allowed and disallowed origin) | ✅ 204 |
| `POST /auth/session` with a bogus Turnstile token | ✅ 403 (real `siteverify`) |
| Cold-build probe (fresh `CACHE_VERSION`, auth off for ~1 min) | ✅ 32/32, 0 subrequest errors; CPU cold 144 ms, warm **1 ms / 7 ms**; warm body byte-identical |
| Browser (local frontend → staging, storage cleared) | ✅ Turnstile → `/auth/session` 200 → `/forecasts/real` 200 |
| Workflow smoke-test step, run locally against staging | ✅ passed |

**Before the workflow can run (user)**
1. Create a Cloudflare API token: Dashboard → My Profile → API Tokens → **Edit Cloudflare Workers** template. Limit it to this account and the zone `weekendwanderings.com`.
2. Add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` (shown by `npx wrangler whoami`) as secrets of the GitHub environments **`qa`** (used by staging deploys) and **`production`** (used by prod deploys). ✅ Done.
3. Prod deploys wait for the `production` environment's required reviewer before they run.

**Bot Fight Mode and the CI smoke test:** Bot Fight Mode is on for the zone, and it sends a managed challenge (403, `cf-mitigated: challenge`) to curl from GitHub's runners (Microsoft cloud IPs). The Free plan has no per-path bypass. When challenged, the smoke test skips the HTTP checks and instead checks with `wrangler deployments status` that the version just deployed serves 100% of traffic. Browser visitors aren't affected.

**Prod deploy (2026-12-08)**
- Created Turnstile widget `weather-prod` (invisible; `weather.weekendwanderings.com`, `weather-react.onrender.com`) and set the three secrets on `weather-cf-prod`. None were printed.
- First deploy through the manual workflow, approved in the `production` environment: version `2bd1c7e1`.

| Check | Result |
|---|---|
| `/health` | ✅ 200, `environment: prod` |
| `/geo`, `/forecasts/real`, `/api/wta/reports` without a token | ✅ 401 |
| Preflight from `https://weather.weekendwanderings.com` | ✅ 204, origin allowed |
| `POST /auth/session` with a bogus Turnstile token | ✅ 403 |
| Cold-build probe (auth off for ~1 min, real cache version so the cache was warmed) | ✅ 32/32, 0 subrequest errors; CPU cold 166 ms, warm **6 ms / 2 ms**; warm body byte-identical |
| Restore | ✅ `wrangler rollback` to `2bd1c7e1`; 401s confirmed |

**To switch the prod frontend** (Render prod service), set `VITE_WEATHER_API=https://weather-api.weekendwanderings.com` and `VITE_TURNSTILE_SITE_KEY=0x4AAAAAAGm7yYB0QDKdjNZJ`, then redeploy. Rollback: restore the Lambda URL, remove the site key, and redeploy.

### Runbook

**Deploy**
- Staging: merge to master. `deploy-worker.yml` runs and smoke-tests.
- Prod: Actions → *Deploy Worker* → Run workflow on master → type `deploy`.
- Manual alternative: `yarn cf:deploy:staging` / `yarn cf:deploy:prod` (needs `wrangler login`).

**First prod deploy (one time)**
1. Create the Turnstile widget `weather-prod` (invisible; hostnames `weather.weekendwanderings.com`, `weather-react.onrender.com`).
2. Set the secrets on `--env prod`: `VC_API_KEY`, `TURNSTILE_SECRET_KEY` (from the widget), and `SESSION_SIGNING_KEY` (`openssl rand -base64 32`).
3. Run the prod workflow, then do a cold-build probe and tail the logs.
4. Optional: WAF rule for `weather-api.weekendwanderings.com` (expression in M7) and a Cloudflare usage notification.

**Point a frontend at the Worker** (Render service → Environment, then redeploy, since `VITE_*` values are baked in at build time)
- Staging (`dev-weather-react`): `VITE_WEATHER_API=https://staging-weather-api.weekendwanderings.com`, `VITE_TURNSTILE_SITE_KEY=0x4AAAAAAGk4ITFEKE8PF9-e`
- Prod: `VITE_WEATHER_API=https://weather-api.weekendwanderings.com`, `VITE_TURNSTILE_SITE_KEY=<weather-prod site key>`

**Rollback**
- Frontend back to Lambda: set `VITE_WEATHER_API` back to the Lambda URL, remove `VITE_TURNSTILE_SITE_KEY`, and redeploy on Render. Lambda is untouched.
- Worker to the previous version: `npx wrangler rollback --env <staging|prod>` (or Dashboard → Workers → Deployments).

**Rotate secrets**
| Secret | How | Effect |
|---|---|---|
| `SESSION_SIGNING_KEY` | `openssl rand -base64 32 \| tr -d '\n' \| npx wrangler secret put SESSION_SIGNING_KEY --env <env>` | All sessions end; the frontend gets a 401, starts a new session and retries, so users don't notice |
| `TURNSTILE_SECRET_KEY` | Dashboard → Turnstile → widget → rotate secret, then `wrangler secret put TURNSTILE_SECRET_KEY --env <env>` | No frontend change |
| Turnstile site key | New widget only: new site key on Render (rebuild) and new secret on the Worker, at about the same time | New sessions fail while the two are out of step; existing sessions last up to 60 min |
| `VC_API_KEY` | `wrangler secret put VC_API_KEY --env <env>` | None |

**Invalidate the edge cache everywhere:** bump `CACHE_VERSION` for the env in `wrangler.toml` and deploy (`POST /forecasts/clear` only clears one data center).

**Checks**
| Check | Result |
|---|---|
| `yarn lint` | ✅ clean |
| `yarn test` | ✅ 21 suites, 189 tests |
| `yarn build` | ✅ |
| `yarn sam:validate` | ✅ valid |
| `yarn cf:typecheck` | ✅ |
| `yarn cf:test` | ✅ 33 passed |
| `wrangler deploy --dry-run --env staging` / `--env prod` | ✅ 840 KiB (205 KiB gzip) each |

---

## M11: Remove Lambda/SAM and the Express app

**Context:** both frontends call the Worker (staging: `dev-weather-react`, prod:
`weather.weekendwanderings.com`, verified in Chrome). Nothing calls Lambda.

**Removed**
| Area | Files |
|---|---|
| Lambda/SAM/Claudia | `lambda.js`, `template.yaml`, `samconfig.toml`, `.samignore`, `claudia.json`, `Makefile`, S3 bucket scripts |
| Express app | `src/index.ts`, `src/routes/`, `src/middleware/`, Express-only services (`weather_service`, `visual_crossing`, `wta_service`, `geo_service`, mocks, S3 cache, NodeCache, health checks, `configParser`, `corsConfig`, swagger), `public/`, `tests/` mock data, Express integration tests, `Procfile`, `tsconfig.build.json`, `babel.config.js` |
| Tooling | Bruno collection (tested the Express server), git-properties and mock-data scripts, Lambda-era CI/Slack notes |
| CI | `deploy-qa.yml`, `deploy-prod.yml`, `prod-deployment-reminder.yml`, the `deploy-dev` job in `ci.yml` |
| Dead shared code | `getOrBuildForecastResponse` and `isForecastCurrent` (UTC freshness, Lambda only). `isFirstDateCurrent` now requires a time zone |
| Dependencies | express and its middleware, `@vendia/serverless-express`, `@aws-sdk/client-s3`, `node-cache`, `axios`, swagger, `@usebruno/cli`, nodemon, babel, supertest, and others. Runtime deps left: `hono`, `cheerio`, `js-yaml` |

**Kept:** the Worker, the shared core it imports (found by following imports
from `src/worker`), and their tests. Jest still runs the shared-core unit tests.

**Not done:** the AWS stacks `weather-expressjs-{dev,qa,prod}` and their API
Gateways are still deployed, as the user chose. Tear down with
`sam delete --stack-name <name> --region us-west-1 --profile claudia`. The
shared `gadzooks-sam-artifacts` bucket is used by other projects.

**Other changes:** `ci.yml`'s `test` job runs lint, the shared-core typecheck
and Jest coverage. `README.md`, `CLAUDE.md`, `docs/CI-CD.md` and
`docs/DEPENDABOT.md` describe only the Worker. `.env.example` is replaced by
`.dev.vars.example`.
