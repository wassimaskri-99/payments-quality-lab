# Espaces admin et user : tickets

Références : [ADR 0014](../adr/0014-accounts-sessions-authorisation.md), [ADR 0015](../adr/0015-refunds.md),
`contracts/payments-api.yaml` 0.6.0. **Le contrat est figé** : une question ou un manque se dit à l'architecte, personne ne le
modifie seul, sauf Dev 1 pour retirer `x-planned-in` d'une opération qu'il vient de servir.

## Qui touche quoi

| Rôle | Fichiers |
|---|---|
| Dev 1 | `services/payments-api`, `services/ledger-worker`, `mocks/mangopay`, `scripts/` (sauf `front.sh`), `docker-compose.yml`, `config/env`, `package.json`, `playwright.config.ts`, `README.md`, `docs/data`, `tests/unit`, `tests/persistence`, `tests/integration`, `tests/e2e*`, `tests/support`, `tests/contract/provider` |
| Dev 2 | `apps/checkout-web`, `services/checkout-client`, `scripts/front.sh`, `tests/front`, `tests/contract/consumer` |
| Testeur | `tests/karate`, `tests/postman`, `tests/smoke`, et des fichiers **nouveaux** `tests/integration/api/access-*.spec.ts`, `tests/front/spaces-*.spec.ts` |
| Architecte | `docs/adr`, `docs/architecture.md`, `docs/quality/kpi-catalogue.md`, ce fichier |

## Ordre des fusions

1. PQL-21, 22 (rien ne casse : les routes sont nouvelles) → PQL-31, 32 (le front se connecte, l'API n'exige encore rien).
2. **Ensemble** : PQL-23 + T1. C'est le changement cassant : l'API exige une session, toutes les suites savent en ouvrir une.
3. PQL-24 → 25 → 27 → 26 → 28 → 29. **PQL-27 (worker) avant 26** : un ancien worker met le bloc `refund` en DLQ.
4. PQL-33 à 37 quand la route est servie. En attendant, Dev 2 travaille avec ses fakes et
   `npx prism mock contracts/payments-api.yaml` (il répond aussi aux opérations `x-planned-in`).

## Comment chaque suite obtient une session

| Suite | Moyen |
|---|---|
| Unitaires | use cases avec un acteur donné en paramètre ; aucun cookie |
| Playwright `api`, `resilience`, `events`, `e2e`, `persistence` | `tests/support/sessions.ts` (PQL-22) : `asNewUser(request)`, `asAdmin(request)` → `{ headers: { Cookie }, payerId }`. Les tests de comptes et de connexion passent par `POST /accounts` + `POST /session` ; les autres par `POST /__test/sessions` (scrypt coûte 164 ms). `newPayer`, `newPayin`, `pay` de `tests/support/payins.ts` rendent aussi les en-têtes |
| Pact, consommateur | n'écrit **pas** le cookie (un navigateur ne peut pas le poser). États : `usr_0123456789ab is signed in`, `an admin is signed in`, `nobody is signed in`, `an account ada@example.com exists` (mot de passe d'exemple du contrat) |
| Pact, fournisseur | un gestionnaire par état ouvre la session, `requestFilter` ajoute l'en-tête `Cookie`. Dev 1 écrit les quatre états dans PQL-22 |
| Karate | `common/session.feature` appelé par `callonce`, puis `configure headers` avec `Cookie` |
| Postman | un dossier « Session » en tête : compte unique à chaque passage, `POST /session`, valeur de `Set-Cookie` dans une variable, en-tête `Cookie` au niveau de la collection |
| Smoke, environnement déployé | crée son compte `smoke+<uuid>@example.com`, se connecte, lit son profil ; jamais d'admin. Mot de passe aléatoire à chaque passage |
| `tests/front` | par l'écran. Admin : `ADMIN_ACCOUNTS` calculé au lancement depuis un mot de passe aléatoire |

L'en-tête `Cookie` est écrit **à la main** partout, sauf dans un navigateur : le cookie est `Secure`, aucun client ne le renverrait
en HTTP. `scripts/front.sh`, `tests/front` : `SESSION_COOKIE_SECURE=0`. `/health`, `/ready`, `/hooks/mangopay` restent
ouverts et leurs tests ne changent pas. `/__test/*` : seulement avec `TEST_HOOKS=1`, comme aujourd'hui.

