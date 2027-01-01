# TargetDown — un service ne répond plus à Prometheus

## Ce que voit l'utilisateur

- `payments-api` : il ne peut plus payer.
- `ledger-worker` : rien. Les événements attendent dans Kafka.

## Confirmer

```bash
docker compose ps payments-api ledger-worker
curl -s http://127.0.0.1:3000/health
curl -s http://127.0.0.1:3100/health
docker compose logs --tail 50 payments-api ledger-worker
```

Le service répond et l'alerte reste : c'est `METRICS_PORT` qui manque, ou le réseau interne.

## Réparer

- Arrêté avec un message sur une variable : la configuration est refusée au démarrage. La corriger.
- `its consumer cannot go on` (worker) : droit retiré sur le topic, ou défaut. Il s'arrête exprès ([flows.md](../flows.md#4-outbox-kafka-ledger)).
- Sinon : `docker compose up -d payments-api` ou `docker compose --profile kafka up -d ledger-worker`.

## Vérifier

`/health` répond, et `up` vaut 1. Après un arrêt du worker, `LEDGER_GAP` doit s'éteindre seul.
