-- Up Migration
CREATE TABLE app.idempotency_keys (
  key text NOT NULL,
  request_fingerprint text NOT NULL,
  status text NOT NULL,
  response_status smallint,
  response_body jsonb,
  locked_until timestamptz,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  CONSTRAINT pk_idempotency_keys PRIMARY KEY (key),
  CONSTRAINT chk_idempotency_keys_key CHECK (key ~ '^[A-Za-z0-9_-]{16,64}$'),
  CONSTRAINT chk_idempotency_keys_request_fingerprint CHECK (request_fingerprint ~ '^[a-f0-9]{64}$'),
  CONSTRAINT chk_idempotency_keys_status CHECK (status IN ('in_progress', 'completed')),
  CONSTRAINT chk_idempotency_keys_response_status CHECK (response_status BETWEEN 200 AND 599),
  CONSTRAINT chk_idempotency_keys_expires_at CHECK (expires_at > created_at),
  CONSTRAINT chk_idempotency_keys_state CHECK (
    (status = 'in_progress' AND num_nonnulls(locked_until) = 1 AND num_nonnulls(response_status, response_body) = 0)
    OR (status = 'completed' AND num_nonnulls(locked_until) = 0 AND num_nonnulls(response_status, response_body) = 2)
  )
);
CREATE INDEX ix_idempotency_keys_expires_at ON app.idempotency_keys (expires_at);
COMMENT ON TABLE app.idempotency_keys IS 'One row per Idempotency-Key: a reservation while the first request runs, then its response. Deleted after expires_at.';
COMMENT ON COLUMN app.idempotency_keys.key IS 'Idempotency-Key header sent by the client (pattern of the contract).';
COMMENT ON COLUMN app.idempotency_keys.request_fingerprint IS 'SHA-256 of the request content: same key with another body is refused (422).';
COMMENT ON COLUMN app.idempotency_keys.status IS 'in_progress = reserved by a running request; completed = response stored.';
COMMENT ON COLUMN app.idempotency_keys.response_status IS 'HTTP status replayed. NULL while in progress.';
COMMENT ON COLUMN app.idempotency_keys.response_body IS 'Response replayed. Personal data (name, email) for POST /users. NULL while in progress.';
COMMENT ON COLUMN app.idempotency_keys.locked_until IS 'End of the lease of the running request: after that another request may take over. NULL once completed.';
COMMENT ON COLUMN app.idempotency_keys.expires_at IS 'End of life of the row (IDEMPOTENCY_TTL_HOURS).';
COMMENT ON INDEX app.ix_idempotency_keys_expires_at IS 'Serves the purge: DELETE ... WHERE expires_at <= now (postgres-idempotency-records.ts).';
GRANT SELECT, INSERT, UPDATE, DELETE ON app.idempotency_keys TO payments_app;

-- Down Migration
DROP TABLE app.idempotency_keys;
