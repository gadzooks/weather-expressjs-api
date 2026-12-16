// buildInfoTypes.ts
// Shape of buildInfo.ts (kept apart so the deploy can regenerate that file).

export interface BuildCommit {
  /** Short commit hash */
  hash: string;
  /** Commit date, ISO 8601 */
  date: string;
  /** First line of the commit message */
  subject: string;
}

export interface BuildInfo {
  commit: string | null;
  /** When it was deployed, ISO 8601 */
  builtAt: string | null;
  /** Latest changes (merges left out), newest first */
  changes: BuildCommit[];
}
