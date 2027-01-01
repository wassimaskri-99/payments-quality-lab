# Catalogue KPI

Les seules métriques que le code a le droit d'émettre. Le port `Metrics` (`services/payments-api/src/application/ports/metrics.ts`
et `services/ledger-worker/src/application/ports/metrics.ts`) n'accepte que ces noms, ces labels et ces valeurs : un test unitaire
(`tests/unit/kpi-catalogue.spec.ts`) échoue si ce tableau et le code divergent. Exposition : `GET /metrics` sur `METRICS_PORT`
([ADR 0018](../adr/0018-metrics-and-slo.md)). Objectifs du service : [slo.md](slo.md). Alertes : `infra/monitoring/alerts.yml`, une fiche
par alerte dans [docs/runbooks/](../runbooks/README.md).

## Règles

- Noms Prometheus en `snake_case`, unité en suffixe (`_seconds`, `_total`), une seule unité par métrique.
- **Aucun label à forte cardinalité** : chaque label prend ses valeurs dans une liste fermée, écrite ci-dessous et typée
  dans le port. Interdits comme label : identifiants (payer, pay-in, ressource, événement, `X-Request-Id`), email, URL
  brute, message d'erreur, montant. L'identifiant de corrélation va dans les **logs**, jamais dans une métrique.
- Durées en secondes, montants en centimes entiers.

## Métriques

