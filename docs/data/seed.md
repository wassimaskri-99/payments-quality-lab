# Données de démonstration (`npm run db:seed`)

`scripts/db/seed.sh` remplit les deux bases avec des paiements comme ceux de vrais clients : 8 payeurs, 12 pay-ins,
leurs notifications, et les écritures du ledger. À lancer après les migrations, en local ou en test seulement (refusé si
`ENV_NAME` vaut `preprod` ou `prod`, ou si la base n'est pas sur cette machine). Relancer ne change rien : ids et dates
sont fixes. Les noms sont inventés et les adresses sont en `example.com`.

La table `payins` n'est pas encore servie par l'API (PQL-07) : ces lignes montrent le modèle, et servent aux requêtes SQL.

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
| 12 | est encore sur la page de paiement ; son événement attend dans l'outbox | CREATED | — |

Vérifié par `tests/persistence/seed.spec.ts` : les crédits du ledger sont égaux aux pay-ins réussis, devise par devise ;
les valeurs respectent le domaine et le schéma des événements ; les `eventId` sont ceux que l'API calculerait.

Le bloc `payin` des événements est celui du contrat ; l'API ne l'écrit pas encore (PQL-07).

## Sources (documentation officielle, lue le 2026-12-24)

- Notifications, délai de 2 s, renvois : <https://docs.mangopay.com/webhooks> · types : <https://docs.mangopay.com/webhooks/event-types>
- Codes de résultat : <https://docs.mangopay.com/guide/payins-transactions>
- Page de paiement, session de 15 minutes, `101109` : <https://docs.mangopay.com/api-reference/web-card-payins/create-web-card-payin>
- Format des ids et champs d'un payeur : <https://docs.mangopay.com/api-reference/users/create-natural-user>

## Écart connu entre le contrat et Mangopay

`ReturnURL` a 220 caractères au plus chez Mangopay
([source](https://docs.mangopay.com/api-reference/web-card-payins/create-web-card-payin)), et `returnUrl` 2048 dans notre
contrat : à décider dans PQL-07. L'idempotence et la création des payeurs suivent la documentation depuis
[l'ADR 0012](../adr/0012-mangopay-idempotency.md).
