# Karate — tests API de payments-api, de A à Z

Suite Karate (Gherkin) qui couvre tout ce que l'API expose aujourd'hui : santé, corrélation, comptes et
sessions, droits d'accès, listes, création et lecture des payeurs, validation, corps illisibles, idempotence, webhook Mangopay, résilience face à Mangopay
(WireMock) et chemin complet jusqu'au ledger (Kafka). Les schémas de réponse ne sont **pas** recopiés : ils sont
lus dans `contracts/*.yaml` (`support/Contract.java`), donc un changement de contrat change le test avec lui.

## Architecture

Trois couches, et chacune ne dépend que de celle du dessous :

| Couche | Où | Contient | Ne contient pas |
|---|---|---|---|
| Spécifications | `payments/`, `resilience/`, `events/`, `outage/` | le **quoi** : requête, statut, `match` sur le contrat | de la logique, des boucles, des valeurs en dur réutilisées |
| Étapes réutilisables | `common/*.feature` | créer un compte et ouvrir sa session, créer un payeur, injecter une panne WireMock, lire le journal WireMock | d'assertion métier (sauf le statut attendu de l'étape) |
| Support | `support/*.java` | le **comment** : données uniques, schémas lus dans le contrat, appels concurrents, masquage des emails, mots de passe et jetons, contrôle de chaque réponse contre le contrat (`ContractConformance`), scénarios qui tournent seuls (`ExclusiveScenarios`) | de connaissance d'un scénario |

Pourquoi du Java et pas du JavaScript : Karate recrée une fonction JS à partir de son texte quand elle passe d'un
feature à l'autre (`callonce`, `call`), et perd les variables qu'elle capturait (`"hex" is not defined`). Un
objet Java garde son état. La couche support a ses propres tests JUnit (`support/*Test.java`), sans API ni réseau.

## Sessions

`common/session.feature` fait comme une personne : `POST /accounts` puis `POST /session`, avec un mot de passe aléatoire. Il rend
`user`, `session` et `cookie`. Un `Background` l'appelle par `callonce`, puis `configure headers = { Cookie: '#(me.cookie)' }` :
l'en-tête est écrit à la main, car le cookie est `Secure` et Karate ne le renverrait pas en HTTP. Karate garde les cookies qu'il
reçoit : `configure cookies = null` après chaque connexion, pour que l'appelant soit toujours celui qui est écrit.
Attention : un feature appelé reprend le client HTTP de l'appelant s'il a déjà fait une requête, avec les cookies reçus, qui passent
avant l'en-tête. Un scénario qui change de personne fait donc ses requêtes par des étapes de `common/`, pas par lui-même.

`common/test-session.feature` (`POST /__test/sessions`) donne une session d'admin, ou celle d'un payeur de `POST /users`, qui n'a pas
de compte. Il lui faut `TEST_HOOKS=1` : ses scénarios portent `@test-hooks` et ne tournent que si `persistence` est donné.

## Lancer

`scripts/karate.sh` démarre ce dont le mode a besoin (Prism, WireMock, ledger-worker, PostgreSQL), lance la suite et
arrête tout, même en cas d'échec. Il refuse de démarrer si un port est déjà pris.

```bash
npm run test:karate:unit        # couche support seule (JUnit, quelques secondes)
npm run test:karate             # défaut : API + mock Prism, tout sauf @resilience et @kafka
npm run test:karate:resilience  # API -> WireMock -> Prism
npm run test:karate:refunds     # API -> mock qui se souvient (mocks/mangopay) : payer, rembourser, tableau de bord
npm run test:karate:kafka       # + ledger-worker sur un vrai broker (KAFKA_BROKERS, défaut localhost:9092)
npm run test:karate:outage      # API et worker sur un vrai PostgreSQL que la suite coupe (Docker et un broker)

PERSISTENCE=postgres npm run test:karate   # même suite sur un vrai PostgreSQL (Docker, Testcontainers)
PQL_PORT_OFFSET=1000 npm run test:karate    # décale tous les ports, comme les lanes Playwright
bash scripts/karate.sh default -Dtags=@smoke   # options Maven en plus

# smoke contre un environnement déployé (rien n'est démarré localement)
mvn -B -f tests/karate/pom.xml test -Dtest=PaymentsApiTest -DbaseUrl=https://test.example -Dtags=@smoke
```

