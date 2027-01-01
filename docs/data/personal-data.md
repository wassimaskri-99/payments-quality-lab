# Données personnelles

| Où | Données | Pourquoi | Conservation |
|---|---|---|---|
| `payers` (base `payments`) | prénom, nom, email | Créer et retrouver le payeur chez Mangopay | Tant que le payeur existe |
| `accounts` (base `payments`) | email en minuscules, empreinte scrypt du mot de passe (jamais le mot de passe) | Se connecter | Tant que le compte existe |
| `sessions` | le compte connecté et quand (`account_id`, dates) ; SHA-256 du jeton | Savoir qui demande | Jusqu'à la déconnexion, ou `expires_at` (8 h par défaut), puis purge |
| `login_attempts` | SHA-256 d'un e-mail, connu ou non : un e-mail connu peut être vérifié | Freiner les essais de mots de passe | 15 minutes, puis purge |
| `idempotency_keys.response_body` | prénom, nom, email (réponse de `POST /users` et `POST /accounts`) | Rejouer la même réponse à un client qui réessaie | Jusqu'à `expires_at` (24 h par défaut), puis purge |
| `payins`, `payin_status_history`, `webhook_receipts`, `outbox`, base `ledger` | aucune directement : identifiants techniques, montants. `payins.payer_id` relie un paiement à son payeur | Payer, suivre les événements | `webhook_receipts` et événements publiés : `WEBHOOK_RETENTION_DAYS` (30 jours) ; les autres : sans limite (pièces comptables) |
| `refunds` | l'admin qui a demandé (`requested_by`), montant, dates | Savoir qui a rendu quoi | Sans limite (pièce comptable) |
| Logs de l'API, une ligne par requête | `accountId` (relie une requête à une personne), puis rien de direct : méthode, route (`/payins/:id`), `X-Request-Id`, et `resource` = l'id demandé ou le `RessourceId` d'un webhook, seulement s'il a la forme d'un id (`[A-Za-z0-9_-]`, 64 caractères au plus). Ni adresse appelée, ni paramètres, ni adresse IP | Retrouver une requête ou un webhook refusé | Selon la sortie standard du conteneur |
| Mémoire de l'API (limite de requêtes) | adresse IP (IPv6 : réseau `/64`) ou `accountId` | Freiner un appelant ([ADR 0016](../adr/0016-rate-limits-and-headers.md)) | 10 000 appelants au plus, oubliés après une minute dès qu'un autre appelle ; ni base, ni log |
| `backups/*.dump` | copie de toutes les tables ci-dessus | Restaurer la base | les 7 derniers jours et les 4 dernières semaines **ayant une sauvegarde**, et 5 `-premigrate` : pas de date limite si les sauvegardes s'arrêtent |
| Démonstration sur AWS ([ADR 0019](../adr/0019-aws-demo.md)) | les mêmes tables, sur RDS chiffré (Stockholm) ; n'importe qui peut s'y inscrire | Montrer le projet : données fausses seulement | Sauvegarde de 1 jour ; tout est supprimé avec la pile |
| Mangopay (mock dans ce projet) | prénom, nom, email | Utilisateur du fournisseur de paiement | Selon Mangopay |

**Suppression / anonymisation : ticket RGPD à venir.** D'ici là, le rôle de l'API ne peut ni modifier ni supprimer un
payeur, et une demande d'effacement n'est pas outillée.

## Règles

- L'email n'apparaît jamais dans un log, une métrique, une trace ou un message d'erreur. Les corps de requête ne sont
  jamais loggés.
- Le mot de passe n'est écrit nulle part : ni base, ni log, ni erreur. L'empreinte de la clé d'idempotence ne le contient pas
  (un SHA-256 d'un mot de passe se devine vite) ; `accounts.password_hash` est un scrypt salé.
- Le cookie, le jeton et son empreinte ne sont jamais loggés. L'e-mail d'un admin mal placé dans `ADMIN_ACCOUNTS` est dit par
  l'id de son compte ou par sa place dans la liste.
- Une erreur PostgreSQL est remplacée avant de sortir de l'adaptateur : son détail contient les valeurs de la ligne.
  Seuls le code SQLSTATE et le nom de la contrainte sont gardés (`storage-error.ts`).
- PostgreSQL ne recopie pas non plus la ligne refusée dans son propre log (`log_error_verbosity = terse`, posé par le
  script d'initialisation, et sur RDS par `infra/aws/template.yml`).
- `idempotency_keys.request_fingerprint` est un SHA-256 du corps. Ce n'est pas une anonymisation (un email connu peut
  être vérifié), donc il est purgé avec la ligne.
- Une clé purgée reste dans les sauvegardes jusqu'à leur propre expiration.
- Les sauvegardes ne sont jamais versionnées (`.gitignore`, `.dockerignore`) et ne quittent jamais la machine dans ce
  projet.

Tests : `tests/unit/payments-api/storage-error.spec.ts`, `tests/unit/payments-api/correlation.spec.ts` (logs des requêtes), `tests/persistence/outage.spec.ts` (logs sans email ni mot de
passe), `tests/persistence/restart.spec.ts` (purge).
