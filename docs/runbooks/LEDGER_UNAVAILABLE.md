# LEDGER_UNAVAILABLE — le ledger ne répond pas à l'API

## Ce que voit l'utilisateur

Le payeur ne voit rien. L'admin n'a plus la comparaison, et un écart serait invisible.

## Confirmer

```bash
curl -s http://127.0.0.1:3100/health
curl -s http://127.0.0.1:3100/totals
docker compose logs --since 1h payments-api | grep -E 'ledger not read'
```

## Réparer

- `/health` ne répond pas : [TargetDown](TargetDown.md).
- `/totals` répond `503` : la base `ledger` est arrêtée ou trop lente. `docker compose ps postgres`.
- Les deux répondent : `LEDGER_URL` est vide ou faux dans l'environnement de l'API (`http://ledger-worker:3100` dans docker compose).

## Vérifier

La comparaison est de retour dans `/admin`. Regarder ensuite si [LEDGER_GAP](LEDGER_GAP.md) apparaît.
