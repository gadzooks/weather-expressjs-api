# Dependabot Automated Workflow

This document explains how Dependabot automatically handles dependency updates from PR creation through production deployment.

## Automated Flow

```
┌─────────────────────────────────────────────────────────────┐
│  Monday 9 AM PT: Dependabot scans for updates               │
└───────────────────────┬─────────────────────────────────────┘
                        │
                        ▼
              ┌──────────────────┐
              │  Dependabot PR   │
              │  Created         │
              └────────┬─────────┘
                       │
                       ▼
              ┌──────────────────┐
              │  Auto-Approve    │ ← dependabot-auto-merge.yml
              │  (Instant)       │
              └────────┬─────────┘
                       │
                       ▼
              ┌──────────────────┐
              │  CI Triggered    │ ← ci.yml
              │  - Lint, types   │
              │  - Unit tests    │
              │  - Worker tests  │
              │  - Security Scan │
              └────────┬─────────┘
                       │
                       │ (All checks passed)
                       │
                       ▼
              ┌──────────────────┐
              │  Auto-Merge      │ ← dependabot-auto-merge.yml
              │  Squash to Master│
              └────────┬─────────┘
                       │
                       ▼
              ┌──────────────────┐
              │  Deploy staging  │ ← deploy-worker.yml
              │  (needs PAT *)   │
              └────────┬─────────┘
                       │
                       ▼
              ┌──────────────────┐
              │  Production      │ ← Manual trigger when ready
              │  (Manual)        │
              └──────────────────┘
```

## What Gets Auto-Merged

\* A merge made with `GITHUB_TOKEN` starts no workflows, so without a
`PAT_TOKEN` **Dependabot secret** the update reaches staging only with the next
push to master that touches Worker files (see section 3 below).

**✅ Automatically merged (no human intervention):**

- Minor version updates (e.g., `1.2.0` → `1.3.0`)
- Patch updates (e.g., `1.2.0` → `1.2.1`)
- GitHub Actions minor and patch updates
- npm updates are grouped together to reduce PR noise

**❌ Requires manual review:**

- Major version updates (e.g., `1.x.x` → `2.0.0`)
  - npm majors are ignored in `dependabot.yml`, so no PR is opened
  - GitHub Actions majors get a PR and a comment asking for review; the
    workflow reads the update type with `dependabot/fetch-metadata`
  - Review the changelog and merge manually once checks pass. For
    `hashicorp/setup-terraform`, also run the _Cloudflare infra_ workflow
    by hand: its plan can't reach secrets on Dependabot PRs.

**Branch must be up to date**

The master ruleset requires PR branches to be up to date, and Dependabot only
rebases on conflicts. A push to master while a Dependabot PR is open leaves it
waiting: comment `@dependabot rebase`, or use _Update branch_ on the PR.

## Configuration Files

### 1. `.github/dependabot.yml`

Configures Dependabot behavior:

- **Schedule:** Weekly on Mondays at 9 AM PT
- **Grouping:** Minor/patch updates grouped into single PRs
- **Limits:** Max 10 open PRs at a time
- **Ignores:** Major version updates (manual review required)
- **Labels:** Adds `dependencies` and `automated` labels

### 2. `.github/workflows/dependabot-auto-merge.yml`

Handles automatic approval and merging:

- **Triggers:** On Dependabot PR creation/update
- **Update type:** Read with `dependabot/fetch-metadata`
- **Minor/patch:** Approves the PR and enables auto-merge (squash commit)
- **Major:** Comments asking for a manual review

## GitHub Settings Required

### 1. Branch Protection Rules

Ensure branch protection is enabled for `master`:

**Go to:** Settings → Branches → Edit rule for `master`

**Required settings:**

- ✅ **Require a pull request before merging**
- ✅ **Require status checks to pass before merging**
  - Select: `test` (required)
  - Select: `security` (required)
- ✅ **Require branches to be up to date before merging**
- ✅ **Allow auto-merge** (CRITICAL for auto-merge to work)

**Optional settings:**

- ❌ Uncheck "Require approvals" (Dependabot already auto-approves)
  - OR set to 1 approval (auto-approve workflow provides this)

