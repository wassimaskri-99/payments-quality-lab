# Fiches d'alerte

Une fiche par alerte, avec le nom de l'alerte. Quatre parties : ce que voit l'utilisateur, confirmer, réparer, vérifier.

Les commandes supposent docker compose, à la racine du dépôt, avec `METRICS_PORT=9464`, et `--profile kafka --profile db` pour le
worker et PostgreSQL. Les requêtes SQL ne font que lire. Les dates des logs et des bases sont en UTC.

| Alerte | Gravité |
|---|---|
| [ApiErrorBudgetBurn](ApiErrorBudgetBurn.md) | page ou ticket |
| [PaymentLatencyBudgetBurn](PaymentLatencyBudgetBurn.md) | page ou ticket |
| [LedgerDelayBudgetBurn](LedgerDelayBudgetBurn.md) | page ou ticket |
| [LEDGER_GAP](LEDGER_GAP.md) | page |
| [LedgerGapLasting](LedgerGapLasting.md) | page |
| [TargetDown](TargetDown.md) | page |
| [WebhookFailing](WebhookFailing.md) | page |
| [NOTIFICATIONS_MISSING](NOTIFICATIONS_MISSING.md) | ticket |
| [PAYINS_WITHOUT_RESULT](PAYINS_WITHOUT_RESULT.md) | ticket |
| [REFUNDS_WITHOUT_RESULT](REFUNDS_WITHOUT_RESULT.md) | ticket |
| [FAILURE_RATE_HIGH](FAILURE_RATE_HIGH.md) | ticket |
| [LEDGER_UNAVAILABLE](LEDGER_UNAVAILABLE.md) | ticket |
| [DashboardNotRead](DashboardNotRead.md) | ticket |
| [OutboxStuck](OutboxStuck.md) | ticket |
| [DeadLetters](DeadLetters.md) | ticket |
| [CallersRefused](CallersRefused.md) | ticket |
| [WebhookDuplicatesHigh](WebhookDuplicatesHigh.md) | ticket |
| [ReplaysHigh](ReplaysHigh.md) | ticket |

Les noms en majuscules sont aussi les alertes du tableau de bord admin. Prometheus les envoie sous le nom `DashboardAlert`, avec
l'étiquette `alert`. *Page* = quelqu'un agit maintenant. *Ticket* = dans la journée.

`tests/architecture/monitoring.spec.ts` échoue si une alerte n'a pas de fiche, ou si une fiche cite une métrique, une commande npm ou un
lien qui n'existe pas. `tests/persistence/runbooks.spec.ts` exécute leurs requêtes SQL.
