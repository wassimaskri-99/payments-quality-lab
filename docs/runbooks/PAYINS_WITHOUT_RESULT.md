# PAYINS_WITHOUT_RESULT — des paiements restent « en cours » plus de 20 minutes

## Ce que voit l'utilisateur

Il a peut-être payé, et son paiement est toujours « en cours ». Son argent n'est pas perdu.

## Confirmer

```bash
docker compose exec postgres psql -U postgres -d payments -c "SELECT id, provider_payin_id, created_at FROM app.payins WHERE status = 'CREATED' AND created_at < now() - interval '20 minutes' ORDER BY created_at LIMIT 20"
docker compose logs --since 1h payments-api | grep -E 'pay-in not reconciled|reconciliation of pay-ins failed|pay-ins without a result'
```

Le champ `reason` dit pourquoi Mangopay n'a pas été lu.

## Réparer

- Mangopay en panne : attendre. La réconciliation relit toutes les 5 minutes, pendant 7 jours.
- `401` ou `403` : clé d'API retirée ou droits manquants. Corriger `MANGOPAY_API_KEY`, redémarrer l'API.
- `404` : Mangopay ne connaît pas ce paiement. Le chercher dans leur tableau de bord.
- Plus de 7 jours : lire le résultat chez Mangopay et leur demander de renvoyer la notification. Ne jamais changer le statut à la main : aucun événement ne partirait vers le ledger.

## Vérifier

La première commande ne rend plus de ligne, et l'alerte disparaît de `/admin` en une minute.
