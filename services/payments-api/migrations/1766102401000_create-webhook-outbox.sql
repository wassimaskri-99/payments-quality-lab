-- Up Migration
CREATE TABLE app.webhook_receipts (
  event_key text NOT NULL,
  event_type text NOT NULL,
  resource_id text NOT NULL,
  received_at timestamptz NOT NULL,
  CONSTRAINT pk_webhook_receipts PRIMARY KEY (event_key),
  CONSTRAINT chk_webhook_receipts_event_key CHECK (event_key ~ '^evt_[a-f0-9]{24}$'),
  CONSTRAINT chk_webhook_receipts_event_type CHECK (event_type ~ '^[A-Z][A-Z0-9_]{2,63}$'),
  CONSTRAINT chk_webhook_receipts_resource_id CHECK (char_length(resource_id) BETWEEN 1 AND 128)
);
COMMENT ON TABLE app.webhook_receipts IS 'Mangopay notifications already accepted: the primary key makes a retry a duplicate. Deleted after WEBHOOK_RETENTION_DAYS.';
COMMENT ON COLUMN app.webhook_receipts.event_key IS 'Event id: hash of type, resource and date.';
GRANT SELECT, INSERT, DELETE ON app.webhook_receipts TO payments_app;

CREATE TABLE app.outbox (
  id uuid NOT NULL DEFAULT uuidv7(),
  aggregate_id text NOT NULL,
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  headers jsonb NOT NULL,
  -- the clock of the database, at the insert (not at BEGIN): one clock orders the events of a resource
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  published_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  CONSTRAINT pk_outbox PRIMARY KEY (id),
  CONSTRAINT chk_outbox_aggregate_id CHECK (char_length(aggregate_id) BETWEEN 1 AND 128),
  CONSTRAINT chk_outbox_event_type CHECK (event_type ~ '^[A-Z][A-Z0-9_]{2,63}$'),
  CONSTRAINT chk_outbox_attempts CHECK (attempts >= 0)
);
CREATE INDEX ix_outbox_pending ON app.outbox (aggregate_id, created_at, id) WHERE published_at IS NULL;
COMMENT ON TABLE app.outbox IS 'Events to publish on Kafka, written in the transaction of the change they describe (docs/adr/0008-webhook-outbox.md). Published rows are deleted after WEBHOOK_RETENTION_DAYS.';
COMMENT ON COLUMN app.outbox.aggregate_id IS 'Resource id, and Kafka key: events of one resource are published in order.';
COMMENT ON COLUMN app.outbox.payload IS 'Kafka message (contracts/events/payment-event.schema.json).';
COMMENT ON COLUMN app.outbox.headers IS 'Kafka headers, with x-request-id.';
COMMENT ON COLUMN app.outbox.published_at IS 'NULL until Kafka has acknowledged the message.';
COMMENT ON COLUMN app.outbox.attempts IS 'Failed publications. The least failed go first, so a refused message cannot block the others.';
COMMENT ON INDEX app.ix_outbox_pending IS 'Serves the relay: oldest pending event of each resource, and the backlog figures (postgres-outbox.ts).';
GRANT SELECT, INSERT, UPDATE, DELETE ON app.outbox TO payments_app;

-- Down Migration
DROP TABLE app.outbox;
DROP TABLE app.webhook_receipts;
