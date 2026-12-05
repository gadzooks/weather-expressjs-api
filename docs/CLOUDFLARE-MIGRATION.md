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
| Plan | Workers Paid ($5/mo) recommended | The free plan allows 50 subrequests per invocation; a cold forecast makes 36 |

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
| M1 | Shared core refactor (runtime-agnostic) | ⏳ Pending |
| M2 | Worker scaffold (wrangler, Hono, `/health`, `/regions`) | ⏳ Pending |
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
