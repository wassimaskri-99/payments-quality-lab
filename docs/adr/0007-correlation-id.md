# ADR 0007 — Un identifiant de corrélation, passé explicitement de bout en bout

Status: accepted (2026-12-17)

**Context.** Un flux relié (front → API → Mangopay → webhook → Kafka → worker) doit se suivre avec un seul
identifiant : réponse HTTP, chaque ligne de log, appel Mangopay, en-tête Kafka, log du worker.

**Decision.**

- `X-Request-Id` : repris du client s'il vaut exactement un UUID, sinon un nouvel UUID (`interface/http/correlation.ts`).
  Jamais de valeur brute : l'id est écrit dans les logs (injection de lignes impossible).
- Renvoyé sur **toutes** les réponses (erreurs et routes inconnues comprises) ; étiquette `requestId` dans chaque
  ligne de log JSON (pino) ; emails masqués (`w***@example.com`), corps de requête jamais loggés.
- Passé **explicitement** : `execute(command, ctx: RequestContext)` puis aux ports qui sortent du process
  (`PaymentProvider`, `PaymentEventPublisher`). Envoyé à Mangopay (`X-Request-Id`) et en en-tête Kafka `x-request-id`.
- **Corrélation d'une ressource** : à partir de PQL-07, l'id de la requête qui crée un pay-in est enregistré avec lui ;
  les événements de ce pay-in (déclenchés plus tard par un webhook, qui a son propre `X-Request-Id`) portent cet id-là.
  Pour une ressource inconnue de l'API, l'événement porte l'id de l'appel webhook.

**Alternatives rejected.** `AsyncLocalStorage` (contexte implicite) : dépendance cachée, contraire à la charte (§4) et
plus difficile à tester. Reprendre n'importe quelle valeur du client : injection dans les logs, cardinalité infinie.
Id comme label de métrique : cardinalité infinie (voir `docs/quality/kpi-catalogue.md`).

**Consequences.** Chaque nouveau port qui sort du process prend un `RequestContext`. Tests :
`tests/integration/api/correlation.spec.ts`, `resilience/provider-correlation.spec.ts`, `events/webhook.spec.ts`,
`e2e/kafka.e2e.spec.ts`, `unit/payments-api/correlation.spec.ts`. Le worker lit l'en-tête et l'écrit
sur chaque ligne d'un événement à regarder (`main/worker.ts`), jamais pour un événement enregistré normalement.
