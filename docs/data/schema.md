# Schéma des bases de données

Deux bases PostgreSQL 18, une par service, chacune avec un schéma `app`. Aucun service ne lit la base de l'autre.
Ce document est **vérifié** : `tests/persistence/schema-drift.spec.ts` compare au catalogue de la base migrée
les colonnes, les contraintes, les index, les droits et les colonnes du diagramme. Les types et les marques PK/UK du
diagramme, ainsi que les colonnes « Pourquoi », ne sont pas comparés.

| Base | Service | Rôle DDL (migrations, sauvegardes) | Rôle d'exécution (DML) | Tables |
|---|---|---|---|---|
| `payments` | payments-api | `payments_migrator` | `payments_app` | `payers`, `idempotency_keys` (W0d-1) ; `payins`, `payin_status_history`, `webhook_receipts`, `outbox` (W0d-2) |
| `ledger` | ledger-worker | `ledger_migrator` | `ledger_app` | `ledger_entries`, `processed_events` (W0d-2) |

## Diagramme (base payments)

```mermaid
erDiagram
  payers {
    text id PK
    text provider_user_id UK
    text first_name
    text last_name
    text email
    timestamptz created_at
  }
  idempotency_keys {
    text key PK
    text request_fingerprint
    text status
    smallint response_status
    jsonb response_body
    timestamptz locked_until
    timestamptz expires_at
    timestamptz created_at
  }
```

## Relations

- `idempotency_keys` n'a **pas** de clé étrangère vers `payers` : la clé existe avant le payeur (réservation pendant
  l'appel Mangopay), elle disparaît avant lui (TTL), et elle servira aussi aux pay-ins.
- W0d-2 : `payins.payer_id` → `payers` en vraie FK (`ON DELETE RESTRICT`), car les deux tables sont dans la même base.
- W0d-2 : `ledger_entries.payin_id` sera un **lien logique**, sans FK : le pay-in est dans la base d'un autre service.

## Colonnes

| Table | Colonne | Type | NULL | Pourquoi |
|---|---|---|---|---|
| `payers` | `id` | `text` | non | Id public de l'API ; le contrat impose `usr_…`, donc pas d'UUID |
| `payers` | `provider_user_id` | `text` | non | Id de l'utilisateur chez Mangopay |
| `payers` | `first_name` | `text` | non | Donnée personnelle |
| `payers` | `last_name` | `text` | non | Donnée personnelle |
| `payers` | `email` | `text` | non | Donnée personnelle |
| `payers` | `created_at` | `timestamp with time zone` | non | Date de création, en UTC |
| `idempotency_keys` | `key` | `text` | non | En-tête `Idempotency-Key` du client |
| `idempotency_keys` | `request_fingerprint` | `text` | non | SHA-256 du corps : même clé avec un autre corps = 422 |
| `idempotency_keys` | `status` | `text` | non | `in_progress` (réservée) ou `completed` (réponse stockée) |
| `idempotency_keys` | `response_status` | `smallint` | oui | Statut HTTP rejoué ; vide tant que la requête tourne |
| `idempotency_keys` | `response_body` | `jsonb` | oui | Réponse rejouée (contient un email) ; vide tant que la requête tourne |
| `idempotency_keys` | `locked_until` | `timestamp with time zone` | oui | Fin du bail : ensuite, une autre requête peut reprendre la clé ; vide une fois terminée |
| `idempotency_keys` | `expires_at` | `timestamp with time zone` | non | Fin de vie de la ligne (24 h par défaut), puis purge |
| `idempotency_keys` | `created_at` | `timestamp with time zone` | non | Date de la réservation, en UTC |

## Contraintes

| Table | Nom | Définition (PostgreSQL) | Pourquoi |
|---|---|---|---|
| `idempotency_keys` | `chk_idempotency_keys_expires_at` | `CHECK ((expires_at > created_at))` | Une clé a toujours une durée de vie |
| `idempotency_keys` | `chk_idempotency_keys_key` | `CHECK ((key ~ '^[A-Za-z0-9_-]{16,64}$'::text))` | Même format que le contrat |
| `idempotency_keys` | `chk_idempotency_keys_request_fingerprint` | `CHECK ((request_fingerprint ~ '^[a-f0-9]{64}$'::text))` | Un SHA-256, jamais le corps en clair |
| `idempotency_keys` | `chk_idempotency_keys_response_status` | `CHECK (((response_status >= 200) AND (response_status <= 599)))` | Un statut HTTP final |
| `idempotency_keys` | `chk_idempotency_keys_state` | `CHECK ((((status = 'in_progress'::text) AND (num_nonnulls(locked_until) = 1) AND (num_nonnulls(response_status, response_body) = 0)) OR ((status = 'completed'::text) AND (num_nonnulls(locked_until) = 0) AND (num_nonnulls(response_status, response_body) = 2))))` | Pas d'état à moitié écrit : réservée = un bail et pas de réponse ; terminée = une réponse et pas de bail |
| `idempotency_keys` | `chk_idempotency_keys_status` | `CHECK ((status = ANY (ARRAY['in_progress'::text, 'completed'::text])))` | Deux états seulement |
| `idempotency_keys` | `pk_idempotency_keys` | `PRIMARY KEY (key)` | Une seule réservation par clé, même en concurrence |
| `payers` | `chk_payers_email` | `CHECK (((char_length(email) >= 3) AND (char_length(email) <= 254)))` | Bornes du domaine (le format est validé par `Email`) |
| `payers` | `chk_payers_first_name` | `CHECK (((char_length(first_name) >= 1) AND (char_length(first_name) <= 100)))` | Bornes du contrat |
| `payers` | `chk_payers_id` | `CHECK ((id ~ '^usr_[a-z0-9]{12}$'::text))` | Regex exacte du domaine (`PayerId`) |
| `payers` | `chk_payers_last_name` | `CHECK (((char_length(last_name) >= 1) AND (char_length(last_name) <= 100)))` | Bornes du contrat |
| `payers` | `chk_payers_provider_user_id` | `CHECK ((provider_user_id <> ''::text))` | Un payeur existe toujours chez Mangopay |
| `payers` | `pk_payers` | `PRIMARY KEY (id)` | Lecture `GET /users/{id}` |
| `payers` | `uq_payers_provider_user_id` | `UNIQUE (provider_user_id)` | Une reprise après un crash retrouve le payeur au lieu d'en créer un second |

## Index

Les clés primaires et les contraintes UNIQUE ont déjà leur index.

| Table | Nom | Définition | Requête servie |
|---|---|---|---|
| `idempotency_keys` | `ix_idempotency_keys_expires_at` | `btree (expires_at)` | Purge : `DELETE … WHERE expires_at <= $1` |

## Droits du rôle `payments_app`

| Table | Droits | Pourquoi |
|---|---|---|
| `payers` | `SELECT`, `INSERT` | Un payeur n'est ni modifié ni supprimé par l'API (anonymisation : ticket RGPD à venir) |
| `idempotency_keys` | `SELECT`, `INSERT`, `UPDATE`, `DELETE` | Réserver, terminer, libérer, purger |
| `pgmigrations` | aucun | Table de suivi de l'outil de migration |

## Types et conventions

- Tables au pluriel en `snake_case` ; contraintes préfixées `pk_`, `uq_`, `fk_`, `chk_` ; index `ix_`.
- `timestamptz` partout ; montants en `bigint` de centimes (W0d-2), jamais de flottant.
- `NOT NULL` partout, sauf les trois colonnes optionnelles ci-dessus, liées par `chk_idempotency_keys_state`.
