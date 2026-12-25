# ADR 0006 — Pay-in carte : Card Web, wallet plateforme, statut relu chez Mangopay

Status: accepted (2026-12-17)

**Context.** PQL-07 ajoute un pay-in carte. Aucune donnée de carte ne doit traverser nos services. Un pay-in Mangopay
exige un wallet crédité (`CreditedWalletId`). Un webhook Mangopay ne porte que `EventType`, `RessourceId` et `Date` :
ni statut fiable, ni montant, et n'importe qui peut appeler l'URL.

**Decision.**

- **Card Web PayIn** (`POST /v2.01/{ClientId}/payins/card/web`) : Mangopay renvoie un `RedirectURL` (page sécurisée,
  simulée par le mock) et renvoie le payeur vers `ReturnURL`. Aucun champ carte ni CVV dans le contrat.
- **Wallet plateforme** unique, configuré par `MANGOPAY_PLATFORM_WALLET_ID`.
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

## Mise en œuvre (PQL-07)

- La relecture se fait **avant** la transaction : aucune connexion à la base n'est tenue pendant un appel HTTP.
- Mangopay ne confirme pas (encore `CREATED`, autre statut, autre montant) ou ne répond pas : `502` / `504`, rien n'est
  enregistré, et Mangopay renvoie la notification. Une notification forgée ne change donc rien.
- Pay-in inconnu de notre base : l'événement part sans bloc `payin`, comme avant ; aucun appel à Mangopay.
- Résultat lu comme déjà enregistré, puis annulé par l'échec d'une notification simultanée (`PERSISTENCE=memory`) : `502`
  aussi, sans accusé de réception. Un résultat ne part jamais vers Kafka avec un pay-in encore `CREATED`.
- Un résultat est final. Une seconde notification de résultat garde le premier statut enregistré.
- `returnUrl` : `http(s)`, 220 caractères au plus (limite de Mangopay).
- `RETURN_URL_ORIGINS` (PQL-10, facultative) limite `returnUrl` à une liste d'origines, contre la redirection ouverte :
  `400 VALIDATION_ERROR` avant tout appel à Mangopay, clé d'idempotence non consommée. L'origine entière (schéma, hôte,
  port) est comparée, jamais un préfixe ; un sous-domaine ou un point final est une autre origine. Règle dans le domaine
  (`ReturnUrl`), liste lue par `main`. Avec la liste, `\` et les blancs sont refusés : tous les lecteurs d'URL n'y voient
  pas le même hôte.

**Limites connues.**

- Si toutes les notifications d'un pay-in se perdent, ou si son résultat est notifié avant son écriture, l'API relit le
  résultat chez Mangopay ([ADR 0013](0013-payin-reconciliation.md)), sauf après 7 jours. Si l'API perd ses
  lignes (redémarrage en `PERSISTENCE=memory`, sauvegarde ancienne restaurée), la notification arrive comme celle d'un
  pay-in inconnu : un succès laisse alors un avertissement dans les logs, sans crédit. Un arrêt entre la réponse de Mangopay et l'écriture ne perd pas de crédit : personne n'a encore reçu la
  page de paiement.
- Une relecture lente peut dépasser les 2 s de Mangopay : la notification est renvoyée et traitée comme un doublon. La
  relecture d'une notification garde les mêmes délais et nouveaux essais que les autres appels : jusqu'à 2 s d'attente après
  chaque `429` (`PROVIDER_RETRY_AFTER_MAX_MS`).
- Sans `RETURN_URL_ORIGINS`, `returnUrl` accepte toute origine `http(s)` : à définir avant d'ouvrir l'API à d'autres que notre front.
- `GET /payins/{id}` et `GET /users/{id}` demandent une session depuis l'[ADR 0014](0014-accounts-sessions-authorisation.md).
- `deploy.yml` ne transmet pas `MANGOPAY_PLATFORM_WALLET_ID` : en sandbox, `POST /payins` répond `502`.
