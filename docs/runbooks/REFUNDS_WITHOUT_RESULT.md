# REFUNDS_WITHOUT_RESULT — des remboursements restent « en cours »

## Ce que voit l'utilisateur

L'admin voit « en cours ». Le payeur n'a peut-être pas encore son argent. **Ne pas refaire le remboursement** : il partirait peut-être deux fois.

## Confirmer

```bash
docker compose exec postgres psql -U postgres -d payments -c "SELECT id, payin_id, amount_cents, currency, provider_refund_id, created_at FROM app.refunds WHERE status = 'CREATED' ORDER BY created_at LIMIT 20"
docker compose logs --since 1h payments-api | grep -E 'refund not reconciled|refunds without a result|refund without a result|refund ended at Mangopay'
```

## Réparer

- Moins de 23 h : attendre. L'API redemande avec la même clé, sans risque de doublon.
- Plus de 23 h et `provider_refund_id` vide : chercher `payments-quality-lab ref_…` (champ `Tag`) dans le tableau de bord de Mangopay. Trouvé : leur demander de renvoyer la notification. Absent : rien ne peut le fermer aujourd'hui, le montant reste réservé ([ADR 0015](../adr/0015-refunds.md)).
- `REFUNDS_ENABLED=0` ferme les nouveaux remboursements le temps de comprendre.

## Vérifier

Le remboursement est `SUCCEEDED` ou `FAILED` dans `/admin`, et l'alerte disparaît.
