# LedgerDelayBudgetBurn — les résultats arrivent trop tard dans le ledger

## Ce que voit l'utilisateur

Rien. L'admin peut voir `LEDGER_GAP` si le retard dépasse 5 minutes.

## Confirmer

```bash
docker compose exec ledger-worker wget -qO- http://127.0.0.1:9464/metrics | grep -E 'ledger_delay_seconds'
docker compose exec payments-api wget -qO- http://127.0.0.1:9464/metrics | grep -E 'outbox_(pending|oldest)'
docker compose exec redpanda rpk group describe ledger-worker
```

La colonne `LAG` dit combien de messages attendent le worker.

## Réparer

- L'outbox attend : [OutboxStuck](OutboxStuck.md).
- `LAG` élevé : le worker est lent ou redémarre. `docker compose logs --since 1h ledger-worker`, puis sa base.
- Juste après `npm run dlq:replay` : normal, un message rejoué compte son vrai retard. Rien à faire.

## Vérifier

`LAG` revient à 0, et les nouvelles écritures tombent dans le seau `le="5"`.
