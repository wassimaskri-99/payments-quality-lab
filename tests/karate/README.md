# Karate — tests API de payments-api, de A à Z

Suite Karate (Gherkin) qui couvre tout ce que l'API expose aujourd'hui : santé, corrélation, création et
lecture des payeurs, validation, corps illisibles, idempotence, webhook Mangopay, résilience face à Mangopay
(WireMock) et chemin complet jusqu'au ledger (Kafka). Les schémas de réponse ne sont **pas** recopiés : ils sont
lus dans `contracts/*.yaml` (`common/contract.js`), donc un changement de contrat change le test avec lui.

## Architecture

Trois couches, et chacune ne dépend que de celle du dessous :

| Couche | Où | Contient | Ne contient pas |
|---|---|---|---|
| Spécifications | `payments/`, `resilience/`, `events/` | le **quoi** : requête, statut, `match` sur le contrat | de la logique, des boucles, des valeurs en dur réutilisées |
| Étapes réutilisables | `common/*.feature` | créer un payeur, injecter une panne WireMock, lire le journal WireMock | d'assertion métier (sauf le statut attendu de l'étape) |
| Support | `support/*.java` | le **comment** : données uniques, schémas lus dans le contrat, appels concurrents, masquage des emails | de connaissance d'un scénario |

Pourquoi du Java et pas du JavaScript : Karate recrée une fonction JS à partir de son texte quand elle passe d'un
feature à l'autre (`callonce`, `call`), et perd les variables qu'elle capturait (`"hex" is not defined`). Un
objet Java garde son état. La couche support a ses propres tests JUnit (`support/*Test.java`), sans API ni réseau.

## Lancer

`scripts/karate.sh` démarre ce dont le mode a besoin (Prism, WireMock, ledger-worker, PostgreSQL), lance la suite et
arrête tout, même en cas d'échec. Il refuse de démarrer si un port est déjà pris.

```bash
npm run test:karate:unit        # couche support seule (JUnit, quelques secondes)
npm run test:karate             # défaut : API + mock Prism, tout sauf @resilience et @kafka
npm run test:karate:resilience  # API -> WireMock -> Prism, sur 1 thread (WireMock est partagé)
npm run test:karate:kafka       # + ledger-worker sur un vrai broker (KAFKA_BROKERS, défaut localhost:9092)

PERSISTENCE=postgres npm run test:karate   # même suite sur un vrai PostgreSQL (Docker, Testcontainers)
PQL_PORT_OFFSET=100 npm run test:karate    # décale tous les ports, comme les lanes Playwright
bash scripts/karate.sh default -Dtags=@smoke   # options Maven en plus

# smoke contre un environnement déployé (rien n'est démarré localement)
mvn -B -f tests/karate/pom.xml test -Dtest=PaymentsApiTest -DbaseUrl=https://test.example -Dtags=@smoke
```

| Propriété | Défaut | Rôle |
|---|---|---|
| `baseUrl` | `http://127.0.0.1:3000` | API testée |
| `wiremockUrl` | vide | active `@resilience` (sinon ces scénarios s'arrêtent) |
| `prismUrl` | `http://127.0.0.1:4010` | route par défaut de WireMock |
| `ledgerUrl` | vide | active `@kafka` |
| `contractsDir` | `../../contracts` | contrats OpenAPI lus pour les schémas |
| `providerMaxAttempts` / `providerTimeoutMs` | `3` / `800` | réglages de l'API en `@resilience` |
| `tags` | `~@resilience;~@kafka` | `;` = ET, `,` = OU |
| `threads` | `4` | exécution parallèle ; `@parallel=false` reste séquentiel, `@resilience` force 1 thread |

Rapports : `target/karate-reports/karate-summary.html`, JUnit XML et Cucumber JSON (lisible par Allure).
Les emails sont masqués dans les logs et les rapports (`support/MaskingLogModifier`), et le journal WireMock relu par
les tests ne garde que les en-têtes.

## Couverture

| Fichier | Tags | Ce qui est prouvé |
|---|---|---|
| `payments/health.feature` | smoke | `/health` < 500 ms, `/ready`, schémas `Health` / `Ready`, méthodes refusées |
| `payments/correlation.feature` | smoke, regression | `X-Request-Id` généré, renvoyé tel quel, remplacé s'il est invalide, présent sur 400 / 404 / 422 |
| `payments/users-create.feature` | smoke, regression | création conforme au schéma `User`, relecture identique, pas de dédup par contenu, bornes 100 / 254 conservées, accents et arabe |
| `payments/users-read.feature` | regression | 404 `NOT_FOUND` pour id inconnu, mal formé, majuscules, trop court, autre ressource ; message sans donnée personnelle |
| `payments/users-validation.feature` | regression | 14 corps invalides, bornes refusées (101, 255) et acceptées (1, 100, 254), NUL, demi-emoji, message sans email |
| `payments/users-unreadable-body.feature` | regression | JSON cassé, vide, virgule finale, form-urlencoded, text/plain → 400 jamais 500 |
| `payments/users-idempotency.feature` | smoke, regression | replay identique, 422 puis replay intact, 5 appels simultanés → 1 payeur, clé absente, clé 15 / 65 / caractères interdits, clé 16 / 64 acceptée |
| `payments/webhook.feature` | smoke, regression | accepté puis `duplicate`, < 2 s, autre type / autre date ≠ doublon, bornes acceptées, 10 requêtes invalides, POST refusé |
| `resilience/provider-faults.feature` | resilience | 503 ×2 puis OK, 503 permanent → 502 + `Provider-Attempts`, 400 sans retry, 429 retenté, lenteur → 504 borné, coupure réseau, échec non mis en cache |
| `resilience/idempotency-provider.feature` | resilience | côté Mangopay : 1 seul appel pour un replay ou 5 appels simultanés, 0 appel pour 422 / 400, clé et `X-Request-Id` transmis |
| `events/ledger.feature` | kafka | 1 notification = 1 écriture conforme au schéma `Entry`, retry Mangopay sans écriture en plus, ordre et partition par pay-in, schéma `Stats` |

Ce qui reste volontairement à Playwright : corps de plus de 1 MiB (la connexion est coupée pendant l'envoi),
pannes de PostgreSQL et redémarrage de l'API, panne de Kafka pendant le webhook (il faut piloter les processus).
