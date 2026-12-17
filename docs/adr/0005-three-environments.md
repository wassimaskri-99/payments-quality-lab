# ADR 0005 — Three environments driven by Git refs

Status: accepted (2026-12-17)

**Context.** Banking and fintech teams expect test → preprod → prod promotion with gates, and QA owns what runs at each level.

**Decision.** `develop` deploys to test, `release/*` to preprod, `vX.Y.Z` tags on `main` to prod with a required reviewer (GitHub Environments). Same images and same pipeline for all three; only `config/env/<env>.env` and secrets differ. Test levels grow with risk going down: full regression in test, acceptance (Postman + Karate) in preprod, smoke only in prod (no test hooks there).

**Consequences.** Every prod version is a tag that went through test and preprod. Deployments are ephemeral (runner) in the lab; the images in GHCR are the artifact a real cluster would run.