## Dev 1

**PQL-21 Comptes.** Table `accounts`, port `AccountRepository` (mémoire, PostgreSQL), port `PasswordHasher` + adaptateur scrypt (file de 2,
20 en attente), `POST /accounts`, purge et droits, `npm run password:hash`.
*Acceptation* : compte et payeur écrits ensemble ou pas du tout ; même e-mail en autre casse → 409 sans appel à Mangopay ; deux
inscriptions simultanées → un compte ; même clé, autre mot de passe → 422 ; 11/12/128/129 caractères ; ni le mot de passe ni son
empreinte simple dans la base, les logs, les erreurs ; 23 demandes simultanées sur la file → la dernière 429.

**PQL-22 Sessions.** Tables `sessions`, `login_attempts` ; `POST/GET/DELETE /session` ; hook d'accès et `access` obligatoire par route
(les trois routes existantes sont encore `public`) ; contrôle `Sec-Fetch-Site` ; `Cache-Control: no-store` ; admins de `ADMIN_ACCOUNTS` ;
`accountId` dans la ligne de log ; `POST /__test/sessions` ; `tests/support/sessions.ts` ; états Pact.
*Acceptation* : e-mail inconnu, mot de passe faux, admin désactivé → même corps et un scrypt à chaque fois (compté avec un fake, pas
chronométré) ; 10 essais puis 429, même avec le bon mot de passe, aussi sur 20 appels simultanés et deux instances ; session expirée,
fermée, inventée → 401 ; le jeton n'est pas dans la base ; admin retiré ou empreinte changée → ses sessions sont mortes ; `cross-site` et
`same-site` → 403, en-tête absent → accepté ; une route sans `access` empêche le démarrage.

**PQL-23 Propriété (cassant).** `GET /users/{id}`, `POST /payins`, `GET /payins/{id}` en `session` ; l'acteur entre dans les use cases ;
migration des suites Playwright.
*Acceptation* : tableau route × (personne, propriétaire, autre user, admin) ; réponse pour autrui identique octet par octet à celle d'un id
inconnu ; la clé d'idempotence d'un autre avec son corps → 422 `PAYER_NOT_FOUND`, jamais son paiement ; admin → `POST /payins` 422.

