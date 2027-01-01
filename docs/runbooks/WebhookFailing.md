# WebhookFailing — nous refusons les notifications de Mangopay

## Ce que voit l'utilisateur

Son paiement reste « en cours » plus longtemps. Après 100 échecs d'affilée, Mangopay coupe le hook, et chaque résultat prend 20 à 25 minutes.

## Confirmer

```bash
docker compose exec payments-api wget -qO- http://127.0.0.1:9464/metrics | grep -E 'route="/hooks/mangopay"'
docker compose exec payments-api wget -qO- http://127.0.0.1:9464/metrics | grep -E 'provider_attempts_total.*(get_payin|get_refund)'
docker compose logs --since 1h payments-api | grep -E 'hooks/mangopay'
```

Mangopay compte comme échec tout ce qui n'est pas un `200` en 2 s.

## Réparer

- `503` : PostgreSQL, ou Kafka en mode `memory`. `curl -s http://127.0.0.1:3000/ready` dit lequel.
- `502` ou `504` : nous relisons chaque résultat chez Mangopay, et il ne répond pas ou ne confirme pas. En masse avec des identifiants inconnus : des notifications forgées. Filtrer les adresses IP au proxy.
- `aborted`, ou `200` mais lent : la relecture chez Mangopay prend plus de 2 s. Attendre : il renvoie pendant 3 jours, et un doublon est sans effet.

## Vérifier

Les nouvelles notifications sont en `2xx`. Puis vérifier que le hook n'a pas été coupé : [NOTIFICATIONS_MISSING](NOTIFICATIONS_MISSING.md), étape 2.
