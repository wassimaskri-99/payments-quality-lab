# Données personnelles

| Où | Données | Pourquoi | Conservation |
|---|---|---|---|
| `payers` (base `payments`) | prénom, nom, email | Créer et retrouver le payeur chez Mangopay | Tant que le payeur existe |
| `idempotency_keys.response_body` | prénom, nom, email (réponse de `POST /users`) | Rejouer la même réponse à un client qui réessaie | Jusqu'à `expires_at` (24 h par défaut), puis purge |
| `backups/*.dump` | copie des deux tables ci-dessus | Restaurer la base | 7 jours et 4 semaines ; les 5 dernières `-premigrate` sans limite de date |
| Mangopay (mock dans ce projet) | prénom, nom, email | Utilisateur du fournisseur de paiement | Selon Mangopay |

**Suppression / anonymisation : ticket RGPD à venir.** D'ici là, le rôle de l'API ne peut ni modifier ni supprimer un
payeur, et une demande d'effacement n'est pas outillée.

## Règles

- L'email n'apparaît jamais dans un log, une métrique, une trace ou un message d'erreur. Les corps de requête ne sont
  jamais loggés.
- Une erreur PostgreSQL est remplacée avant de sortir de l'adaptateur : son détail contient les valeurs de la ligne.
  Seuls le code SQLSTATE et le nom de la contrainte sont gardés (`storage-error.ts`).
- `idempotency_keys.request_fingerprint` est un SHA-256 du corps. Ce n'est pas une anonymisation (un email connu peut
  être vérifié), donc il est purgé avec la ligne.
- Une clé purgée reste dans les sauvegardes jusqu'à leur propre expiration.
- Les sauvegardes ne sont jamais versionnées (`.gitignore`, `.dockerignore`) et ne quittent jamais la machine dans ce
  projet.

Tests : `tests/unit/payments-api/storage-error.spec.ts`, `tests/persistence/outage.spec.ts` (logs sans email ni mot de
passe), `tests/persistence/restart.spec.ts` (purge).
