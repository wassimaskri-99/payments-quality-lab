# ReplaysHigh — un client renvoie les mêmes créations

## Ce que voit l'utilisateur

Rien : il reçoit la première réponse.

## Confirmer

```bash
docker compose exec payments-api wget -qO- http://127.0.0.1:9464/metrics | grep -E 'idempotent_replays_total'
docker compose logs --since 1h payments-api | grep -E 'POST.*(users|accounts|payins)'
```

L'étiquette `operation` dit quelle création.

## Réparer

- Nos réponses sont lentes : le client abandonne et recommence. Voir [PaymentLatencyBudgetBurn](PaymentLatencyBudgetBurn.md).
- Nos réponses sont rapides : le client boucle. L'API le limite elle-même, rejeux compris : 30 créations par minute et par personne
  (`RATE_LIMIT_CREATIONS_PER_MINUTE`), puis `429` ([CallersRefused](CallersRefused.md)). Prévenir celui qui l'exploite.

## Vérifier

La part des rejeux repasse sous 10 % des créations.
