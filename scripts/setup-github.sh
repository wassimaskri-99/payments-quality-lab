#!/usr/bin/env bash
# One-time GitHub set-up for the 3 environments. Needs the GitHub CLI logged in (`gh auth login`).
# Safe to run twice. Run from the repo root: bash scripts/setup-github.sh
set -euo pipefail

REPO=$(gh repo view --json nameWithOwner -q .nameWithOwner)
ME_ID=$(gh api user -q .id)
echo "Repository: $REPO"

# 1. Branches: main (prod) already exists; create develop (test) from main
if ! git ls-remote --exit-code --heads origin develop >/dev/null; then
  git fetch origin main && git branch -f develop origin/main && git push -u origin develop
fi

# 2. Environments
gh api -X PUT "repos/$REPO/environments/test" >/dev/null
gh api -X PUT "repos/$REPO/environments/preprod" \
  -F 'deployment_branch_policy[protected_branches]=false' -F 'deployment_branch_policy[custom_branch_policies]=true' >/dev/null
gh api -X POST "repos/$REPO/environments/preprod/deployment-branch-policies" -f name='release/*' -f type=branch >/dev/null 2>&1 || true
gh api -X PUT "repos/$REPO/environments/prod" --input - >/dev/null <<JSON
{
  "reviewers": [{ "type": "User", "id": $ME_ID }],
  "deployment_branch_policy": { "protected_branches": false, "custom_branch_policies": true }
}
JSON
gh api -X POST "repos/$REPO/environments/prod/deployment-branch-policies" -f name='v*.*.*' -f type=tag >/dev/null 2>&1 || true
echo "Environments: test (develop), preprod (release/*), prod (tags v*.*.*, approval by you)"

# 3. Protect main and develop: changes arrive by pull request, CI must be green, no force-push
for BRANCH in main develop; do
  gh api -X PUT "repos/$REPO/branches/$BRANCH/protection" --input - >/dev/null <<JSON
{
  "required_status_checks": { "strict": true, "contexts": ["api-contract"] },
  "enforce_admins": false,
  "required_pull_request_reviews": { "required_approving_review_count": 0 },
  "restrictions": null,
  "allow_force_pushes": false,
  "allow_deletions": false
}
JSON
done
echo "Branch protection: main + develop (PR + green CI, no force-push)"
echo "Optional: add MANGOPAY_CLIENT_ID / MANGOPAY_API_KEY as secrets of preprod and prod to use the sandbox."