**PQL-24 Listes.** `GET /payins`, `/admin/payins`, `/admin/payins/{id}` (`refunds: []` pour l'instant), `/admin/payers` ; curseur ; index
`(payer_id, created_at, id)`, `(created_at, id)` sur `payins`, `(created_at, id)` sur `payers`. `querySchema` refuse un paramètre inconnu
pour ces listes seulement (le webhook doit les tolérer). Les filtres arrivent en texte : convertis dans la route, jamais par ajv.
*Acceptation* : suite commune mémoire / PostgreSQL ; 25 pay-ins de la même milliseconde en pages de 10 : aucun perdu ni répété, même si
un pay-in est créé entre deux pages ; chaque filtre seul et combiné, bornes ; curseur abîmé → 400 ; user → 403.

**PQL-25 Créer un remboursement.** Domaine `refund/`, table `refunds`, port `RefundProvider`, `POST /admin/payins/{id}/refunds`,
`refundedAmount`, `refunds` dans le détail, `refundStatus` dans le filtre.
*Acceptation* : 20 remboursements simultanés → somme ≤ pay-in ; centime restant, +1 ; même clé → un seul appel ; timeout → 201 `CREATED`,
montant réservé ; refus → `FAILED`, montant libéré ; API tuée après l'étape 1 → une ligne, clé Mangopay identique au nouvel essai.

**PQL-27 Worker** (avant 26). Migration `refund_id`, débit unique, `direction` dans `/entries`, `GET /totals`.
*Acceptation* : débit avant crédit ; trois événements → un débit ; bloc `refund` sans `payin` → DLQ ; totaux par devise.

**PQL-26 Résultat d'un remboursement.** Webhook `PAYIN_REFUND_*`, réconciliation, bloc `refund` de l'événement, `mocks/mangopay` (se
souvient des remboursements, `GET /refunds/{id}`, notification, plafond).
*Acceptation* : notification forgée → 502, rien ne change ; relu à 5 min, jamais redemandé après 23 h (horloge) ; notification et passage en même
temps → un événement ; Kafka coupé → rien de perdu.

**PQL-28 Tableau de bord.** `GET /admin/dashboard`, port `LedgerReader` (HTTP, `LEDGER_URL`), règles d'alerte dans le domaine.
*Acceptation* : chaque alerte à sa borne ; ledger arrêté, lent ou réponse illisible → 200 + `LEDGER_UNAVAILABLE` en 2 s ; totaux égaux au seed.

**PQL-29 Démo.** `db:seed` : comptes des 8 payeurs si `DEMO_PASSWORD` est donné, sinon payeurs seuls et un message ; un remboursement
dans les scénarios ; README, `personal-data.md` (comptes, sessions, essais), `schema.md`.

## Dev 2

Une application, `loadChildren` pour `/espace` (user) et `/admin`. Le garde lit `GET /session` une fois, puis l'état en mémoire. Il protège
l'écran, pas les données : l'API décide.

**PQL-31 Connexion.** `checkout-client` : `createAccount`, `signIn`, `signOut`, `readSession`. Pages inscription (l'actuelle + mot de passe) et
connexion ; déconnexion ; Pact. *Acceptation* : e-mail pris → lien vers la connexion ; 401 sans dire lequel est faux ; 429 avec l'attente ;
gestionnaire de mots de passe (`autocomplete`), collage permis ; le mot de passe n'est ni gardé, ni dans l'adresse.
**PQL-32 Deux espaces.** Gardes, menu, 401 au milieu d'une action → connexion puis retour à la page (chemin interne seulement), parcours de
paiement déplacé dans `/espace`. *Acceptation* : user sur `/admin` → page d'accueil user ; retour de Mangopay sur un autre site avec la
session gardée (`localhost` contre `127.0.0.1`) ; déconnexion → tentatives de paiement effacées, « retour » ne montre plus rien (page rendue par le cache du navigateur comprise).
**PQL-33 Historique et profil.** Pages suivantes, états vide / chargement / erreur, montant remboursé visible.
**PQL-34 Reçu.** `/espace/paiements/:id/recu`, `SUCCEEDED` seulement : numéro, date `updatedAt`, payeur, montant, remboursé. CSS d'impression, pas de PDF.
**PQL-35 Admin, paiements et payeurs.** Filtres dans l'adresse (sauf rien de personnel : il n'y en a pas), pagination, détail, historique d'un payeur.
**PQL-36 Admin, tableau de bord.** Chiffres et alertes en phrases, lien de chaque alerte vers la liste filtrée ; ledger absent dit clairement.
**PQL-37 Remboursement.** Montant proposé = ce qui reste, confirmation qui répète montant et payeur, une clé par intention gardée jusqu'à la
réponse ; `CREATED` dit « en cours », jamais « fait ». *Acceptation* : double clic, réponse perdue puis nouvel essai → un seul remboursement.
Chaque page : axe sans violation, clavier seul, mobile et bureau.

## Testeur

**T1** (fusionné avec PQL-23) Karate, Postman, smoke avec session ; aucun scénario supprimé sans le dire.
**T2** `access-*.spec.ts` : attaquer PQL-22 et 23 : deviner, rejouer, fixer une session, énumérer, `Sec-Fetch-Site`, id d'autrui sur chaque route, données
personnelles et jetons dans les logs, déni de service par scrypt pendant que `/health` répond.
**T3** Remboursements : courses, coupures entre les trois étapes, 24 h, somme pay-ins − remboursements = ledger sur 200 opérations.
**T4** Front : `spaces-*.spec.ts`, deux comptes dans deux navigateurs, partage d'ordinateur, impression du reçu.

## Exigé à chaque ticket

Charte §4 à §6, `verify` vert deux fois, mutation sur `domain/` et `application/` touchés, aucune dépendance ajoutée.
