# WebhookDuplicatesHigh — Mangopay renvoie ce que nous avons accepté

## Ce que voit l'utilisateur

Rien : un doublon ne change rien.

## Confirmer

```bash
docker compose exec payments-api wget -qO- http://127.0.0.1:9464/metrics | grep -E 'webhooks_deduplicated_total'
docker compose exec payments-api wget -qO- http://127.0.0.1:9464/metrics | grep -E 'http_request_duration_seconds_bucket.*route="/hooks/mangopay"'
```

## Réparer

Mangopay ne reçoit pas nos `200`, ou trop tard (2 s). Comparer les seaux `le="2"` et `le="+Inf"` :

- lents : voir [WebhookFailing](WebhookFailing.md) ;
- rapides : la réponse se perd entre l'API et Mangopay. Regarder le proxy et son délai.

## Vérifier

`webhooks_deduplicated_total` ne monte plus.
