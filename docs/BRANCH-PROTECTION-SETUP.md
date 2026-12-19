# Master Ruleset

`master` is protected by a repository ruleset (Settings → Rules → Rulesets →
`master`), not a classic branch protection rule.

| Rule | Setting |
|---|---|
| Restrict deletions | on |
| Block force pushes | on |
| Require a pull request | on, 0 approvals |
| Required status checks | `test`, `security` (from `ci.yml`), branch must be up to date |
| Bypass list | Repository admin role, **always** |

## What this means

- **You (repo admin) push straight to master.** Git prints "Bypassed rule
  violations" and the push goes through. The push then runs CI and, if it
  passes, deploys to staging (see [CI-CD.md](CI-CD.md)). The pre-commit and
  pre-push hooks run the tests locally first.
- **Everyone else, including Dependabot, needs a PR** with green `test` and
  `security` checks. Dependabot's auto-merge (`gh pr merge --auto`) relies on
  this: without required checks it would merge before CI finished.
- `security` never fails on findings (its steps use `continue-on-error`); it
  only has to complete.

## Changing it

The ruleset can be read and updated with the API:

```bash
gh api repos/gadzooks/weather-expressjs-api/rulesets          # find the id
gh api repos/gadzooks/weather-expressjs-api/rulesets/<id>     # current rules
```

The admin bypass is the entry
`{"actor_type": "RepositoryRole", "actor_id": 5, "bypass_mode": "always"}`
(`5` is the built-in admin role). Remove it from `bypass_actors` to require PRs
from yourself again.

If you rename a job in `ci.yml`, update the required status checks to match,
or Dependabot PRs will wait forever for a check that never reports.
