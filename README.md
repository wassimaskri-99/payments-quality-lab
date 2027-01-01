# Payments Quality Lab

[![CI](https://github.com/wassimaskri-99/payments-quality-lab/actions/workflows/ci.yml/badge.svg)](https://github.com/wassimaskri-99/payments-quality-lab/actions/workflows/ci.yml)

A card payment system built on the **Mangopay** API, and the tests a fintech expects around it. They check that money is not taken
twice, not given back twice, and reaches the ledger, when Mangopay, Kafka, PostgreSQL or a process fails.

A QA portfolio project. Everything runs on a simulator of Mangopay: no real card, no real money.

<img src="docs/images/dashboard.png" width="720" alt="Admin dashboard: alerts, totals of the period, and a ledger without any gap">

## Architecture

```mermaid
flowchart TB
  payer((Payer)) --> web
  admin((Admin)) --> web
  web["<b>checkout-web</b><br/>Angular"] -->|HTTP| api["<b>payments-api</b><br/>Fastify"]
  api <-->|"payments, refunds,<br/>notifications"| mangopay["<b>Mangopay</b><br/>simulator"]
  api -->|"status and event,<br/>one transaction"| paymentsdb[("PostgreSQL<br/>payments")]
  paymentsdb -->|outbox| kafka{{"Kafka<br/>payments.events"}}
  kafka --> worker["<b>ledger-worker</b>"]
  worker -->|"credit or debit,<br/>once"| ledgerdb[("PostgreSQL<br/>ledger")]
  worker -->|refused| dlq{{"Kafka<br/>rejected messages"}}
```

| If this fails | What happens |
| --- | --- |
| The payer clicks twice, or the answer is lost | same key, one payment |
| Mangopay is slow or down | retries, then a clear error; the same request can be sent again |
| A notification never comes | the API reads the result at Mangopay by itself |
| Kafka is down | the payment is accepted, its event waits in the database |
| The same event arrives twice | the ledger is credited once |
| The API dies in the middle of a refund | asked again with the same key: one refund |

Both services follow Clean Architecture, and tests fail when a layer imports what it should not:
[architecture](docs/architecture.md) · [each flow, its failures and who repairs them](docs/flows.md) · [decisions](docs/adr).

## The application

**A payment**, from the form to its result:

| 1. The amount | 2. The page of Mangopay (simulated) | 3. The confirmed result |
| --- | --- | --- |
| ![Form with an amount of 42.50 euros](docs/images/pay.png) | ![Simulator: pay, refused by the bank, 3-D Secure failed, cancel](docs/images/mangopay.png) | ![Payment succeeded, with its number and its receipt](docs/images/success.png) |

**A refund** by an admin, and the same space on a phone:

| Confirmation: who gets how much | On a phone |
| --- | --- |
| ![Refund of 12.50 euros to confirm](docs/images/refund-confirm.png) | <img src="docs/images/mobile-admin.png" width="260" alt="List of the payments on a phone, dark theme"> |

## What is tested

| Question | How | Where |
| --- | --- | --- |
| Are the rules right? | unit tests, checked by mutation testing (Stryker, 80 % at least) | `tests/unit` |
| Does the API keep its contract? | OpenAPI and JSON Schema on every answer, Pact between client and API | `contracts`, `tests/contract` |
| What if Mangopay fails? | timeouts, 5xx, 429, cut connections, injected with WireMock | `tests/integration/resilience` |
| What if Kafka, PostgreSQL or a process stops? | real outages and killed processes | `tests/persistence`, `tests/e2e*` |
| Can somebody see the data of another? | every route of the contract attacked, for each role | `tests/integration/api/access-*` |
| Does it work for a person? | Playwright on desktop and phone, keyboard only, accessibility (axe) | `tests/front` |
| Can a non-developer read the tests? | Karate (Gherkin), Postman | `tests/karate`, `tests/postman` |
| Do the layers hold? | dependency rules, each proved by a planted violation | `tests/architecture` |

The Karate runs end in one page: which suites pass, and which answers of the contract were really seen.

![Karate dashboard: 248 scenarios passed, 98 of 101 answers of the contract seen](docs/images/karate.png)

## Run it

Needs Node 22.

```bash
npm ci
npm run front          # simulator + API + front-end: http://127.0.0.1:5173, the password of the admin is shown
npm run verify         # types, lint, architecture, contracts, duplication, all the tests that need no Docker
```

With PostgreSQL, Kafka, Karate, Postman, the settings and the environments: [guide](docs/guide.md).
A demonstration on AWS (CloudFront, EC2, RDS) is ready to be created: [pas à pas](docs/aws.md), [decisions and cost](docs/adr/0019-aws-demo.md).

## Repository

```
contracts/              OpenAPI (payments-api, Mangopay subset, ledger-view) + JSON Schema of Kafka events  <- single source of truth
services/
  payments-api/         REST API (Clean Architecture: domain / application / infrastructure / interface / main)
  ledger-worker/        Kafka consumer -> ledger + DLQ (same layers)
  checkout-client/      TypeScript client, Pact consumer
apps/
  checkout-web/         checkout front-end (Angular), uses checkout-client
tests/
  unit/                 domain, use cases with fake ports, mappers, config (no server)
  integration/          api/ · resilience/ (WireMock faults) · events/ (webhook -> bus)
  contract/             Pact consumer + provider verification
  persistence/          real PostgreSQL: constraints, roles, migrations, outages, restart (runs when PERSISTENCE=postgres)
  e2e/                  Kafka end to end (runs when KAFKA_BROKERS is set)
  e2e-persistence/      Kafka + PostgreSQL: processes killed, dependencies cut (runs when both are set)
  front/                the front-end in a real browser, on the real chain (own Playwright configuration)
  smoke/                smoke suite run against every deployed environment (TARGET_URL)
  postman/              Postman collection + environment (Newman in CI)
  karate/               Karate (Gherkin) API tests, Maven project
  support/              shared helpers (contract validation, WireMock admin, event helpers)
infra/postgres/         init script: databases and roles
infra/aws/              demonstration on AWS: CloudFormation, compose, scripts (docs/aws.md)
config/env/             test.env · preprod.env · prod.env (non-secret settings per environment)
scripts/                setup-github.sh (branches, environments, protections) · db/ (migrate, backup, restore, restore drill)
docs/                   guide.md · aws.md · architecture.md · flows.md · git-workflow.md · adr/ · data/ (schema, backup, personal data) · images/ · prompts/
```

## Limits, and what comes next

- Mangopay is simulated. Before any real refund, two of its answers must be checked in its sandbox ([ADR 0015](docs/adr/0015-refunds.md)).
- The pipeline deploys to the GitHub runner, with a PostgreSQL that lives as long as the run: no real data, and no HTTPS.
- The limit of requests is counted by each instance, in memory: a proxy must still stop a flood ([ADR 0016](docs/adr/0016-rate-limits-and-headers.md)).
- Metrics, SLO and alert rules exist ([ADR 0018](docs/adr/0018-metrics-and-slo.md)); no Prometheus server reads them yet.
- Planned: performance (k6, JMeter), Python tests (pytest), banking domain (BIAN), AI-assisted testing.