| Propriété | Défaut | Rôle |
|---|---|---|
| `baseUrl` | `http://127.0.0.1:3000` | API testée |
| `wiremockUrl` | vide | nécessaire à `@resilience` : sans elle ces scénarios **échouent** |
| `persistence` | vide | `memory` ou `postgres` : choisit le scénario « Kafka en panne » de ce mode et dit que l'API a `TEST_HOOKS=1` (`@test-hooks`) ; vide = environnement déployé, ces scénarios ne sont pas lancés |
| `mangopayUrl` | vide | le mock qui se souvient, derrière l'API ; vide = les scénarios `@remembering-mangopay` ne sont pas lancés |
| `prismUrl` | `http://127.0.0.1:4010` | route par défaut de WireMock |
| `ledgerUrl` | vide | nécessaire à `@kafka` : sans elle ces scénarios **échouent** |
| `databaseSwitchUrl` | vide | l'interrupteur devant PostgreSQL (`tests/support/database-switch.ts`) ; vide = `@outage` n'est pas lancé |
| `contractsDir` | `../../contracts` | contrats OpenAPI lus pour les schémas |
| `providerMaxAttempts` / `providerTimeoutMs` | `3` / `800` | réglages de l'API en `@resilience` |
| `tags` | `~@resilience;~@kafka;~@outage` | `;` = ET, `,` = OU |
| `threads` | `4` | exécution parallèle ; un scénario `@exclusive` tourne seul |
| `reportDir` | `target/karate-reports` | rapport HTML (`-resilience`, `-kafka`, `-refunds` et `-outage` pour ces modes) |
| `karate.log` | `WARN` | `DEBUG` affiche les requêtes dans la console |

**Tableau de bord** : `reports/karate/index.html`, réécrit après chaque `scripts/karate.sh`, réussi ou non. Il montre les cinq
suites, ce qu'il faut corriger (étape, message, fichier), les réponses du contrat vues ou jamais vues, et les derniers
lancements. Une suite commencée sans résultat est rouge : les chiffres d'avant ne passent pas pour ceux d'aujourd'hui.
Code : `tests/support/karate-dashboard/`.

Rapports : `target/karate-reports/karate-summary.html`, JUnit XML et Cucumber JSON (lisible par Allure).
Les emails, les mots de passe et les jetons de session sont masqués dans les logs et les rapports
(`support/MaskingLogModifier`). Les fichiers `*.karate-json.txt`, que Karate écrit sans ce masquage, sont supprimés à la fin, et le journal WireMock relu par
les tests ne garde que les en-têtes.

## Couverture

