-- Up Migration
CREATE TABLE app.payins (
  id text NOT NULL,
  payer_id text NOT NULL,
  provider_payin_id text NOT NULL,
  amount_cents bigint NOT NULL,
  currency char(3) NOT NULL,
  status text NOT NULL,
  failure_code text,
  return_url text NOT NULL,
  redirect_url text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT pk_payins PRIMARY KEY (id),
  CONSTRAINT fk_payins_payer_id FOREIGN KEY (payer_id) REFERENCES app.payers (id) ON DELETE RESTRICT,
  CONSTRAINT uq_payins_provider_payin_id UNIQUE (provider_payin_id),
  CONSTRAINT chk_payins_id CHECK (id ~ '^pay_[a-z0-9]{12}$'),
  CONSTRAINT chk_payins_provider_payin_id CHECK (provider_payin_id <> ''),
  CONSTRAINT chk_payins_amount_cents CHECK (amount_cents BETWEEN 1 AND 1000000),
  CONSTRAINT chk_payins_currency CHECK (currency IN ('EUR', 'USD', 'GBP')),
  CONSTRAINT chk_payins_status CHECK (status IN ('CREATED', 'SUCCEEDED', 'FAILED')),
  CONSTRAINT chk_payins_failure_code CHECK (failure_code IS NULL OR (status = 'FAILED' AND failure_code ~ '^[0-9]{6}$')),
  CONSTRAINT chk_payins_return_url CHECK (return_url ~ '^https?://' AND char_length(return_url) <= 2048),
  CONSTRAINT chk_payins_redirect_url CHECK (redirect_url ~ '^https?://'),
  CONSTRAINT chk_payins_updated_at CHECK (updated_at >= created_at)
);
COMMENT ON TABLE app.payins IS 'Card pay-ins created at Mangopay, with their current status. Served by the API from PQL-07.';
COMMENT ON COLUMN app.payins.id IS 'Public id of the API (pay_ + 12 characters).';
COMMENT ON COLUMN app.payins.provider_payin_id IS 'Mangopay pay-in id. Unique: a retry after a crash finds the pay-in already stored.';
COMMENT ON COLUMN app.payins.amount_cents IS 'Integer cents, never a float.';
COMMENT ON COLUMN app.payins.failure_code IS 'Mangopay ResultCode. NULL unless the status is FAILED.';
COMMENT ON COLUMN app.payins.return_url IS 'Where Mangopay sends the payer back.';
COMMENT ON COLUMN app.payins.redirect_url IS 'Mangopay page where the payer enters the card.';
GRANT SELECT, INSERT, UPDATE ON app.payins TO payments_app;

CREATE TABLE app.payin_status_history (
  id bigint GENERATED ALWAYS AS IDENTITY,
  payin_id text NOT NULL,
  from_status text,
  to_status text NOT NULL,
  request_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL,
  CONSTRAINT pk_payin_status_history PRIMARY KEY (id),
  CONSTRAINT fk_payin_status_history_payin_id FOREIGN KEY (payin_id) REFERENCES app.payins (id) ON DELETE RESTRICT,
  -- the transitions of the domain (domain/payin/payin.ts)
  CONSTRAINT chk_payin_status_history_transition CHECK (
    (from_status IS NULL AND to_status = 'CREATED')
    OR (from_status IS NOT NULL AND from_status = 'CREATED' AND to_status IN ('SUCCEEDED', 'FAILED'))
  ),
  -- one creation and one final status: a pay-in can never be both SUCCEEDED and FAILED
  CONSTRAINT uq_payin_status_history_payin_id_from_status UNIQUE NULLS NOT DISTINCT (payin_id, from_status)
);
COMMENT ON TABLE app.payin_status_history IS 'Every status change of a pay-in. Append-only: the app role can neither update nor delete.';
COMMENT ON COLUMN app.payin_status_history.from_status IS 'NULL for the creation.';
COMMENT ON COLUMN app.payin_status_history.request_id IS 'X-Request-Id of the request that caused the change.';
GRANT SELECT, INSERT ON app.payin_status_history TO payments_app;
REVOKE UPDATE, DELETE, TRUNCATE ON app.payin_status_history FROM payments_app;

-- Down Migration
DROP TABLE app.payin_status_history;
DROP TABLE app.payins;
