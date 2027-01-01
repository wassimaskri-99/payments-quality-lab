# Security

This is a portfolio project. It handles no real card and no real money: card data is typed on the page of Mangopay, never here.

## Report a problem

Use **Security > Report a vulnerability** on GitHub (private). Please do not open a public issue.
Say what you did, what you saw and what you expected. Only the latest `develop` is fixed.

## What protects the project

| Where | What |
|---|---|
| Accounts and sessions | scrypt, opaque session cookie, attempts limited per e-mail: [ADR 0014](docs/adr/0014-accounts-sessions-authorisation.md) |
| Webhook | never believed: the payment is read again at Mangopay before anything is stored: [flows](docs/flows.md) |
| Database | one role per service, no UPDATE or DELETE on the ledger: [ADR 0010](docs/adr/0010-postgresql-access.md) |
| Personal data | [what is kept, where, how long](docs/data/personal-data.md) |
| Code | CodeQL on each pull request and every week |
| Dependencies | Dependabot every week, versions locked by `package-lock.json` |
| CI | actions pinned to a commit, read-only token except where a job needs more (`tests/unit/workflows.spec.ts`) |