### 2. GitHub Actions Permissions

**Go to:** Settings → Actions → General → Workflow permissions

**Required settings:**

- ✅ **Read and write permissions**
- ✅ **Allow GitHub Actions to create and approve pull requests**

Without these permissions, the auto-approve and auto-merge steps will fail.

### 3. Personal Access Token (PAT) as a Dependabot secret

**Why needed:** A merge made with `GITHUB_TOKEN` starts no other workflows, so
the push to master neither runs CI nor deploys to staging. A merge made with a
PAT counts as yours and does both.

Workflow runs started by Dependabot can read **Dependabot secrets only**, not
Actions secrets, so the PAT must be stored as a Dependabot secret.

**Create a PAT:**

1. Go to **GitHub Settings** (your profile, not repository) → Developer settings → Personal access tokens → Tokens (classic)
2. Click **Generate new token (classic)**
3. Name: `Dependabot Auto-Merge`
4. Expiration: `No expiration` (or set reminder to rotate)
5. Select scopes:
   - ✅ **repo** (Full control of private repositories)
   - ✅ **workflow** (Update GitHub Action workflows)
6. Click **Generate token**
7. Copy the token (you won't see it again!)

**Add the PAT as a Dependabot secret:**

```bash
gh secret set PAT_TOKEN --app dependabot   # paste the token when asked
```

Or: repository **Settings → Secrets and variables → Dependabot → New
repository secret**, name `PAT_TOKEN`.

**Result:** Dependabot merges are attributed to you, so CI runs on master and
the Worker deploys to staging.

**Without it:** minor and patch updates still auto-merge, with `GITHUB_TOKEN`,
but they reach staging only with the next push to master that touches Worker
files.

### 3. Enable Dependabot Alerts (Optional)

**Go to:** Settings → Security & analysis

Enable:

- ✅ **Dependabot alerts**
- ✅ **Dependabot security updates** (auto-creates PRs for security vulnerabilities)

## How It Works

### 1. Dependabot Creates PR

- Runs every Monday at 9 AM PT
- Groups minor/patch updates together
- Creates PR with detailed changelog
- Adds `dependencies` label

### 2. Auto-Merge Workflow Runs

- Detects PR is from `dependabot[bot]`
- Minor/patch: approves the PR and enables auto-merge
- Major: leaves a comment asking for a manual review

### 3. CI Workflow Runs

- Tests must pass
- Security scan must complete
- If ANY check fails, auto-merge will NOT happen

### 4. Auto-Merge Triggers

- Only runs after CI completes successfully
- Uses GitHub's native auto-merge feature
- Squashes commits into single commit
- Merges to master

### 5. Staging Deployment Triggers

- Runs on merge to master when Worker files change (`package.json` and `yarn.lock` included), if the merge was made with `PAT_TOKEN`
- Uses `deploy-worker.yml`
- No manual intervention needed

### 6. Production Deployment

- Still requires manual trigger
- Gives you control over production releases
- Run *Deploy Worker* from the Actions tab (type `deploy`) once staging is verified

## Monitoring Dependabot

### View Dependabot PRs

```bash
# List all open Dependabot PRs
gh pr list --author "dependabot[bot]"

# View specific PR
gh pr view <PR_NUMBER>
```

### Check Auto-Merge Status

```bash
# Check if auto-merge is enabled on a PR
gh pr view <PR_NUMBER> --json autoMergeRequest

# Disable auto-merge if needed
gh pr merge --disable-auto <PR_NUMBER>
```

### View Dependabot Alerts

**Go to:** Security → Dependabot alerts

Shows:

- Vulnerable dependencies
- Severity level
- Suggested updates
- Auto-created PRs

## Manual Intervention Scenarios

### When to Manually Review

**1. Major version updates:**

- Check changelog for breaking changes
- Update code if API changes
- Run tests locally before merging

**2. Failed CI checks:**

- Review test failures
- Check if update introduced regression
- May need code changes to fix compatibility

**3. Security vulnerabilities:**

- Review severity and impact
- Test thoroughly in dev environment
- May want faster merge path for critical fixes

**4. GitHub Actions updates without PAT_TOKEN:**

- If `PAT_TOKEN` secret is not configured
- Auto-approve will work, but auto-merge will fail
- Workflow will leave a comment explaining the limitation
- Simply merge manually after CI passes

### How to Manually Merge

```bash
# Approve and merge from command line
gh pr review --approve <PR_NUMBER>
gh pr merge --squash <PR_NUMBER>

# Or use GitHub UI
# Go to PR → Review changes → Approve → Squash and merge
```

## Disabling Auto-Merge

If you want to disable auto-merge for specific updates:

### Option 1: Close Dependabot PR

```bash
# Close PR (Dependabot will stop creating updates for this dependency)
gh pr close <PR_NUMBER>

# Add comment to explain why
gh pr comment <PR_NUMBER> --body "Skipping this update due to [reason]"
```

### Option 2: Ignore Dependency Updates

Edit `.github/dependabot.yml`:

```yaml
ignore:
  - dependency-name: 'package-name'
    versions: ['>=2.0.0'] # Ignore all 2.x versions
```

### Option 3: Disable Auto-Merge Workflow

Temporarily disable by adding to workflow file:

```yaml
# Add to dependabot-auto-merge.yml
if: false # Disables the entire workflow
```

## Troubleshooting

### Auto-merge not working

**Check:**

1. Branch protection has "Allow auto-merge" enabled
2. All required checks are passing
3. GitHub Actions has write permissions
4. Workflow logs for errors
5. If PR touches workflows, check if `PAT_TOKEN` secret is configured

**Common causes:**

- **"refusing to allow a GitHub App to create or update workflow"** - This PR modifies workflow files and needs `PAT_TOKEN` secret. See "Personal Access Token" setup above.
- **Branch protection not configured** - Enable "Allow auto-merge" in branch protection rules
- **CI checks failing** - Auto-merge waits for all required checks to pass

**Fix:**

```bash
# Re-enable auto-merge manually
gh pr merge --auto --squash <PR_NUMBER>

# Or if PAT issue, merge directly after CI passes
gh pr merge --squash <PR_NUMBER>
```

### Dependabot PRs not being created

**Check:**

1. Dependabot is enabled in repository settings
2. `.github/dependabot.yml` syntax is valid
3. Check Dependabot logs: Settings → Insights → Dependency graph → Dependabot

### CI failing on Dependabot PRs

**Common causes:**

- Breaking changes in dependency
- TypeScript type incompatibilities
- Test expectations need updating

**Fix:**

1. Review the dependency changelog
2. Update code to handle changes
3. Push fixes to Dependabot branch:
   ```bash
   gh pr checkout <PR_NUMBER>
   # Make changes
   git commit -am "Fix compatibility with updated dependency"
   git push
   ```

### Too many Dependabot PRs

**Reduce PR volume:**
Edit `.github/dependabot.yml`:

```yaml
open-pull-requests-limit: 5 # Reduce from 10
schedule:
  interval: 'monthly' # Change from weekly
```

## Best Practices

1. **Monitor Slack notifications** - Get notified of all deployments
2. **Review QA after Dependabot merges** - Ensure updates didn't break functionality
3. **Keep major updates manual** - Breaking changes need human review
4. **Check Dependabot alerts weekly** - Even if PRs auto-merge, review what changed
5. **Test production after dependency updates** - Extra verification for critical apps

## Cost Impact

**No hosting cost:**

- Deploys to the Cloudflare Worker are free on the Workers Free plan
- Only merges that change Worker files redeploy staging

**GitHub Actions minutes:**

- Free tier: 2,000 minutes/month
- Each Dependabot PR: ~3-5 minutes (CI)
- Expected weekly usage: ~10-20 minutes
- Well within free tier limits

## Related Documentation

- [CI/CD Pipeline](CI-CD.md) - Complete CI/CD workflow
- [GitHub Dependabot Docs](https://docs.github.com/en/code-security/dependabot)
- [GitHub Auto-Merge Docs](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/incorporating-changes-from-a-pull-request/automatically-merging-a-pull-request)
