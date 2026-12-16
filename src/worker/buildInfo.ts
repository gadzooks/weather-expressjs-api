// buildInfo.ts
// Which commit this Worker was deployed from, with its latest changes, for
// GET /health (the app's Settings → About). The deploy workflow overwrites
// this file with scripts/write-build-info.mjs; the committed copy says
// "unknown" (local dev, tests).
import type { BuildInfo } from './buildInfoTypes';

export type { BuildCommit, BuildInfo } from './buildInfoTypes';

export const buildInfo: BuildInfo = {
  commit: null,
  builtAt: null,
  changes: []
};
