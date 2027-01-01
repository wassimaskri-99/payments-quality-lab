# Données de démonstration (`npm run db:seed`)

`scripts/db/seed.sh` remplit les deux bases avec des paiements comme ceux de vrais clients : 8 payeurs, 12 pay-ins,
un remboursement, leurs notifications, et les écritures du ledger. À lancer après les migrations, en local ou en test seulement (refusé si
`ENV_NAME` vaut `preprod` ou `prod`, ou si la base n'est pas sur cette machine). Relancer ne change rien : ids et dates
sont fixes. Les noms sont inventés et les adresses sont en `example.com`.

**Se connecter.** Avec `DEMO_PASSWORD` (12 caractères au moins), chaque payeur a un compte : son e-mail et ce mot de passe. Sans
elle, les payeurs restent sans compte et le script le dit. Le mot de passe n'est écrit nulle part, il n'y en a pas par défaut.
Relancer avec un autre mot de passe ne change pas un compte déjà créé. Les admins viennent toujours de `ADMIN_ACCOUNTS` :
`demo.admin@example.com` signe seulement le remboursement, il est désactivé.

```bash
read -rs DEMO_PASSWORD && export DEMO_PASSWORD && npm run db:seed; unset DEMO_PASSWORD
```

`GET /payins/{id}` les lit. Mangopay ne les connaît pas : une notification sur le pay-in 12 est refusée (`502`),
et la réconciliation ([ADR 0013](../adr/0013-payin-reconciliation.md)) écrit un avertissement à son sujet.

| Pay-in | Ce que fait le client | Résultat | `ResultCode` |
|---|---|---|---|
| 1 | paie sans friction 3DS | SUCCEEDED | — |
| 2 | valide le challenge 3DS | SUCCEEDED | — |
| 3 puis 4 | carte refusée par la banque, puis réussit avec une autre | FAILED puis SUCCEEDED | `101101` |
| 5 | annule sur la page de paiement | FAILED | `101002` |
| 6 | laisse la page ouverte : session finie après 15 minutes | FAILED | `101109` |
| 7 | échoue au 3DS | FAILED | `101301` |
| 8, 9 | montants limites : 0,01 et 10 000,00 | SUCCEEDED | — |
| 10 | paie pendant que notre API est arrêtée : accepté au premier renvoi, 10 minutes après | SUCCEEDED | — |
| 11 | deux événements de succès différents : enregistrés tous les deux, un seul crédit | SUCCEEDED | — |
| 2, trois jours après | un admin lui rend 19,90 sur 49,90 : `ref_seed00000001`, un débit dans le ledger | SUCCEEDED | — |
| 12 | est encore sur la page de paiement ; son événement attend dans l'outbox | CREATED | — |

Vérifié par `tests/persistence/seed.spec.ts` : les crédits du ledger sont égaux aux pay-ins réussis, devise par devise, et son débit au remboursement ; chaque transaction a ses deux écritures ;
les valeurs respectent le domaine et le schéma des événements ; les `eventId` sont ceux que l'API calculerait.

Le bloc `payin` des événements est celui du contrat, comme l'API l'écrit.

## Sources (documentation officielle, lue le 2026-12-24)

- Notifications, délai de 2 s, renvois : <https://docs.mangopay.com/webhooks> · types : <https://docs.mangopay.com/webhooks/event-types>
- Codes de résultat : <https://docs.mangopay.com/guide/payins-transactions>
- Page de paiement, session de 15 minutes, `101109` : <https://docs.mangopay.com/api-reference/web-card-payins/create-web-card-payin>
- Format des ids et champs d'un payeur : <https://docs.mangopay.com/api-reference/users/create-natural-user>
