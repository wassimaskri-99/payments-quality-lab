Spec SQL W0d (complète les décisions A–F ; la règle la plus stricte gagne). Enregistre ce message dans
docs/prompts/w0d-sql-spec.md dans la PR W0d-1.

Schéma
- Deux bases : payments (payments-api) et ledger (ledger-worker), chacune avec un schéma `app` (pas public),
  rôles migrator (DDL) et app (DML), aucun droit croisé.
- payments.app : payers, payins, payin_status_history, idempotency_keys, webhook_receipts, outbox.
  ledger.app : ledger_entries, processed_events. Colonnes et types exactement comme ci-dessous.
  payers(id text PK CHECK '^usr_[a-z0-9]{12}$', provider_user_id text UNIQUE NOT NULL, first_name, last_name,
         email (donnée personnelle), created_at timestamptz)
  payins(id text PK CHECK '^pay_[a-z0-9]{12}$', payer_id FK→payers ON DELETE RESTRICT, provider_payin_id
         UNIQUE, amount_cents bigint CHECK 1..1000000, currency char(3) CHECK EUR|USD|GBP, status CHECK
         CREATED|SUCCEEDED|FAILED, created_at, updated_at)
  payin_status_history(id bigint identity PK, payin_id FK→payins, from_status, to_status, request_id uuid,
         occurred_at) — append-only
  idempotency_keys(key PK CHECK pattern du contrat, request_fingerprint, status CHECK in_progress|completed,
         response_status, response_body jsonb, locked_until, expires_at, created_at)
  webhook_receipts(event_key PK, event_type, resource_id, received_at)
  outbox(id uuid PK, aggregate_id, event_type, payload jsonb, headers jsonb, created_at, published_at NULL,
         attempts int) + index partiel WHERE published_at IS NULL
  ledger_entries(id bigint identity PK, event_id uuid UNIQUE, payin_id text (lien logique, pas de FK),
         amount_cents bigint CHECK > 0, currency, direction CHECK credit|debit, recorded_at) — append-only
  processed_events(event_id uuid PK, processed_at)
- Conventions : tables au pluriel snake_case ; PK `id` ; FK `<table>_id` ; contraintes nommées pk_/fk_/uq_/
  chk_/ix_ ; NOT NULL partout sauf champ explicitement optionnel ; timestamptz UTC ; montants en bigint
  centimes ; COMMENT ON TABLE et COMMENT ON COLUMN pour chaque table et chaque colonne non évidente ;
  index seulement s'il sert une requête réelle (nommée dans le COMMENT).
- Append-only garanti par la base : REVOKE UPDATE, DELETE sur payin_status_history, ledger_entries,
  processed_events pour le rôle app, avec tests qui prouvent le refus.
- Répartition : payers + idempotency_keys en W0d-1 ; le reste en W0d-2 (payins et historique : tables +
  repository + suite de contrat, sans route avant PQL-07).

Documentation
- docs/data/schema.md : ERD mermaid (erDiagram) généré ou vérifié contre la base migrée, tableau
  table → colonne → type → contrainte → pourquoi, et règles de relation (FK vs lien logique, et pourquoi).
- Test de dérive : le schéma migré (catalogue information_schema/pg_constraint) correspond à schema.md.

Backup et restauration
- scripts/db/backup.sh : pg_dump -Fc par base, fichier horodaté + SHA-256, dans backups/ (gitignoré),
  rétention 7 quotidiennes + 4 hebdomadaires. Aucun mot de passe en argument ni dans les logs (PGPASSFILE
  ou variables d'env).
- scripts/db/restore.sh : vérifie le SHA-256, restaure dans une base vide, refuse d'écraser une base non
  vide sans --force explicite.
- Sauvegarde automatique avant chaque migration (commande migrate), restauration documentée en cas d'échec.
- Service compose `db-backup` (profil db, même image postgres:18.7-alpine), planifié une fois par jour.
- Test CI « restore drill » : données de test → backup → restauration dans un conteneur neuf → mêmes
  nombres de lignes par table, contraintes présentes, smoke API vert contre la base restaurée.
- docs/data/backup.md : RPO/RTO locaux (24 h / < 15 min), procédure pas à pas, et ADR pour la prod
  (PITR par archivage WAL, sauvegardes chiffrées car elles contiennent des emails) — documenté, non
  implémenté.
- personal-data.md : les sauvegardes contiennent des emails ; jamais versionnées, jamais envoyées hors
  de la machine dans ce projet.

## Corrections acceptées

Décidées par Wassim après la spec ci-dessus, qui reste telle quelle. En cas d'écart, cette section gagne.

1. event_id text + CHECK '^evt_[a-f0-9]{24}$' (ledger_entries et processed_events).
2. payins : ajoute return_url, redirect_url (NOT NULL) et failure_code (NULL autorisé, renseigné
   seulement si status = FAILED, avec un CHECK qui l'impose).
3. Événement sans montant → processed_events seulement ; pay-in SUCCEEDED → écriture credit en plus,
   dans la même transaction que processed_events.
4. processed_events porte type, resource_id, occurred_at, partition, offset ; /entries lit là.

idempotency_keys dans personal-data.md avec purge à expires_at : d'accord.
