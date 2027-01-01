# DeadLetters — le ledger a refusé un message

## Ce que voit l'utilisateur

Rien. Mais si le message portait de l'argent, le ledger est faux jusqu'au rejeu.

## Confirmer

```bash
KAFKA_BROKERS=localhost:9092 npm run dlq:replay
docker compose logs --since 1h ledger-worker | grep -E 'dead letter'
```

La première commande ne fait que lister : position, raison, jamais le contenu.

## Réparer

Réparer la cause, puis renvoyer :

- `storage_refused` avec `chk_ledger_entries_balanced` : un worker plus vieux que le schéma. Le mettre à jour ([ADR 0017](../adr/0017-double-entry-ledger.md)).
- `schema_violation` juste après un déploiement : l'API est plus récente que le worker. Mettre le worker à jour.
- `invalid_json`, `key_mismatch` : pas un message de notre API. Ne pas le renvoyer, chercher qui écrit sur le topic.

```bash
KAFKA_BROKERS=localhost:9092 npm run dlq:replay -- --send --all
```

## Vérifier

La liste ne montre plus que des messages déjà renvoyés, et `reconciliation_gap` est à 0.
