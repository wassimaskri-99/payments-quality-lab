# ADR 0006 — Pay-in carte : Card Web, wallet plateforme, statut relu chez Mangopay

Status: accepted (2026-12-17)

**Context.** PQL-07 ajoute un pay-in carte. Aucune donnée de carte ne doit traverser nos services. Un pay-in Mangopay
exige un wallet crédité (`CreditedWalletId`). Un webhook Mangopay ne porte que `EventType`, `RessourceId` et `Date` :
ni statut fiable, ni montant, et n'importe qui peut appeler l'URL.

**Decision.**

- **Card Web PayIn** (`POST /v2.01/{ClientId}/payins/card/web`) : Mangopay renvoie un `RedirectURL` (page sécurisée,
  simulée par le mock) et renvoie le payeur vers `ReturnURL`. Aucun champ carte ni CVV dans le contrat.
- **Wallet plateforme** unique, configuré par `MANGOPAY_PLATFORM_WALLET_ID` (lu en vague 2, quand le pay-in est câblé).
  `POST /users` ne change pas.
- **Statut relu chez Mangopay** : sur `PAYIN_NORMAL_SUCCEEDED|FAILED`, payments-api appelle
  `GET /v2.01/{ClientId}/payins/{PayInId}` et applique la transition du domaine avec le statut lu. Le webhook est un
  déclencheur, jamais une source de vérité. Le montant de l'événement Kafka vient de notre pay-in, pas du webhook.
- **Montants** : centimes entiers, `1 ≤ value ≤ 1 000 000` (10 000,00), devise EUR | USD | GBP.

**Alternatives rejected.** Statut tiré de l'`EventType` : un webhook forgé changerait un statut. Wallet par payeur :
modifie le flux de création existant et ajoute un endpoint, sans besoin métier dans ce lot. Card Direct PayIn : exige
une pré-autorisation de carte côté client (CardRegistration), hors périmètre « aucune donnée carte ».

**Consequences.** Un appel Mangopay de plus par notification (résilience PQL-03 obligatoire). En mode mock, le statut
relu se choisit par stub WireMock (ou `Prefer: example=succeeded|failed` sur Prism). Contrats :
`contracts/payments-api.yaml` (`/payins`), `contracts/mangopay-subset.yaml`, bloc `payin` de l'événement.
