# OutboxStuck — des événements attendent dans l'outbox

## Ce que voit l'utilisateur

Rien. Le ledger prend du retard, sans rien perdre : les événements sont dans PostgreSQL.

## Confirmer

```bash
docker compose exec payments-api wget -qO- http://127.0.0.1:9464/metrics | grep -E 'outbox_'
docker compose logs --since 1h payments-api | grep -E 'outbox not published'
docker compose exec postgres psql -U postgres -d payments -c "SELECT id, event_type, attempts, created_at FROM app.outbox WHERE published_at IS NULL ORDER BY attempts DESC LIMIT 20"
```

## Réparer

- Tous les événements attendent : Kafka. `docker compose --profile kafka up -d redpanda`, puis `docker compose exec redpanda rpk cluster health`.
- Un seul, avec beaucoup d'`attempts` : Kafka le refuse pour lui-même. Suivre [flows.md](../flows.md#an-event-that-kafka-always-refuses).
- Aucune ligne de log : `KAFKA_BROKERS` est vide, le relais ne tourne pas. Un avertissement le dit au démarrage. Le renseigner
  (`API_KAFKA_BROKERS` dans docker compose) et redémarrer l'API : rien n'est perdu.

## Vérifier

`outbox_pending` revient à 0, puis `reconciliation_gap` aussi.
