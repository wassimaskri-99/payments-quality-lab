# FAILURE_RATE_HIGH — plus de 10 % des paiements échouent

## Ce que voit l'utilisateur

Sa carte est refusée, ou la page de paiement expire. Il peut réessayer.

## Confirmer

```bash
docker compose exec postgres psql -U postgres -d payments -c "SELECT failure_code, count(*) FROM app.payins WHERE status = 'FAILED' AND updated_at > now() - interval '1 day' GROUP BY 1 ORDER BY 2 DESC"
```

Un seul code qui domine = une cause commune ([codes de Mangopay](https://docs.mangopay.com/guide/payins-transactions)). Des codes variés = des refus de banque.

## Réparer

- Codes de carte ou de banque, variés : rien à réparer ici.
- `101109` (session expirée) en masse : les payeurs ne finissent pas. Regarder l'adresse de retour et la page de paiement.
- Un code technique de Mangopay : lire [leur page d'état](https://status.mangopay.com), puis leur écrire avec le code et les dates.

## Vérifier

L'alerte s'éteint quand le taux des dernières 24 h repasse sous 10 % : compter quelques heures. Plus tôt : les paiements récents réussissent dans `/admin`.
