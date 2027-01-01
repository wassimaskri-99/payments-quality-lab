# checkout-web

Front-end de paiement (Angular 22) : compte, paiement par carte sur la page de Mangopay, historique et reçu pour un user ; paiements, payeurs, tableau de bord et remboursements pour un admin. Au-dessus de `payments-api`. Lancer et tester : [guide](../../docs/guide.md#checkout-front-end).

## Les pages

| Adresse | Pour qui | Contenu |
|---|---|---|
| `/connexion`, `/inscription` | personne n'est connecté | session, compte |
| `/espace` | user | historique (`?statut=`) ; `/payer`, `/profil` (changer son mot de passe), `/paiements/:id`, `/paiements/:id/recu` (à imprimer), `/paiements/retour` |
| `/admin` | admin | tableau de bord ; `/paiements` (filtres dans l'adresse, export CSV), `/paiements/:id` (remboursement), `/payeurs`, `/payeurs/:id` |

Chaque espace est chargé à son ouverture : un user ne reçoit jamais le code de l'admin. Les gardes protègent l'écran, pas les
données : l'API décide ([ADR 0014](../../docs/adr/0014-accounts-sessions-authorisation.md)).

## Session

- Un cookie qu'aucun script ne lit. Le front garde en mémoire qui est connecté, lu une fois par `GET /session`.
- `401` au milieu d'une action : connexion, puis retour à la même page (`retour=`, un chemin de `/espace` ou `/admin` seulement).
- Déconnexion : la page est rechargée et rien ne reste dans l'onglet ; les autres onglets reviennent à la connexion. Une page
  rendue par « retour » est cachée jusqu'à ce que l'API ait dit qui est là.
- Une autre personne se connecte : ce que l'onglet retenait de la première est effacé.
- Changer son mot de passe demande l'actuel, ferme les sessions des autres appareils et garde celle-ci. Réponse perdue : la page dit
  que le nouveau est peut-être déjà en place. Celui d'un admin vient de l'environnement.
- Le mot de passe n'est ni gardé après l'envoi, ni dans l'adresse, ni dans le stockage. `sessionStorage` ne contient que nos numéros,
  des montants et des clés.

## Quand il appelle l'API

Seulement quand il y a quelque chose à demander : rien pour un formulaire incomplet ou un montant refusé. Une seule attente
interroge l'API plusieurs fois, et elle s'arrête d'elle-même.

| Moment | Appel |
|---|---|
| Première page | `GET /session` |
| Inscription, ou « Réessayer » | `POST /accounts` avec une `Idempotency-Key`, puis `POST /session` |
| Montant valide envoyé | `POST /payins` avec une `Idempotency-Key`, puis départ vers `redirectUrl` |
| Retour de Mangopay, `/espace/paiements/:id` | `GET /payins/{id}` toutes les 2 s jusqu'au résultat, 10 fois au plus ; ensuite un bouton |
| Listes | une page de 20, la suivante avec « Afficher la suite » |
| Export CSV | les pages de 100 de la recherche, l'une après l'autre, 5 000 paiements au plus ; une page illisible = pas de fichier |
| Mot de passe changé | `PUT /account/password` |
| Remboursement confirmé | `POST /admin/payins/{id}/refunds` avec une `Idempotency-Key`, puis relecture du paiement |

Mêmes coordonnées = même clé : un double clic, une réponse perdue ou une panne ne créent jamais un second compte.
Coordonnées corrigées = nouvelle clé. La clé vit en mémoire : recharger la page du formulaire en repart avec une autre.

## Sécurité de la page

Une `Content-Security-Policy` dans `index.html` n'accepte que nos fichiers et notre origine : ni script ni style écrits dans la page.
Le serveur de production devra aussi envoyer `frame-ancestors`, `X-Content-Type-Options` et `Strict-Transport-Security`, qu'une
balise `<meta>` ne peut pas dire ([ADR 0016](../../docs/adr/0016-rate-limits-and-headers.md)).

## Ne jamais faire payer deux fois

Chaque tentative (payeur, montant, clé, id du paiement) reste dans `sessionStorage` jusqu'à ce que son résultat soit affiché,
sans nom ni e-mail. Une par payeur et par montant, les 10 dernières.

| La personne | Ce qui se passe |
|---|---|
| double-clique, ou réessaie après une réponse perdue ou un `429`, même page rechargée | même clé, un seul paiement |
| revient en arrière depuis Mangopay et valide le même montant | retour au même paiement |
| a payé sans voir le résultat, revient en arrière et valide le même montant, même après en avoir commencé un autre | le paiement déjà fait s'affiche |
| quitte le formulaire avant la réponse | la réponse tardive ne l'emmène nulle part ; le même montant retrouve ce paiement |
| réessaie après une erreur de l'API ou de Mangopay, avant toute page de paiement | nouvelle clé ; aucune page de paiement n'a été donnée, donc rien ne peut être débité (un paiement inutilisé peut rester chez Mangopay) |
| retrouve une tentative dont l'API ne connaît plus le paiement | tentative oubliée, nouveau paiement |
| a vu le résultat, puis revient en arrière jusqu'au formulaire | montant vide : un seul clic ne paie pas une seconde fois |
| a vu le résultat, ou change le montant | nouveau paiement |

La protection vaut pour un onglet. Le retour de Mangopay affiche le paiement dont la page a été ouverte en dernier.

L'adresse de retour (`/espace/paiements/retour?transactionId=…`) n'est jamais crue : n'importe qui peut l'écrire. Le résultat vient
de l'API, qui l'a relu chez Mangopay.

## Ne jamais rembourser deux fois

L'argent part dès que l'API est appelée. Une intention (ce paiement, ce montant) garde donc **une clé**, dans `sessionStorage`,
de la confirmation jusqu'à une réponse : double clic, réponse perdue, session terminée, page rechargée. Seul un refus certain
(montant trop élevé, paiement non remboursable…) libère la clé. Sans réponse, la question reste à l'écran et ne peut être renvoyée que
telle quelle ; « Annuler » relit la liste. `CREATED` est dit « en cours », jamais « effectué », et son montant n'est plus proposé.
La protection vaut pour un onglet ; entre deux admins, c'est l'API qui refuse de dépasser le paiement.

## Ce que la personne tape et voit

- Montant : `25`, `25,5`, `25.50`, `1 000,00 €`. Un espace, même insécable, ne sert qu'à séparer les milliers : `25 50` est
  refusé, il pourrait vouloir dire 25,50. Le formulaire demande des euros ; un paiement créé ailleurs s'affiche dans sa devise.
- Adresse avec un numéro inconnu ou impossible : « Payeur introuvable » ou « Paiement introuvable ».
- Clavier : « Réessayer » garde le focus pendant l'appel et après un nouvel échec ; s'il disparaît, le focus va au message.
  Quand « Réessayer » ou « Vérifier de nouveau » laisse la place à la réponse, le focus va à la page.

## Couches (vérifiées par `npm run lint:arch`)

| Dossier de `src/app` | Contient | Dépend de |
|---|---|---|
| `domain/` | règles des formulaires (celles du contrat) | rien |
| `application/` | un use case par intention (`SignUp`, `StartPayment`, `RefundPayment`…), ports `PaymentsGateway`, `AccountsGateway`, `AdminGateway` et ce que l'onglet retient | `domain` |
| `infrastructure/` | `Http…Gateway` : `checkout-client` → port, codes d'erreur → ce que la personne peut faire ; `tab-storage`, `broadcast-other-tabs` | `application` |
| `ui/` | pages et textes, sans appel HTTP ni règle métier | `application`, `domain` |
| `app.config.ts` | câblage | tout |

Le navigateur ne connaît que `/api`, sur sa propre origine : `payments-api` n'a pas besoin de CORS. En développement
c'est `proxy.conf.mjs` qui transmet ; un déploiement demandera la même règle à son serveur web.

## Pas encore là

- Changer ou retrouver un mot de passe, vérifier une adresse e-mail.
- Une image Docker et le déploiement.

## Lancer

`npm run front` démarre l'API en mémoire avec un admin (`admin@example.com`, mot de passe affiché, ou `FRONT_ADMIN_PASSWORD`). Le registre
comptable n'y est pas : le tableau de bord le dit. `REFUND_RESULT=later npm run front` : un remboursement reste « en cours »
jusqu'à la notification.
