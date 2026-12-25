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

Chaque tentative (payeur, montant, clé, id du paiement) reste dans `sessionStorage` jusqu'à ce que son résultat soit affiché,
sans nom ni e-mail. Une par payeur et par montant, les 10 dernières.

| La personne | Ce qui se passe |
|---|---|
| double-clique, ou réessaie après une réponse perdue, même page rechargée | même clé, un seul paiement |
| revient en arrière depuis Mangopay et valide le même montant | retour au même paiement |
| a payé sans voir le résultat, revient en arrière et valide le même montant, même après en avoir commencé un autre | le paiement déjà fait s'affiche |
| quitte le formulaire avant la réponse | la réponse tardive ne l'emmène nulle part ; le même montant retrouve ce paiement |
| réessaie après une erreur de l'API ou de Mangopay, avant toute page de paiement | nouvelle clé ; aucune page de paiement n'a été donnée, donc rien ne peut être débité (un paiement inutilisé peut rester chez Mangopay) |
| retrouve une tentative dont l'API ne connaît plus le paiement | tentative oubliée, nouveau paiement |
| a vu le résultat, puis revient en arrière jusqu'au formulaire | montant vide : un seul clic ne paie pas une seconde fois |
| a vu le résultat, ou change le montant | nouveau paiement |

La protection vaut pour un onglet. Le retour de Mangopay affiche le paiement dont la page a été ouverte en dernier.

L'adresse de retour (`/paiements/retour?transactionId=…`) n'est jamais crue : n'importe qui peut l'écrire. Le résultat vient
de l'API, qui l'a relu chez Mangopay.

## Ce que la personne tape et voit

- Montant : `25`, `25,5`, `25.50`, `1 000,00 €`. Un espace, même insécable, ne sert qu'à séparer les milliers : `25 50` est
  refusé, il pourrait vouloir dire 25,50. Le formulaire demande des euros ; un paiement créé ailleurs s'affiche dans sa devise.
- Adresse avec un numéro inconnu ou impossible : « Dossier introuvable » ou « Paiement introuvable ».
- Clavier : « Réessayer » garde le focus pendant l'appel et après un nouvel échec ; s'il disparaît, le focus va au message.
  Quand « Réessayer » ou « Vérifier de nouveau » laisse la place à la réponse, le focus va à la page.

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
