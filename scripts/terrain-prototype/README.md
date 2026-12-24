# Terrain prototype (2026-12-24)

Throwaway scripts behind weather-react `docs/AVALANCHE-TERRAIN-PLAN.md`. Not
used by the Worker or CI. Node 24, no dependencies. The matcher now lives,
tested, in `src/terrain/`; `hikes.json` is the input of
`scripts/terrain/makeFixtures.ts`.

- `wtaHikes.mjs slugs.json hikes.json`: WTA facts per hike (trailhead, high
  point, gain, length), one page a second.
- `match.mjs hikes.json out.json`: finds each hike's route in OSM's path
  network (Overpass, 5 hikes a request, responses cached as `osm-*.json`) and
  checks it against WTA's length and high point (AWS Terrain Tiles, z12).
  `match-results.json` is its output for the 39 hikes in `hikes.json`.
- `exposure.mjs "<OSM name regex>" <lat> <lon> [radiusM]`: steep slopes
  (30–50°) on or within 250 m above a named trail, by aspect and elevation
  (z14 tiles).
