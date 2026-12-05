# Cloudflare Workers Migration

This doc tracks the port of the weather API from AWS Lambda (SAM) to Cloudflare Workers.
The Worker is built **side by side** with the existing Lambda deployment. Lambda stays live and
unchanged until the cutover is decided separately.

- **Branch:** `feature/cloudflare-workers`
- **Started:** 2026-12-04

## Decisions

| Decision | Choice | Why |
|---|---|---|
| Rollout | Side by side with Lambda | Keep prod serving traffic while the Worker is built and verified |
| Framework | [Hono](https://hono.dev) | Built for Workers, small, and the routes are thin |
| Caching | Cloudflare edge cache (Cache API, `caches.default`) | Free and unmetered. A per-data-center cache is fine for a mostly PNW audience |
| Shared code | Runtime-agnostic core (config parsing, forecast normalization, lookups) | Lambda and the Worker use the same business logic |
| Mock data | Not served by the Worker (use `yarn start` for mock endpoints) | `tests/mock_service_data` is 8.1 MB, above the Worker bundle limits |
| Plan | Workers Paid ($5/mo) recommended | The free plan allows 50 subrequests per invocation; a cold forecast makes 32 (one per location) |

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
| M6 | Deploy to dev (needs custom domain and Cloudflare account) | ⏳ Pending |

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
1. **`isForecastCurrent` compares against the UTC date.** Visual Crossing's first date is the location's local (Pacific) date, so from about 4–5 pm Pacific until midnight every cached whole response counts as stale and is rebuilt. Both runtimes are affected (cheap rebuilds from the per-location cache, but the S3/edge whole-response layer is bypassed). Fix: compare against the forecast's own timezone (`tzoffset`) or allow "yesterday UTC".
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
