-- Up Migration
CREATE TABLE app.refunds (
  id text NOT NULL,
  payin_id text NOT NULL,
  amount_cents bigint NOT NULL,
  currency char(3) NOT NULL,
  status text NOT NULL,
  failure_code text,
  provider_refund_id text,
  request_key text NOT NULL,
  requested_by text NOT NULL,
  request_id uuid NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT pk_refunds PRIMARY KEY (id),
  CONSTRAINT fk_refunds_payin_id FOREIGN KEY (payin_id) REFERENCES app.payins (id) ON DELETE RESTRICT,
  CONSTRAINT fk_refunds_requested_by FOREIGN KEY (requested_by) REFERENCES app.accounts (id) ON DELETE RESTRICT,
  CONSTRAINT uq_refunds_request_key UNIQUE (request_key),
  CONSTRAINT uq_refunds_provider_refund_id UNIQUE (provider_refund_id),
  CONSTRAINT chk_refunds_id CHECK (id ~ '^ref_[a-z0-9]{12}$'),
  CONSTRAINT chk_refunds_amount_cents CHECK (amount_cents BETWEEN 1 AND 1000000),
  CONSTRAINT chk_refunds_currency CHECK (currency IN ('EUR', 'USD', 'GBP')),
  CONSTRAINT chk_refunds_status CHECK (status IN ('CREATED', 'SUCCEEDED', 'FAILED')),
  CONSTRAINT chk_refunds_failure_code CHECK (failure_code IS NULL OR (status = 'FAILED' AND failure_code ~ '^[0-9]{6}$')),
  CONSTRAINT chk_refunds_provider_refund_id CHECK (provider_refund_id <> '' AND (status <> 'SUCCEEDED' OR provider_refund_id IS NOT NULL)),
  CONSTRAINT chk_refunds_request_key CHECK (request_key ~ '^[A-Za-z0-9_-]{16,64}$'),
  CONSTRAINT chk_refunds_updated_at CHECK (updated_at >= created_at)
);
CREATE INDEX ix_refunds_payin_id ON app.refunds (payin_id, created_at, id);
COMMENT ON TABLE app.refunds IS 'Refunds, stored before Mangopay is asked (ADR 0015). Never deleted: who gave what back, and when.';
COMMENT ON COLUMN app.refunds.amount_cents IS 'Integer cents. The sum of the refunds of a pay-in that are not FAILED never exceeds the pay-in: checked under a lock on the pay-in.';
COMMENT ON COLUMN app.refunds.status IS 'CREATED = result unknown: its amount stays reserved.';
COMMENT ON COLUMN app.refunds.provider_refund_id IS 'Mangopay refund id. NULL as long as Mangopay has not answered, or when it has refused the request.';
COMMENT ON COLUMN app.refunds.request_key IS 'Idempotency-Key of the admin request. Unique for ever: the same request never makes a second refund.';
COMMENT ON COLUMN app.refunds.requested_by IS 'The admin who asked for it.';
COMMENT ON COLUMN app.refunds.request_id IS 'X-Request-Id of the admin request.';
COMMENT ON INDEX app.ix_refunds_payin_id IS 'The refunds of a pay-in: what is left of it, its detail, its refunded amount.';
-- amount, pay-in and author never change, no row is ever deleted
GRANT SELECT, INSERT ON app.refunds TO payments_app;
GRANT UPDATE (status, failure_code, provider_refund_id, updated_at) ON app.refunds TO payments_app;

-- Down Migration
DROP TABLE app.refunds;
