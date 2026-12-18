-- Up Migration
CREATE TABLE app.processed_events (
  event_id text NOT NULL,
  type text NOT NULL,
  resource_id text NOT NULL,
  occurred_at timestamptz NOT NULL,
  partition integer NOT NULL,
  "offset" bigint NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pk_processed_events PRIMARY KEY (event_id),
  CONSTRAINT chk_processed_events_event_id CHECK (event_id ~ '^evt_[a-f0-9]{24}$'),
  CONSTRAINT chk_processed_events_type CHECK (type ~ '^[A-Z][A-Z0-9_]{2,63}$'),
  CONSTRAINT chk_processed_events_resource_id CHECK (char_length(resource_id) BETWEEN 1 AND 128),
  CONSTRAINT chk_processed_events_partition CHECK (partition >= 0),
  CONSTRAINT chk_processed_events_offset CHECK ("offset" >= 0)
);
CREATE INDEX ix_processed_events_resource_id ON app.processed_events (resource_id, processed_at);
CREATE INDEX ix_processed_events_processed_at ON app.processed_events (processed_at);
COMMENT ON TABLE app.processed_events IS 'Every event read from Kafka, once: the primary key absorbs the duplicates. Append-only, never purged (a replayed topic must stay a duplicate).';
COMMENT ON COLUMN app.processed_events.resource_id IS 'Mangopay resource id, and Kafka key.';
COMMENT ON COLUMN app.processed_events.partition IS 'Kafka partition the event was read from.';
COMMENT ON COLUMN app.processed_events."offset" IS 'Kafka offset the event was read from.';
COMMENT ON INDEX app.ix_processed_events_resource_id IS 'Serves GET /entries?resourceId=... (postgres-ledger-repository.ts).';
COMMENT ON INDEX app.ix_processed_events_processed_at IS 'Serves GET /entries: the latest events (postgres-ledger-repository.ts).';

CREATE TABLE app.ledger_entries (
  id bigint GENERATED ALWAYS AS IDENTITY,
  event_id text NOT NULL,
  payin_id text NOT NULL,
  amount_cents bigint NOT NULL,
  currency char(3) NOT NULL,
  direction text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pk_ledger_entries PRIMARY KEY (id),
  CONSTRAINT fk_ledger_entries_event_id FOREIGN KEY (event_id) REFERENCES app.processed_events (event_id) ON DELETE RESTRICT,
  CONSTRAINT uq_ledger_entries_event_id UNIQUE (event_id),
  CONSTRAINT chk_ledger_entries_event_id CHECK (event_id ~ '^evt_[a-f0-9]{24}$'),
  CONSTRAINT chk_ledger_entries_payin_id CHECK (payin_id ~ '^pay_[a-z0-9]{12}$'),
  CONSTRAINT chk_ledger_entries_amount_cents CHECK (amount_cents > 0),
  CONSTRAINT chk_ledger_entries_currency CHECK (currency IN ('EUR', 'USD', 'GBP')),
  CONSTRAINT chk_ledger_entries_direction CHECK (direction IN ('credit', 'debit'))
);
CREATE UNIQUE INDEX uq_ledger_entries_payin_credit ON app.ledger_entries (payin_id) WHERE direction = 'credit';
COMMENT ON INDEX app.uq_ledger_entries_payin_credit IS 'A pay-in is credited once, whatever the number of events that say it succeeded.';
COMMENT ON TABLE app.ledger_entries IS 'Money movements. Append-only: a mistake is corrected by a new entry, never by an update.';
COMMENT ON COLUMN app.ledger_entries.event_id IS 'Event that caused the entry: at most one entry per event.';
COMMENT ON COLUMN app.ledger_entries.payin_id IS 'Pay-in of payments-api. Logical link: the pay-in is in the database of another service.';
COMMENT ON COLUMN app.ledger_entries.amount_cents IS 'Integer cents, always positive: the direction gives the sign.';

GRANT SELECT, INSERT ON app.processed_events, app.ledger_entries TO ledger_app;
REVOKE UPDATE, DELETE, TRUNCATE ON app.processed_events, app.ledger_entries FROM ledger_app;

-- Down Migration
DROP TABLE app.ledger_entries;
DROP TABLE app.processed_events;
