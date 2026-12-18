# Karate — tests API de payments-api, de A à Z

Suite Karate (Gherkin) qui couvre tout ce que l'API expose aujourd'hui : santé, corrélation, création et
lecture des payeurs, validation, corps illisibles, idempotence, webhook Mangopay, résilience face à Mangopay
(WireMock) et chemin complet jusqu'au ledger (Kafka). Les schémas de réponse ne sont **pas** recopiés : ils sont
lus dans `contracts/*.yaml` (`common/contract.js`), donc un changement de contrat change le test avec lui.

## Lancer

```bash
# défaut : tout ce qui n'a besoin ni de WireMock ni de Kafka (API seule + mock Prism)
npm run mock          # Prism sur 4010
MANGOPAY_BASE_URL=http://127.0.0.1:4010 npm run api
mvn -B -f tests/karate/pom.xml test

# smoke contre un environnement déployé
mvn -B -f tests/karate/pom.xml test -DbaseUrl=https://test.example -Dtags=@smoke

# résilience : l'API doit appeler Mangopay À TRAVERS WireMock
#   MANGOPAY_BASE_URL=http://127.0.0.1:4020 PROVIDER_MAX_ATTEMPTS=3 PROVIDER_TIMEOUT_MS=800 npm run api
mvn -B -f tests/karate/pom.xml test -Dtags=@resilience -DwiremockUrl=http://127.0.0.1:4020

# événements : API + ledger-worker sur un vrai broker (KAFKA_BROKERS)
mvn -B -f tests/karate/pom.xml test -Dtags=@kafka -DledgerUrl=http://127.0.0.1:3100

# tout, d'un coup (WireMock + Kafka disponibles)
mvn -B -f tests/karate/pom.xml test -Dtags=~@ignore -DwiremockUrl=... -DledgerUrl=...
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
| `threads` | `4` | exécution parallèle (`@parallel=false` reste séquentiel) |

Rapports : `target/karate-reports/karate-summary.html`, JUnit XML et Cucumber JSON (lisible par Allure).
Les emails sont masqués dans les logs et les rapports (`MaskingLogModifier`).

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
