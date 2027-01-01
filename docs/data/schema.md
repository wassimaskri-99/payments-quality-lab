# Schéma des bases de données

Deux bases PostgreSQL 18, une par service, chacune avec un schéma `app`. Aucun service ne lit la base de l'autre.
Ce document est **vérifié** : `tests/persistence/schema-drift.spec.ts` compare au catalogue de la base migrée
les colonnes, les contraintes, les index, les triggers, les droits et les colonnes du diagramme. Les types et les marques PK/UK du
diagramme, ainsi que les colonnes « Pourquoi », ne sont pas comparés.

| Base | Service | Rôle DDL (migrations, sauvegardes) | Rôle d'exécution (DML) | Tables |
|---|---|---|---|---|
| `payments` | payments-api | `payments_migrator` | `payments_app` | `payers`, `accounts`, `sessions`, `login_attempts`, `idempotency_keys`, `payins`, `payin_status_history`, `refunds`, `webhook_receipts`, `outbox` |
| `ledger` | ledger-worker | `ledger_migrator` | `ledger_app` | `processed_events`, `ledger_entries`, `ledger_postings` |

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
  accounts {
    text id PK
    text email UK
    text password_hash
    text role
    text payer_id FK,UK
    timestamptz created_at
    timestamptz disabled_at
  }
  sessions {
    text token_hash PK
    text account_id FK
    timestamptz created_at
    timestamptz expires_at
  }
  login_attempts {
    text email_hash PK
    integer attempts
    timestamptz expires_at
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
  payins {
    text id PK
    text payer_id FK
    text provider_payin_id UK
    bigint amount_cents
    char currency
    text status
    text failure_code
    text return_url
    text redirect_url
    timestamptz created_at
    timestamptz updated_at
  }
  payin_status_history {
    bigint id PK
    text payin_id FK
    text from_status
    text to_status
    uuid request_id
    timestamptz occurred_at
  }
  refunds {
    text id PK
    text payin_id FK
    bigint amount_cents
    char currency
    text status
    text failure_code
    text provider_refund_id UK
    text request_key UK
    text requested_by FK
    uuid request_id
    timestamptz created_at
    timestamptz updated_at
  }
  webhook_receipts {
    text event_key PK
    text event_type
    text resource_id
    timestamptz received_at
  }
  outbox {
    uuid id PK
    text aggregate_id
    text event_type
    jsonb payload
    jsonb headers
    timestamptz created_at
    timestamptz published_at
    integer attempts
  }
  payers ||--o| accounts : "signs in with"
  accounts ||--o{ sessions : opens
  payers ||--o{ payins : pays
  payins ||--|{ payin_status_history : has
  payins ||--o{ refunds : "gives back"
  accounts ||--o{ refunds : asks
```

## Diagramme (base ledger)

```mermaid
erDiagram
  processed_events {
    text event_id PK
    text type
    text resource_id
    timestamptz occurred_at
    integer partition
    bigint offset
    timestamptz processed_at
  }
  ledger_entries {
    bigint id PK
    text event_id FK,UK
    text payin_id
    bigint amount_cents
    char currency
    text direction
    timestamptz recorded_at
    text refund_id UK
  }
  ledger_postings {
    bigint entry_id PK,FK
    text account PK
    text direction
    bigint amount_cents
    char currency
  }
  processed_events ||--o| ledger_entries : "moves money"
  ledger_entries ||--|{ ledger_postings : "debits = credits"
```

## Relations

- `idempotency_keys` n'a **pas** de clé étrangère vers `payers` : la clé existe avant le payeur (réservation pendant
  l'appel Mangopay), elle disparaît avant lui (TTL), et elle servira aussi aux pay-ins.
- `accounts.payer_id` → `payers` : vraie FK. Un payeur créé par `POST /users` n'a pas de compte ; un admin n'a pas de payeur.
- `sessions.account_id` → `accounts` : vraie FK. `login_attempts` n'en a pas : les essais sont comptés aussi pour un e-mail inconnu.
- `payins.payer_id` → `payers` et `payin_status_history.payin_id` → `payins` : vraies FK (`ON DELETE RESTRICT`), dans la
  même base.
- `refunds.payin_id` → `payins` et `refunds.requested_by` → `accounts` : vraies FK. La somme des remboursements d'un pay-in ne
  tient pas dans une contrainte : elle est vérifiée sous le verrou de la ligne du pay-in (`create-refund.ts`).
- `webhook_receipts` et `outbox` n'ont pas de FK vers `payins` : Mangopay peut notifier une ressource inconnue de l'API.
- `ledger_entries.payin_id` et `refund_id` sont des **liens logiques**, sans FK : le pay-in est dans la base d'un autre service.
- `ledger_entries.event_id` → `processed_events` : vraie FK (`ON DELETE RESTRICT`) ; les deux lignes sont écrites par la
  même instruction SQL (`postgres-ledger-repository.ts`).
- `ledger_postings.entry_id` → `ledger_entries` : vraie FK (`ON DELETE RESTRICT`), écrite par la même instruction. Une ligne de
  `ledger_entries` a toujours ses écritures, équilibrées : vérifié au commit ([ADR 0017](../adr/0017-double-entry-ledger.md)).

## Colonnes

| Table | Colonne | Type | NULL | Pourquoi |
|---|---|---|---|---|
| `payers` | `id` | `text` | non | Id public de l'API ; le contrat impose `usr_…`, donc pas d'UUID |
| `payers` | `provider_user_id` | `text` | non | Id de l'utilisateur chez Mangopay |
| `payers` | `first_name` | `text` | non | Donnée personnelle |
| `payers` | `last_name` | `text` | non | Donnée personnelle |
| `payers` | `email` | `text` | non | Donnée personnelle |
| `payers` | `created_at` | `timestamp with time zone` | non | Date de création, en UTC |
| `accounts` | `id` | `text` | non | Id public de l'API, `acc_…` |
| `accounts` | `email` | `text` | non | Donnée personnelle, en minuscules : une personne, un compte |
| `accounts` | `password_hash` | `text` | non | `scrypt:N:r:p:sel:empreinte` ; jamais le mot de passe |
| `accounts` | `role` | `text` | non | `user` ou `admin` |
| `accounts` | `payer_id` | `text` | oui | Le payeur d'un `user` ; vide pour un `admin` |
| `accounts` | `created_at` | `timestamp with time zone` | non | Date de création, en UTC |
| `accounts` | `disabled_at` | `timestamp with time zone` | oui | Depuis quand cet admin n'est plus dans `ADMIN_ACCOUNTS` ; vide = il peut se connecter |
| `sessions` | `token_hash` | `text` | non | SHA-256 du jeton du cookie ; le jeton n'est écrit nulle part |
| `sessions` | `account_id` | `text` | non | Le compte connecté |
| `sessions` | `created_at` | `timestamp with time zone` | non | Date de la connexion, en UTC |
| `sessions` | `expires_at` | `timestamp with time zone` | non | Fin fixe (`SESSION_TTL_MINUTES`), jamais repoussée, puis purge |
| `login_attempts` | `email_hash` | `text` | non | SHA-256 de l'e-mail en minuscules, connu ou non |
| `login_attempts` | `attempts` | `integer` | non | Essais depuis le premier de la fenêtre |
| `login_attempts` | `expires_at` | `timestamp with time zone` | non | Fin de la fenêtre de 15 minutes, puis purge |
| `idempotency_keys` | `key` | `text` | non | En-tête `Idempotency-Key` du client |
| `idempotency_keys` | `request_fingerprint` | `text` | non | SHA-256 du corps : même clé avec un autre corps = 422 |
| `idempotency_keys` | `status` | `text` | non | `in_progress` (réservée) ou `completed` (réponse stockée) |
| `idempotency_keys` | `response_status` | `smallint` | oui | Statut HTTP rejoué ; vide tant que la requête tourne |
| `idempotency_keys` | `response_body` | `jsonb` | oui | Réponse rejouée (contient un email) ; vide tant que la requête tourne |
| `idempotency_keys` | `locked_until` | `timestamp with time zone` | oui | Fin du bail : ensuite, une autre requête peut reprendre la clé ; vide une fois terminée |
| `idempotency_keys` | `expires_at` | `timestamp with time zone` | non | Fin de vie de la ligne (24 h par défaut), puis purge |
| `idempotency_keys` | `created_at` | `timestamp with time zone` | non | Date de la réservation, en UTC |
| `payins` | `id` | `text` | non | Id public de l'API, `pay_…` |
| `payins` | `payer_id` | `text` | non | Le payeur |
| `payins` | `provider_payin_id` | `text` | non | Id du pay-in chez Mangopay |
| `payins` | `amount_cents` | `bigint` | non | Centimes entiers, jamais de flottant |
| `payins` | `currency` | `character(3)` | non | Devise ISO 4217 |
| `payins` | `status` | `text` | non | Statut courant ; l'historique est à côté |
| `payins` | `failure_code` | `text` | oui | `ResultCode` de Mangopay, seulement si `FAILED` |
| `payins` | `return_url` | `text` | non | Où Mangopay renvoie le payeur |
| `payins` | `redirect_url` | `text` | non | Page Mangopay où le payeur saisit sa carte |
| `payins` | `created_at` | `timestamp with time zone` | non | Date de création, en UTC |
| `payins` | `updated_at` | `timestamp with time zone` | non | Dernier changement de statut |
| `payin_status_history` | `id` | `bigint` | non | Identité, générée par la base |
| `payin_status_history` | `payin_id` | `text` | non | Le pay-in |
| `payin_status_history` | `from_status` | `text` | oui | Vide pour la création |
| `payin_status_history` | `to_status` | `text` | non | Nouveau statut |
| `payin_status_history` | `request_id` | `uuid` | non | `X-Request-Id` de la requête, ou du passage de la réconciliation, à l'origine du changement |
| `payin_status_history` | `occurred_at` | `timestamp with time zone` | non | Date du changement |
| `refunds` | `id` | `text` | non | Id public de l'API, `ref_…` ; la clé envoyée à Mangopay en dérive |
| `refunds` | `payin_id` | `text` | non | Le pay-in remboursé |
| `refunds` | `amount_cents` | `bigint` | non | Centimes entiers ; ne change jamais |
| `refunds` | `currency` | `character(3)` | non | Celle du pay-in |
| `refunds` | `status` | `text` | non | `CREATED` = résultat inconnu : le montant reste réservé |
| `refunds` | `failure_code` | `text` | oui | `ResultCode` de Mangopay, seulement si `FAILED` |
| `refunds` | `provider_refund_id` | `text` | oui | Id chez Mangopay ; vide sans réponse, ou si la demande est refusée |
| `refunds` | `request_key` | `text` | non | `Idempotency-Key` de l'admin, gardée aussi longtemps que le remboursement |
| `refunds` | `requested_by` | `text` | non | L'admin qui l'a demandé |
| `refunds` | `request_id` | `uuid` | non | `X-Request-Id` de sa demande |
| `refunds` | `created_at` | `timestamp with time zone` | non | Écrit avant d'appeler Mangopay : point de départ des 23 heures |
| `refunds` | `updated_at` | `timestamp with time zone` | non | Dernière réponse de Mangopay |
| `webhook_receipts` | `event_key` | `text` | non | Id de l'événement : hash du type, de la ressource et de la date |
| `webhook_receipts` | `event_type` | `text` | non | `EventType` de Mangopay |
| `webhook_receipts` | `resource_id` | `text` | non | `RessourceId` de Mangopay |
| `webhook_receipts` | `received_at` | `timestamp with time zone` | non | Réception ; point de départ de la purge |
| `outbox` | `id` | `uuid` | non | UUIDv7 donné par la base |
| `outbox` | `aggregate_id` | `text` | non | Ressource, et clé Kafka : un ordre par ressource |
| `outbox` | `event_type` | `text` | non | Lisible sans ouvrir le message |
| `outbox` | `payload` | `jsonb` | non | Message Kafka (`contracts/events/payment-event.schema.json`) |
| `outbox` | `headers` | `jsonb` | non | En-têtes Kafka, dont `x-request-id` |
| `outbox` | `created_at` | `timestamp with time zone` | non | Horloge de la base : elle seule ordonne les événements |
| `outbox` | `published_at` | `timestamp with time zone` | oui | Vide tant que Kafka n'a pas accusé réception |
| `outbox` | `attempts` | `integer` | non | Publications en échec ; les moins en échec passent d'abord |
| `processed_events` | `event_id` | `text` | non | Id de l'événement |
| `processed_events` | `type` | `text` | non | Servi par `GET /entries` |
| `processed_events` | `resource_id` | `text` | non | Servi par `GET /entries`, et filtre |
| `processed_events` | `occurred_at` | `timestamp with time zone` | non | Date de l'événement chez Mangopay |
| `processed_events` | `partition` | `integer` | non | Position Kafka : retrouver le message |
| `processed_events` | `offset` | `bigint` | non | Position Kafka : retrouver le message |
| `processed_events` | `processed_at` | `timestamp with time zone` | non | Date d'enregistrement ; ordre de `GET /entries` |
| `ledger_entries` | `id` | `bigint` | non | Identité, générée par la base |
| `ledger_entries` | `event_id` | `text` | non | Événement à l'origine de l'écriture |
| `ledger_entries` | `payin_id` | `text` | non | Lien logique vers `payins` (autre base) |
| `ledger_entries` | `amount_cents` | `bigint` | non | Centimes entiers, toujours positif |
| `ledger_entries` | `currency` | `character(3)` | non | Devise ISO 4217 |
| `ledger_entries` | `direction` | `text` | non | `credit` ou `debit` |
| `ledger_entries` | `recorded_at` | `timestamp with time zone` | non | Date d'écriture |
| `ledger_entries` | `refund_id` | `text` | oui | Lien logique vers `refunds` (autre base) ; vide pour un crédit |
| `ledger_postings` | `entry_id` | `bigint` | non | La transaction dont c'est une écriture |
| `ledger_postings` | `account` | `text` | non | `mangopay_clearing` (actif : détenu chez Mangopay) ou `beneficiary_payable` (passif : dû au bénéficiaire) |
| `ledger_postings` | `direction` | `text` | non | `debit` ou `credit` |
| `ledger_postings` | `amount_cents` | `bigint` | non | Centimes entiers, toujours positif |
| `ledger_postings` | `currency` | `character(3)` | non | Devise ISO 4217, celle de la transaction |

## Contraintes

| Table | Nom | Définition (PostgreSQL) | Pourquoi |
|---|---|---|---|
| `accounts` | `chk_accounts_disabled_at` | `CHECK (((disabled_at IS NULL) OR (role = 'admin'::text)))` | Seul un admin est désactivé |
| `accounts` | `chk_accounts_email` | `CHECK (((char_length(email) >= 3) AND (char_length(email) <= 254) AND (email !~ '[A-Z]'::text)))` | Bornes du domaine, et jamais deux casses pour un e-mail |
| `accounts` | `chk_accounts_id` | `CHECK ((id ~ '^acc_[a-z0-9]{12}$'::text))` | Regex exacte du domaine (`AccountId`) |
| `accounts` | `chk_accounts_password_hash` | `CHECK ((password_hash ~ '^scrypt:[0-9]+:[0-9]+:[0-9]+:[A-Za-z0-9_-]{22}:[A-Za-z0-9_-]{43}$'::text))` | Un mot de passe en clair ou une empreinte rapide ne peut pas être écrit |
| `accounts` | `chk_accounts_role` | `CHECK ((role = ANY (ARRAY['user'::text, 'admin'::text])))` | Les deux rôles du contrat |
| `accounts` | `chk_accounts_role_payer_id` | `CHECK (((role = 'user'::text) = (payer_id IS NOT NULL)))` | Un `user` a toujours un payeur, un `admin` jamais |
| `accounts` | `fk_accounts_payer_id` | `FOREIGN KEY (payer_id) REFERENCES app.payers(id) ON DELETE RESTRICT` | Pas de compte sans son payeur |
| `accounts` | `pk_accounts` | `PRIMARY KEY (id)` | Lecture par id |
| `accounts` | `uq_accounts_email` | `UNIQUE (email)` | Connexion par e-mail ; de deux inscriptions simultanées, une seule est écrite |
| `accounts` | `uq_accounts_payer_id` | `UNIQUE (payer_id)` | Un payeur a un compte au plus |
| `idempotency_keys` | `chk_idempotency_keys_expires_at` | `CHECK ((expires_at > created_at))` | Une clé a toujours une durée de vie |
| `idempotency_keys` | `chk_idempotency_keys_key` | `CHECK ((key ~ '^[A-Za-z0-9_-]{16,64}$'::text))` | Même format que le contrat |
| `idempotency_keys` | `chk_idempotency_keys_request_fingerprint` | `CHECK ((request_fingerprint ~ '^[a-f0-9]{64}$'::text))` | Un SHA-256, jamais le corps en clair |
| `idempotency_keys` | `chk_idempotency_keys_response_status` | `CHECK (((response_status >= 200) AND (response_status <= 599)))` | Un statut HTTP final |
| `idempotency_keys` | `chk_idempotency_keys_state` | `CHECK ((((status = 'in_progress'::text) AND (num_nonnulls(locked_until) = 1) AND (num_nonnulls(response_status, response_body) = 0)) OR ((status = 'completed'::text) AND (num_nonnulls(locked_until) = 0) AND (num_nonnulls(response_status, response_body) = 2))))` | Pas d'état à moitié écrit : réservée = un bail et pas de réponse ; terminée = une réponse et pas de bail |
| `idempotency_keys` | `chk_idempotency_keys_status` | `CHECK ((status = ANY (ARRAY['in_progress'::text, 'completed'::text])))` | Deux états seulement |
| `idempotency_keys` | `pk_idempotency_keys` | `PRIMARY KEY (key)` | Une seule réservation par clé, même en concurrence |
| `ledger_entries` | `chk_ledger_entries_amount_cents` | `CHECK ((amount_cents > 0))` | Toujours positif : `direction` donne le sens |
| `ledger_entries` | `chk_ledger_entries_balanced` | `TRIGGER DEFERRABLE INITIALLY DEFERRED` | Voir [Triggers](#triggers) |
| `ledger_entries` | `chk_ledger_entries_currency` | `CHECK ((currency = ANY (ARRAY['EUR'::bpchar, 'USD'::bpchar, 'GBP'::bpchar])))` | Devises du contrat |
| `ledger_entries` | `chk_ledger_entries_direction` | `CHECK ((direction = ANY (ARRAY['credit'::text, 'debit'::text])))` | Deux sens seulement |
| `ledger_entries` | `chk_ledger_entries_direction_refund_id` | `CHECK (((direction = 'debit'::text) = (refund_id IS NOT NULL)))` | Un débit rembourse toujours, un crédit jamais |
| `ledger_entries` | `chk_ledger_entries_refund_id` | `CHECK ((refund_id ~ '^ref_[a-z0-9]{12}$'::text))` | Regex exacte du domaine (`RefundId`) |
| `ledger_entries` | `chk_ledger_entries_event_id` | `CHECK ((event_id ~ '^evt_[a-f0-9]{24}$'::text))` | Même format que le schéma de l'événement |
| `ledger_entries` | `chk_ledger_entries_payin_id` | `CHECK ((payin_id ~ '^pay_[a-z0-9]{12}$'::text))` | Regex exacte du domaine (`PayinId`) |
| `ledger_entries` | `fk_ledger_entries_event_id` | `FOREIGN KEY (event_id) REFERENCES app.processed_events(event_id) ON DELETE RESTRICT` | Pas d'écriture sans l'événement qui la justifie |
| `ledger_entries` | `pk_ledger_entries` | `PRIMARY KEY (id)` | Ordre d'écriture |
| `ledger_entries` | `uq_ledger_entries_event_id` | `UNIQUE (event_id)` | Un événement crée au plus une écriture |
| `ledger_postings` | `chk_ledger_postings_account` | `CHECK ((account = ANY (ARRAY['mangopay_clearing'::text, 'beneficiary_payable'::text])))` | Plan de comptes fermé |
| `ledger_postings` | `chk_ledger_postings_amount_cents` | `CHECK ((amount_cents > 0))` | Toujours positif : `direction` donne le sens |
| `ledger_postings` | `chk_ledger_postings_balanced` | `TRIGGER DEFERRABLE INITIALLY DEFERRED` | Voir [Triggers](#triggers) |
| `ledger_postings` | `chk_ledger_postings_currency` | `CHECK ((currency = ANY (ARRAY['EUR'::bpchar, 'USD'::bpchar, 'GBP'::bpchar])))` | Devises du contrat |
| `ledger_postings` | `chk_ledger_postings_direction` | `CHECK ((direction = ANY (ARRAY['credit'::text, 'debit'::text])))` | Deux sens seulement |
| `ledger_postings` | `fk_ledger_postings_entry_id` | `FOREIGN KEY (entry_id) REFERENCES app.ledger_entries(id) ON DELETE RESTRICT` | Pas d'écriture sans sa transaction |
| `ledger_postings` | `pk_ledger_postings` | `PRIMARY KEY (entry_id, account)` | Un compte apparaît une fois par transaction |
| `login_attempts` | `chk_login_attempts_attempts` | `CHECK ((attempts > 0))` | Une ligne = au moins un essai |
| `login_attempts` | `chk_login_attempts_email_hash` | `CHECK ((email_hash ~ '^[a-f0-9]{64}$'::text))` | Jamais l'e-mail en clair |
| `login_attempts` | `pk_login_attempts` | `PRIMARY KEY (email_hash)` | Un seul compteur par e-mail, même avec plusieurs instances |
| `outbox` | `chk_outbox_aggregate_id` | `CHECK (((char_length(aggregate_id) >= 1) AND (char_length(aggregate_id) <= 128)))` | Bornes du schéma de l'événement |
| `outbox` | `chk_outbox_attempts` | `CHECK ((attempts >= 0))` | Un compteur |
| `outbox` | `chk_outbox_event_type` | `CHECK ((event_type ~ '^[A-Z][A-Z0-9_]{2,63}$'::text))` | Même format que le schéma de l'événement |
| `outbox` | `pk_outbox` | `PRIMARY KEY (id)` | UUIDv7 : départage deux événements de la même microseconde |
| `payers` | `chk_payers_email` | `CHECK (((char_length(email) >= 3) AND (char_length(email) <= 254)))` | Bornes du domaine (le format est validé par `Email`) |
| `payers` | `chk_payers_first_name` | `CHECK (((char_length(first_name) >= 1) AND (char_length(first_name) <= 100)))` | Bornes du contrat |
| `payers` | `chk_payers_id` | `CHECK ((id ~ '^usr_[a-z0-9]{12}$'::text))` | Regex exacte du domaine (`PayerId`) |
| `payers` | `chk_payers_last_name` | `CHECK (((char_length(last_name) >= 1) AND (char_length(last_name) <= 100)))` | Bornes du contrat |
| `payers` | `chk_payers_provider_user_id` | `CHECK ((provider_user_id <> ''::text))` | Un payeur existe toujours chez Mangopay |
| `payers` | `pk_payers` | `PRIMARY KEY (id)` | Lecture `GET /users/{id}` |
| `payers` | `uq_payers_provider_user_id` | `UNIQUE (provider_user_id)` | Une reprise après un crash retrouve le payeur au lieu d'en créer un second |
| `payin_status_history` | `chk_payin_status_history_transition` | `CHECK ((((from_status IS NULL) AND (to_status = 'CREATED'::text)) OR ((from_status IS NOT NULL) AND (from_status = 'CREATED'::text) AND (to_status = ANY (ARRAY['SUCCEEDED'::text, 'FAILED'::text])))))` | Les transitions du domaine : création, puis un seul statut final |
| `payin_status_history` | `fk_payin_status_history_payin_id` | `FOREIGN KEY (payin_id) REFERENCES app.payins(id) ON DELETE RESTRICT` | Pas d'historique sans pay-in, pas de pay-in supprimé avec son historique |
| `payin_status_history` | `pk_payin_status_history` | `PRIMARY KEY (id)` | Ordre d'écriture |
| `payin_status_history` | `uq_payin_status_history_payin_id_from_status` | `UNIQUE NULLS NOT DISTINCT (payin_id, from_status)` | Une création et un seul statut final : jamais `SUCCEEDED` puis `FAILED` |
| `payins` | `chk_payins_amount_cents` | `CHECK (((amount_cents >= 1) AND (amount_cents <= 1000000)))` | 1 centime à 10 000,00 (décision vague 0) |
| `payins` | `chk_payins_currency` | `CHECK ((currency = ANY (ARRAY['EUR'::bpchar, 'USD'::bpchar, 'GBP'::bpchar])))` | Devises du contrat |
| `payins` | `chk_payins_failure_code` | `CHECK (((failure_code IS NULL) OR ((status = 'FAILED'::text) AND (failure_code ~ '^[0-9]{6}$'::text))))` | Un code d'échec seulement si `FAILED`, au format Mangopay (6 chiffres) |
| `payins` | `chk_payins_id` | `CHECK ((id ~ '^pay_[a-z0-9]{12}$'::text))` | Regex exacte du domaine (`PayinId`) |
| `payins` | `chk_payins_provider_payin_id` | `CHECK ((provider_payin_id <> ''::text))` | Un pay-in existe toujours chez Mangopay |
| `payins` | `chk_payins_redirect_url` | `CHECK ((redirect_url ~ '^https?://'::text))` | Une adresse web, jamais `javascript:` |
| `payins` | `chk_payins_return_url` | `CHECK (((return_url ~ '^https?://'::text) AND (char_length(return_url) <= 2048)))` | Une adresse web, bornée comme dans le contrat |
| `payins` | `chk_payins_status` | `CHECK ((status = ANY (ARRAY['CREATED'::text, 'SUCCEEDED'::text, 'FAILED'::text])))` | Les trois statuts du contrat |
| `payins` | `chk_payins_updated_at` | `CHECK ((updated_at >= created_at))` | Pas de changement avant la création |
| `payins` | `fk_payins_payer_id` | `FOREIGN KEY (payer_id) REFERENCES app.payers(id) ON DELETE RESTRICT` | Pas de paiement sans payeur ; un payeur qui a payé ne peut pas être supprimé |
| `payins` | `pk_payins` | `PRIMARY KEY (id)` | Lecture par id |
| `payins` | `uq_payins_provider_payin_id` | `UNIQUE (provider_payin_id)` | Une reprise après un crash retrouve le pay-in au lieu d'en créer un second |
| `processed_events` | `chk_processed_events_event_id` | `CHECK ((event_id ~ '^evt_[a-f0-9]{24}$'::text))` | Même format que le schéma de l'événement |
| `processed_events` | `chk_processed_events_offset` | `CHECK (("offset" >= 0))` | Une position Kafka |
| `processed_events` | `chk_processed_events_partition` | `CHECK ((partition >= 0))` | Une position Kafka |
| `processed_events` | `chk_processed_events_resource_id` | `CHECK (((char_length(resource_id) >= 1) AND (char_length(resource_id) <= 128)))` | Bornes du schéma de l'événement |
| `processed_events` | `chk_processed_events_type` | `CHECK ((type ~ '^[A-Z][A-Z0-9_]{2,63}$'::text))` | Même format que le schéma de l'événement |
| `processed_events` | `pk_processed_events` | `PRIMARY KEY (event_id)` | **Déduplication** : un événement reçu deux fois est enregistré une fois |
| `refunds` | `chk_refunds_amount_cents` | `CHECK (((amount_cents >= 1) AND (amount_cents <= 1000000)))` | Bornes du contrat |
| `refunds` | `chk_refunds_currency` | `CHECK ((currency = ANY (ARRAY['EUR'::bpchar, 'USD'::bpchar, 'GBP'::bpchar])))` | Devises du contrat |
| `refunds` | `chk_refunds_failure_code` | `CHECK (((failure_code IS NULL) OR ((status = 'FAILED'::text) AND (failure_code ~ '^[0-9]{6}$'::text))))` | Un code d'échec seulement si `FAILED` |
| `refunds` | `chk_refunds_id` | `CHECK ((id ~ '^ref_[a-z0-9]{12}$'::text))` | Regex exacte du domaine (`RefundId`) |
| `refunds` | `chk_refunds_provider_refund_id` | `CHECK (((provider_refund_id <> ''::text) AND ((status <> 'SUCCEEDED'::text) OR (provider_refund_id IS NOT NULL))))` | Réussi = Mangopay a donné un id |
| `refunds` | `chk_refunds_request_key` | `CHECK ((request_key ~ '^[A-Za-z0-9_-]{16,64}$'::text))` | Même format que le contrat |
| `refunds` | `chk_refunds_status` | `CHECK ((status = ANY (ARRAY['CREATED'::text, 'SUCCEEDED'::text, 'FAILED'::text])))` | Les trois statuts du contrat |
| `refunds` | `chk_refunds_updated_at` | `CHECK ((updated_at >= created_at))` | Pas de changement avant la création |
| `refunds` | `fk_refunds_payin_id` | `FOREIGN KEY (payin_id) REFERENCES app.payins(id) ON DELETE RESTRICT` | Pas de remboursement sans pay-in |
| `refunds` | `fk_refunds_requested_by` | `FOREIGN KEY (requested_by) REFERENCES app.accounts(id) ON DELETE RESTRICT` | On sait toujours qui l'a demandé |
| `refunds` | `pk_refunds` | `PRIMARY KEY (id)` | Mise à jour par id |
| `refunds` | `uq_refunds_provider_refund_id` | `UNIQUE (provider_refund_id)` | Un remboursement de Mangopay n'est compté qu'une fois |
| `refunds` | `uq_refunds_request_key` | `UNIQUE (request_key)` | Une demande rejouée ne fait jamais un second remboursement |
| `sessions` | `chk_sessions_expires_at` | `CHECK ((expires_at > created_at))` | Une session a toujours une fin |
| `sessions` | `chk_sessions_token_hash` | `CHECK ((token_hash ~ '^[a-f0-9]{64}$'::text))` | Jamais le jeton en clair |
| `sessions` | `fk_sessions_account_id` | `FOREIGN KEY (account_id) REFERENCES app.accounts(id) ON DELETE RESTRICT` | Pas de session sans compte |
| `sessions` | `pk_sessions` | `PRIMARY KEY (token_hash)` | Lecture à chaque requête |
| `webhook_receipts` | `chk_webhook_receipts_event_key` | `CHECK ((event_key ~ '^evt_[a-f0-9]{24}$'::text))` | Même format que le schéma de l'événement |
| `webhook_receipts` | `chk_webhook_receipts_event_type` | `CHECK ((event_type ~ '^[A-Z][A-Z0-9_]{2,63}$'::text))` | Même format que le schéma de l'événement |
| `webhook_receipts` | `chk_webhook_receipts_resource_id` | `CHECK (((char_length(resource_id) >= 1) AND (char_length(resource_id) <= 128)))` | Bornes du schéma de l'événement |
| `webhook_receipts` | `pk_webhook_receipts` | `PRIMARY KEY (event_key)` | **Déduplication** : de deux notifications identiques simultanées, une seule est acceptée |

## Index

Les clés primaires et les contraintes UNIQUE ont déjà leur index. Pas d'index sur les dates
de purge de `webhook_receipts`, `outbox`, `sessions` et `login_attempts` : la purge (une fois
par heure) peut lire la table : 0,1 s mesurée sur 1 million de lignes.

| Table | Nom | Définition | Requête servie ou règle |
|---|---|---|---|
| `idempotency_keys` | `ix_idempotency_keys_expires_at` | `btree (expires_at)` | Purge : `DELETE … WHERE expires_at <= $1` |
| `ledger_entries` | `uq_ledger_entries_payin_credit` | `UNIQUE btree (payin_id) WHERE (direction = 'credit'::text)` | **Crédit unique** : un pay-in est crédité une seule fois, même si deux événements différents annoncent son succès |
| `payers` | `ix_payers_created_at` | `btree (created_at, id)` | `GET /admin/payers` : les payeurs les plus récents, page par page |
| `payins` | `ix_payins_created_at` | `btree (created_at, id)` | `GET /admin/payins` : les pay-ins les plus récents, page par page |
| `payins` | `ix_payins_payer_id_created_at` | `btree (payer_id, created_at, id)` | `GET /payins`, `GET /admin/payins?payerId=…` : ceux d'un payeur, page par page |
| `ledger_entries` | `uq_ledger_entries_refund_debit` | `UNIQUE btree (refund_id) WHERE (direction = 'debit'::text)` | **Débit unique** : un remboursement est débité une seule fois |
| `payins` | `ix_payins_unsettled` | `btree (created_at, id) WHERE (status = 'CREATED'::text)` | Réconciliation : les pay-ins encore sans résultat, du plus ancien au plus récent ([ADR 0013](../adr/0013-payin-reconciliation.md)) |
| `refunds` | `ix_refunds_payin_id` | `btree (payin_id, created_at, id)` | Ce qui reste d'un pay-in, son détail, son montant remboursé, le filtre `refundStatus` |
| `refunds` | `ix_refunds_unsettled` | `btree (created_at, id) WHERE (status = 'CREATED'::text)` | Réconciliation : les remboursements encore sans résultat, du plus ancien au plus récent ([ADR 0015](../adr/0015-refunds.md)) |
| `webhook_receipts` | `ix_webhook_receipts_resource_id` | `btree (resource_id)` | À chaque pay-in créé : son résultat a-t-il été notifié avant son écriture ? |
| `outbox` | `ix_outbox_pending` | `btree (aggregate_id, created_at, id) WHERE (published_at IS NULL)` | Relais : le plus ancien événement en attente de chaque ressource ; ne contient que les lignes en attente |
| `processed_events` | `ix_processed_events_processed_at` | `btree (processed_at)` | `GET /entries` : les derniers événements |
| `processed_events` | `ix_processed_events_resource_id` | `btree (resource_id, processed_at)` | `GET /entries?resourceId=…` |

## Triggers

Vérifiés au commit, quand la transaction et toutes ses écritures sont là. Un refus a le SQLSTATE `23514` et le nom du trigger, comme un CHECK.

| Table | Nom | Définition | Pourquoi |
|---|---|---|---|
| `ledger_entries` | `chk_ledger_entries_balanced` | `AFTER INSERT OR UPDATE DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_ledger_entry_balanced()` | Une transaction sans ses écritures, ou déséquilibrée, n'est pas enregistrée |
| `ledger_postings` | `chk_ledger_postings_balanced` | `AFTER INSERT OR DELETE OR UPDATE DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_ledger_entry_balanced()` | Personne ne change ensuite une écriture seule, même le rôle des migrations |

## Fonctions

| Nom | Rôle |
|---|---|
| `check_ledger_entry_balanced` | Deux écritures au moins ; débits = crédits = montant de la transaction, dans sa devise ; le bénéficiaire dans le sens de la transaction, Mangopay dans l'autre |

## Droits des rôles d'exécution

| Table | Droits | Pourquoi |
|---|---|---|
| `payers` | `SELECT`, `INSERT` | Un payeur n'est ni modifié ni supprimé par l'API (anonymisation : ticket RGPD à venir) |
| `accounts` | `SELECT`, `INSERT` | Inscrire, retrouver ; jamais supprimer. Et `UPDATE` sur `password_hash` (un user change le sien, les admins viennent de l'environnement) et `disabled_at` seulement : un droit par colonne, vérifié par `sessions.spec.ts` |
| `sessions` | `SELECT`, `INSERT`, `DELETE` | Ouvrir, lire, fermer, purger ; jamais prolonger |
| `login_attempts` | `SELECT`, `INSERT`, `UPDATE`, `DELETE` | Compter, oublier après un succès, purger |
| `idempotency_keys` | `SELECT`, `INSERT`, `UPDATE`, `DELETE` | Réserver, terminer, libérer, purger |
| `payins` | `SELECT`, `INSERT`, `UPDATE` | Créer, changer de statut ; jamais supprimer |
| `payin_status_history` | `SELECT`, `INSERT` | **Ajout seul** : `UPDATE` et `DELETE` refusés par la base |
| `refunds` | `SELECT`, `INSERT` | Trace d'audit : jamais supprimé. Et `UPDATE` sur `status`, `failure_code`, `provider_refund_id` et `updated_at` seulement, vérifié par `refunds.spec.ts` |
| `webhook_receipts` | `SELECT`, `INSERT`, `DELETE` | Reconnaître un doublon, purger |
| `outbox` | `SELECT`, `INSERT`, `UPDATE`, `DELETE` | Écrire, marquer publié, purger |
| `processed_events` | `SELECT`, `INSERT` | **Ajout seul** (rôle `ledger_app`) |
| `ledger_entries` | `SELECT`, `INSERT` | **Ajout seul** (rôle `ledger_app`) : une erreur se corrige par une nouvelle écriture |
| `ledger_postings` | `SELECT`, `INSERT` | **Ajout seul** (rôle `ledger_app`) |
| `pgmigrations` | aucun | Table de suivi de l'outil de migration |

## Types et conventions

- Tables au pluriel en `snake_case` ; contraintes préfixées `pk_`, `uq_`, `fk_`, `chk_` ; index `ix_`.
- `timestamptz` partout ; montants en `bigint` de centimes, jamais de flottant.
- `NOT NULL` partout, sauf les colonnes marquées « oui » ci-dessus : un CHECK dit quand elles sont remplies, sauf
  `outbox.published_at` (vide = en attente).