| Fichier | Tags | Ce qui est prouvé |
|---|---|---|
| `payments/health.feature` | smoke | `/health` < 500 ms, `/ready`, schémas `Health` / `Ready`, méthodes refusées |
| `payments/headers.feature` | smoke, regression | en-têtes de sécurité sur 200, 400, 401 et 404 |
| `payments/correlation.feature` | smoke, regression | `X-Request-Id` généré, renvoyé tel quel, remplacé s'il est invalide, présent sur 400 / 401 / 404 / 422 |
| `payments/accounts.feature` | smoke, regression | inscription sans mot de passe rendu ni session ouverte, replay, autre mot de passe → 422, e-mail déjà pris → 409, 5 inscriptions simultanées → 1 compte, relecture identique (bornes, accents, 12 / 128 caractères), 5 corps invalides, clé absente |
| `payments/session.feature` | smoke, regression | connexion, lecture, déconnexion, attributs du cookie, deux sessions indépendantes, mauvais mot de passe = e-mail inconnu, 11e essai → 429, 4 corps invalides, page d'un autre site → 403 |
| `payments/access.feature` | smoke, regression, test-hooks | sans session ou jeton inventé → 401 sur chaque route, paiement et profil d'autrui = inconnus, payer pour autrui → 422 même avec sa clé, user sur `/admin` → 403, un admin lit tout et ne paie pas |
| `payments/lists.feature` | smoke, regression, test-hooks | mes paiements page par page, paramètre inconnu → 400, recherche d'un admin par tous les filtres, détail, payeur par id |
| `payments/dashboard.feature` | regression, test-hooks | admin seulement, 24 h par défaut, ledger absent dit clairement, 4 périodes refusées |
| `payments/refunds.feature` | remembering-mangopay | partiel puis le reste, `CREATED` puis fait à la notification, vu par le payeur, une clé = un remboursement même 5 fois à la fois, paiement refusé ou en attente → 409, 9 refus sans rien enregistrer, totaux du tableau de bord |
| `payments/users-create.feature` | smoke, regression | création conforme au schéma `User`, relecture identique (test-hooks), pas de dédup par contenu, bornes 100 / 254 conservées, accents et arabe |
| `payments/users-read.feature` | regression | 404 `NOT_FOUND` pour id inconnu, mal formé, majuscules, trop court, autre ressource ; message sans donnée personnelle |
| `payments/users-validation.feature` | regression | 15 corps invalides, bornes refusées (101, 255) et acceptées (1, 100, 254), NUL, demi-emoji, message sans email |
| `payments/users-unreadable-body.feature` | regression | JSON cassé, vide, virgule finale, form-urlencoded, text/plain → 400 jamais 500 |
| `payments/users-idempotency.feature` | smoke, regression | replay identique, 422 puis replay intact, 5 appels simultanés → 1 payeur, clé absente, clé 15 / 65 / caractères interdits, clé 16 / 64 acceptée |
| `payments/webhook.feature` | smoke, regression | accepté puis `duplicate`, < 2 s, 5 envois simultanés → 1 accepté, ordre inversé accepté, 7 autres types d'événement Mangopay acceptés, autre type / autre date ≠ doublon, bornes acceptées, 11 requêtes invalides, POST refusé |
| `payments/client-journey.feature` | smoke, regression | parcours d'un vrai client : faute de frappe, double clic, connexion, paiement commencé une seule fois, déconnexion, notifications et leur renvoi |
| `payments/payins.feature` | smoke, regression | paiement commencé et relu conforme au schéma `Payin`, replay, 422 autre montant, 5 appels simultanés → 1 paiement, payeur inconnu, 10 corps invalides, 404 |
| `payments/kafka-down.feature` | kafka-down, exclusive | Kafka en panne : 503 puis renvoi publié (memory), 200 puis doublon (postgres), `/ready` dans les deux modes |
| `resilience/provider-faults.feature` | resilience | 503 ×2 puis OK, 503 permanent → 502 + `Provider-Attempts`, 400 sans retry, 401 → un seul nouveau token puis rejeu, 429 retenté après le `Retry-After` demandé, 200 inexploitable → 502 jamais 500, lenteur → 504 borné, coupure réseau, échec non mis en cache |
| `resilience/idempotency-provider.feature` | resilience | côté Mangopay : 1 seul appel pour un replay ou 5 appels simultanés, 0 appel pour 422 / 400, clé acceptée par Mangopay et `X-Request-Id` transmis, payeur créé avant un timeout retrouvé après le 409, double clic pendant un appel lent → 409 + `Retry-After`, autre corps → 422 immédiat |
| `resilience/card-payin.feature` | resilience | résultat relu chez Mangopay : réussi, échoué avec son code, notification forgée refusée puis la vraie acceptée, résultat définitif |
| `resilience/routes-that-create.feature` | resilience | `POST /accounts` et `POST /payins` : 502, 504, double clic (409) ; notification trop lente à confirmer (504), acceptée ensuite |
| `outage/database-down.feature` | outage | PostgreSQL coupé : 503 sur chaque route de l'API et du ledger, rien à moitié fait, la même requête passe après |
| `events/money.feature` | kafka | 25,00 payés puis 10,00 remboursés : un crédit, un débit, `GET /totals` juste au centime, tableau de bord d'accord |
| `events/ledger.feature` | kafka | 1 notification = 1 écriture conforme au schéma `Entry`, retry Mangopay sans écriture en plus, ordre et partition par pay-in, Kafka coupé puis rétabli → 1 écriture, ressource inconnue, 400, schéma `Stats` |

Ce qui reste volontairement à Playwright : corps de plus de 1 MiB (la connexion est coupée pendant l'envoi),
503 `STORAGE_UNAVAILABLE` et redémarrage de l'API (il faut piloter les processus), messages envoyés en DLQ (il faut
écrire dans Kafka). Chaque lancement affiche les réponses du contrat qu'il n'a pas vues (`contract answers`).
