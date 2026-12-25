# checkout-web

Front-end d'inscription d'un payeur (Angular 22), au-dessus de `payments-api`. Lancer et tester : [README](../../README.md#checkout-front-end).

## Quand il appelle l'API

Seulement quand il y a quelque chose à demander : rien à l'ouverture, rien pour un formulaire incomplet, aucune
interrogation en boucle.

| Moment | Appel |
|---|---|
| Formulaire valide envoyé, ou « Réessayer » | `POST /users` avec une `Idempotency-Key` |
| Ouverture ou rechargement de `/payeurs/:id` | `GET /users/{id}` |

Mêmes coordonnées = même clé : un double clic, une réponse perdue ou une panne ne créent jamais un second payeur.
Coordonnées corrigées = nouvelle clé. La clé vit en mémoire : recharger la page du formulaire en repart avec une autre.

## Couches (vérifiées par `npm run lint:arch`)

| Dossier de `src/app` | Contient | Dépend de |
|---|---|---|
| `domain/` | règles du formulaire (celles du contrat) | rien |
| `application/` | `RegisterPayer`, `FindPayer`, port `PaymentsGateway` | `domain` |
| `infrastructure/` | `HttpPaymentsGateway` : `checkout-client` → port, codes d'erreur → ce que la personne peut faire | `application` |
| `ui/` | pages et textes, sans appel HTTP ni règle métier | `application`, `domain` |
| `app.config.ts` | câblage | tout |

Le navigateur ne connaît que `/api`, sur sa propre origine : `payments-api` n'a pas besoin de CORS. En développement
c'est `proxy.conf.mjs` qui transmet ; un déploiement demandera la même règle à son serveur web.

## Pas encore là

- Le paiement par carte : `POST /payins` est dans le contrat mais pas servi (PQL-07).
- Une image Docker et le déploiement.
