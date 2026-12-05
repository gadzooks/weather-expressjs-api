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
| Mock data | Local dev only, not bundled | `tests/mock_service_data` is 8.1 MB, above the Worker bundle limits |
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
| M3 | Forecast routes + edge cache | ⏳ Pending |
| M4 | Remaining routes + middleware (geo, wta, CORS, headers, rate limit) | ⏳ Pending |
| M5 | Worker tests + CI job | ⏳ Pending |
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
