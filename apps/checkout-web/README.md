# checkout-web

Front-end de paiement (Angular 22) : inscription d'un payeur, paiement par carte sur la page de Mangopay, résultat. Au-dessus de `payments-api`. Lancer et tester : [README](../../README.md#checkout-front-end).

## Quand il appelle l'API

Seulement quand il y a quelque chose à demander : rien à l'ouverture, rien pour un formulaire incomplet ou un
montant refusé. Une seule attente interroge l'API plusieurs fois, et elle s'arrête d'elle-même.

| Moment | Appel |
|---|---|
| Formulaire valide envoyé, ou « Réessayer » | `POST /users` avec une `Idempotency-Key` |
| Ouverture ou rechargement de `/payeurs/:id` | `GET /users/{id}` |
| Montant valide envoyé | `POST /payins` avec une `Idempotency-Key`, puis départ vers `redirectUrl` |
| Retour de Mangopay, `/paiements/:id` | `GET /payins/{id}` toutes les 2 s jusqu'au résultat, 10 fois au plus ; ensuite un bouton |

Mêmes coordonnées = même clé : un double clic, une réponse perdue ou une panne ne créent jamais un second payeur.
Coordonnées corrigées = nouvelle clé. La clé vit en mémoire : recharger la page du formulaire en repart avec une autre.

## Ne jamais faire payer deux fois

La tentative (payeur, montant, clé, id du paiement) reste dans `sessionStorage` jusqu'au résultat, sans nom ni e-mail.

| La personne | Ce qui se passe |
|---|---|
| double-clique, ou réessaie après une réponse perdue, même page rechargée | même clé, un seul paiement |
| revient en arrière depuis Mangopay et valide le même montant | retour au même paiement |
| a payé sans voir le résultat, revient en arrière et valide le même montant | le paiement déjà fait s'affiche |
| réessaie après une erreur de l'API ou de Mangopay, avant toute page de paiement | nouvelle clé, aucun paiement n'a commencé |
| a vu le résultat, ou change le montant | nouveau paiement |

La protection vaut pour un onglet.

L'adresse de retour (`/paiements/retour?transactionId=…`) n'est jamais crue : n'importe qui peut l'écrire. Le résultat vient
de l'API, qui l'a relu chez Mangopay.

## Couches (vérifiées par `npm run lint:arch`)

| Dossier de `src/app` | Contient | Dépend de |
|---|---|---|
| `domain/` | règles des formulaires (celles du contrat) | rien |
| `application/` | `RegisterPayer`, `FindPayer`, `StartPayment`, `FollowPayment`, ports `PaymentsGateway` et `PaymentAttempts` | `domain` |
| `infrastructure/` | `HttpPaymentsGateway` : `checkout-client` → port, codes d'erreur → ce que la personne peut faire ; `SessionPaymentAttempts` | `application` |
| `ui/` | pages et textes, sans appel HTTP ni règle métier | `application`, `domain` |
| `app.config.ts` | câblage | tout |

Le navigateur ne connaît que `/api`, sur sa propre origine : `payments-api` n'a pas besoin de CORS. En développement
c'est `proxy.conf.mjs` qui transmet ; un déploiement demandera la même règle à son serveur web.

## Pas encore là

- Une authentification : qui connaît l'adresse d'un dossier ou d'un paiement peut le lire.
- Une image Docker et le déploiement.
