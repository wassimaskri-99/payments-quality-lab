# PaymentLatencyBudgetBurn — les paiements démarrent trop lentement

## Ce que voit l'utilisateur

Il clique sur « payer » et attend plus de 2,5 s la page de Mangopay. Un double clic ne crée pas deux paiements.

## Confirmer

```bash
docker compose exec payments-api wget -qO- http://127.0.0.1:9464/metrics | grep -E 'http_request_duration_seconds_bucket.*POST.*/payins"'
docker compose exec payments-api wget -qO- http://127.0.0.1:9464/metrics | grep -E 'provider_attempts_total.*create_payin'
docker compose logs --since 1h payments-api | grep -E 'POST.*payins'
```

## Réparer

- `retryable_failure` monte : Mangopay répond mal, et chaque reprise ajoute de l'attente. Attendre ; baisser `PROVIDER_TIMEOUT_MS` ne répare rien si Mangopay est lent pour tous.
- Aucune reprise : la base. Chercher une requête longue :

```bash
docker compose exec postgres psql -U postgres -d payments -c "SELECT pid, now() - query_start AS since, left(query, 80) AS query FROM pg_stat_activity WHERE state = 'active' ORDER BY 2 DESC LIMIT 5"
```

## Vérifier

La part des réponses dans le seau `le="2.5"` repasse au-dessus de 95 %.
