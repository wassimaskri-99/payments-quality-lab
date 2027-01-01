# Git workflow and environments

Three environments, one pipeline (`.github/workflows/deploy.yml`). The **Git ref decides where code goes**.

| Environment | Deployed from | When | Provider | Test hooks | Tests run on the deployed stack | Gate |
| --- | --- | --- | --- | --- | --- | --- |
| **test** | branch `develop` | every merge into develop | Mangopay mock | on | smoke + API + events regression + Postman | automatic |
| **preprod** | branch `release/x.y` | a release candidate is cut | Mangopay sandbox (mock if no keys) | off | smoke + Postman + Karate acceptance | automatic |
| **prod** | tag `vX.Y.Z` on `main` | a release is published | sandbox endpoint (lab: no live account) | off | smoke only | **manual approval** |

Before any deployment the full quality suite runs (`ci.yml`: typecheck, lint, architecture rules, unit, integration, resilience, Pact, Kafka e2e, Newman, Karate). Settings per environment: `config/env/<env>.env` (no secrets). Secrets (Mangopay keys) live in *GitHub > Settings > Environments*.

## Branches

```
feature/PQL-12-retry-after ──PR──▶ develop ──────────────▶ test
                                     │
                                     └─ release/1.1 ──────▶ preprod   (fixes go here, merged back to develop)
                                             │
                                             └─PR─▶ main ─ tag v1.1.0 ─▶ prod (after approval)
hotfix/1.1.1 (from main) ──PR──▶ main + develop ─ tag v1.1.1 ─▶ prod
```

- `main`: what runs in prod; only merged from `release/*` or `hotfix/*`, every merge is tagged.
- `develop`: integration branch, always deployable to test.
- `feature/<ticket>-<slug>`, `fix/<ticket>-<slug>`: short-lived, from develop, merged by PR with green CI.
- `release/x.y`: cut from develop when test is green; only fixes; deployed to preprod.
- `hotfix/x.y.z`: from main for a prod bug; merged into main **and** develop.
- Commits: Conventional Commits (`feat:`, `fix:`, `test:`, `refactor:`, `docs:`, `chore:`).

## Day to day

```bash
# a new feature
git switch develop && git pull
git switch -c feature/PQL-12-retry-after
# ... code + tests ...
git push -u origin feature/PQL-12-retry-after
gh pr create --base develop --fill            # CI runs; merge when green -> deployed to test

# a release candidate
git switch develop && git pull
git switch -c release/1.1 && git push -u origin release/1.1      # -> preprod

# ship it
gh pr create --base main --head release/1.1 --title "Release 1.1" --fill
# after merge:
git switch main && git pull && git tag -a v1.1.0 -m "Release 1.1.0" && git push origin v1.1.0
# -> GitHub asks for approval of the prod deployment (Actions > deploy > Review deployments)
git switch develop && git merge main && git push                  # keep develop in sync
```

## Security of the pipeline

Actions are pinned to a commit (the version is in the comment), and the token only reads unless a job says otherwise: `tests/unit/workflows.spec.ts` checks both.
Dependabot opens the updates on Mondays; CodeQL runs on each pull request. How to report a problem: [SECURITY.md](../SECURITY.md).

## One-time set-up

`bash scripts/setup-github.sh` (GitHub CLI): creates `develop`, the 3 environments (prod with you as required reviewer, preprod limited to `release/*`, prod to `v*.*.*` tags) and protects `main` and `develop` (PR + green `api-contract` check, no force-push).

## The demonstration on AWS

Apart from these three: started by hand (`.github/workflows/aws.yml`), from any branch the environment `aws` allows. [Guide](aws.md), [ADR 0019](adr/0019-aws-demo.md).

## Honest limits of the lab

The "deployment" runs the Docker stack inside the GitHub runner (an ephemeral environment) and tests it there, on a PostgreSQL created for the run (`scripts/deploy-stack.sh`); images are pushed to GHCR (`ghcr.io/<owner>/pql-payments-api:<env|sha|version>`). A real setup would deploy those same images to a cluster. Mangopay's sandbox only accepts allow-listed IPs, which GitHub runners don't have, so preprod/prod fall back to the mock unless run from an allow-listed machine.