| Métrique | Type | Labels autorisés | Unité | Objectif | Service |
|---|---|---|---|---|---|
| `payins_total` | counter | `status` ∈ CREATED, SUCCEEDED, FAILED | pay-ins | Taux de succès SUCCEEDED / (SUCCEEDED + FAILED) ≥ 95 % sur 1 h ; alerte en dessous de 90 % sur 24 h (`FAILURE_RATE_HIGH`) | payments-api |
| `payins_reconciled_total` | counter | aucun | pay-ins | 0 en régime normal : résultat lu par la réconciliation, sans notification. Tous = le hook de Mangopay est mort (`NOTIFICATIONS_MISSING`) | payments-api |
| `payin_settlement_seconds` | histogram | `status` ∈ SUCCEEDED, FAILED | secondes (création → statut final) | p95 < 5 s en mode mock ; en sandbox, suivi sans objectif (dépend du payeur) | payments-api |
| `refunds_total` | counter | `status` ∈ CREATED, SUCCEEDED, FAILED | remboursements | Suivi. CREATED sans fin : `REFUNDS_WITHOUT_RESULT` | payments-api |
| `http_request_duration_seconds` | histogram | `method` ∈ GET, POST, PUT, DELETE, OTHER ; `route` ∈ les chemins du contrat, unmatched ; `status_class` ∈ 2xx, 4xx, 5xx, aborted | secondes | p95 < 300 ms et 5xx < 0,5 % (seuils de PQL-06, mode mock) ; SLO 1 et 2. `aborted` = l'appelant est parti avant la réponse complète | payments-api |
| `provider_attempts_total` | counter | `operation` ∈ token, create_payer, create_payin, get_payin, create_refund, get_refund ; `outcome` ∈ success, retryable_failure, final_failure | appels Mangopay | retryable_failure (pas de réponse utilisable : délai, 429, 5xx) < 5 % des appels ; final_failure (refusé, 4xx) < 0,5 % | payments-api |
| `idempotent_replays_total` | counter | `operation` ∈ create_payer, create_account, create_payin, create_refund | requêtes rejouées | Suivi ; alerte si > 10 % des créations sur 15 min (client qui rejoue en boucle) | payments-api |
| `rate_limited_total` | counter | `limit` ∈ creations, passwords, webhook | requêtes refusées (`429`) | ≈ 0 ; alerte à 20 en 15 min. Seulement les limites par appelant de l'[ADR 0016](../adr/0016-rate-limits-and-headers.md), pas celle des essais par e-mail | payments-api |
| `webhooks_deduplicated_total` | counter | `event_type` ∈ PAYIN_NORMAL_CREATED, PAYIN_NORMAL_SUCCEEDED, PAYIN_NORMAL_FAILED, PAYIN_REFUND_SUCCEEDED, PAYIN_REFUND_FAILED, OTHER | notifications reçues deux fois | Suivi ; alerte si > 50 % des notifications sur 15 min (Mangopay ne reçoit plus nos 200) | payments-api |
| `ledger_entries_total` | counter | `outcome` ∈ recorded, no_entry, already_credited, already_debited, duplicate | événements | `already_credited` : suivi, sans alerte (second événement pour un pay-in déjà crédité ; normal quand une notification arrive après la relecture de l'[ADR 0013](../adr/0013-payin-reconciliation.md), jamais un second crédit ; un crédit manquant ou en trop se voit dans `reconciliation_gap`) ; `already_debited` : le même suivi pour un remboursement déjà débité ([ADR 0015](../adr/0015-refunds.md)) ; `no_entry` = événement sans mouvement d'argent ; `recorded` (une écriture créée, crédit ou débit) sur 1 h = `payins_total{status="SUCCEEDED"}` + remboursements réussis sur 1 h (voir `reconciliation_gap`) | ledger-worker |
| `dlq_messages_total` | counter | `reason` ∈ invalid_json, schema_violation, key_mismatch, storage_refused | messages | 0 en régime normal ; alerte dès 1 | ledger-worker |
| `ledger_delay_seconds` | histogram | aucun | secondes (résultat connu de l'API → écriture enregistrée) | 99 % sous 60 s (SLO 3). Un message rejoué depuis la DLQ compte son vrai retard | ledger-worker |
| `outbox_pending` | gauge | aucun | événements en attente | ≈ 0 (mode `postgres` seulement) ; alerte si > 100 pendant plus de 5 min (Kafka indisponible ou relais arrêté) | payments-api |
| `outbox_oldest_age_seconds` | gauge | aucun | secondes | < 5 s (mode `postgres` seulement) ; alerte au-delà de 60 s | payments-api |
| `outbox_published_total` | counter | aucun | événements publiés | Suivi ; alerte si 0 sur 5 min alors que `outbox_pending` > 0. Compte aussi les rares doubles envois après un crash | payments-api |
| `reconciliation_gap` | gauge | `currency` ∈ EUR, USD, GBP | centimes | = 0 (pay-ins SUCCEEDED − remboursements SUCCEEDED côté API − solde du ledger), lu chaque minute ; un événement en route le rend ≠ 0 un instant : les alertes sont `LEDGER_GAP`, qui en tient compte, et `LedgerGapLasting` s'il ne revient jamais à 0 (SLO 4) | payments-api |
| `dashboard_alerts` | gauge | `alert` ∈ FAILURE_RATE_HIGH, PAYINS_WITHOUT_RESULT, REFUNDS_WITHOUT_RESULT, NOTIFICATIONS_MISSING, LEDGER_GAP, LEDGER_UNAVAILABLE | 1 = levée, 0 = non | 0. Les alertes du tableau de bord admin sur 24 h, sans attendre qu'un admin l'ouvre | payments-api |
| `dashboard_read_timestamp_seconds` | gauge | aucun | date Unix de la dernière lecture | Moins de 5 min, pour chaque instance : sinon les deux métriques précédentes sont périmées | payments-api |

## Ajouts de PQL-55, et pourquoi

- `rate_limited_total` : un `429` est un `4xx` comme un autre. Sans elle, un proxy oublié refuse tout le monde en silence.
- `refunds_total`, les routes et les opérations des comptes, de l'admin et des remboursements : ajoutés au produit après ce catalogue.
- `payins_reconciled_total` : sans elle, un hook mort ne se voit pas, puisque la réconciliation répare tout avec 20 minutes de retard.
- `ledger_delay_seconds` : le seul SLO qui traverse les deux services. Le retard du groupe Kafka n'est pas mesuré : il demanderait un
  appel d'administration par lecture, et un worker arrêté se voit par `LEDGER_GAP`.
- `dashboard_alerts`, `dashboard_read_timestamp_seconds` : mêmes règles pour l'admin et pour l'astreinte, écrites une fois.
