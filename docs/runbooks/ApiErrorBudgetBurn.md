# ApiErrorBudgetBurn — l'API répond trop de 5xx

## Ce que voit l'utilisateur

Une erreur, et l'invitation à réessayer. Un paiement renvoyé avec la même clé n'est jamais fait deux fois.

## Confirmer

```bash
docker compose exec payments-api wget -qO- http://127.0.0.1:9464/metrics | grep -E 'http_request_duration_seconds_count.*5xx'
docker compose exec payments-api wget -qO- http://127.0.0.1:9464/metrics | grep -E 'provider_attempts_total'
curl -s http://127.0.0.1:3000/ready
docker compose logs --since 1h payments-api | grep -E '"statusCode":5'
```

## Réparer

- `502` ou `504`, et `retryable_failure` qui monte : Mangopay est en panne ou lent. Lire [leur page d'état](https://status.mangopay.com). Nos reprises sont déjà faites : attendre.
- `502` avec `final_failure` sur `token` : clé refusée. Corriger `MANGOPAY_API_KEY`.
- `503` et `/ready` en `503` : PostgreSQL. `docker compose ps postgres`, puis ses logs.
- `500` : défaut du code. Revenir à la version précédente, et garder le `X-Request-Id` des logs.

## Vérifier

Le taux sur 5 minutes repasse sous 0,5 %. Smoke : `TARGET_URL=http://127.0.0.1:3000 npx playwright test --project=smoke`.
