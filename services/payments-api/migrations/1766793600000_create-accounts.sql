-- Up Migration
CREATE TABLE app.accounts (
  id text NOT NULL,
  email text NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL,
  payer_id text,
  created_at timestamptz NOT NULL,
  CONSTRAINT pk_accounts PRIMARY KEY (id),
  CONSTRAINT uq_accounts_email UNIQUE (email),
  CONSTRAINT uq_accounts_payer_id UNIQUE (payer_id),
  CONSTRAINT fk_accounts_payer_id FOREIGN KEY (payer_id) REFERENCES app.payers (id) ON DELETE RESTRICT,
  CONSTRAINT chk_accounts_id CHECK (id ~ '^acc_[a-z0-9]{12}$'),
  -- no BETWEEN inside an AND: PostgreSQL would write it otherwise after a restore
  -- lower() of PostgreSQL and of JavaScript differ outside A-Z: only these letters are checked
  CONSTRAINT chk_accounts_email CHECK (char_length(email) >= 3 AND char_length(email) <= 254 AND email !~ '[A-Z]'),
  CONSTRAINT chk_accounts_password_hash CHECK (password_hash ~ '^scrypt:[0-9]+:[0-9]+:[0-9]+:[A-Za-z0-9_-]{22}:[A-Za-z0-9_-]{43}$'),
  CONSTRAINT chk_accounts_role CHECK (role IN ('user', 'admin')),
  CONSTRAINT chk_accounts_role_payer_id CHECK ((role = 'user') = (payer_id IS NOT NULL))
);
COMMENT ON TABLE app.accounts IS 'Who can sign in (ADR 0014). Contains personal data (docs/data/personal-data.md).';
COMMENT ON COLUMN app.accounts.id IS 'Public id of the API (acc_ + 12 characters).';
COMMENT ON COLUMN app.accounts.email IS 'Personal data, in lower case. Never written to logs, metrics, traces or error messages.';
COMMENT ON COLUMN app.accounts.password_hash IS 'scrypt:N:r:p:salt:hash. Never the password, nor a fast hash of it. Never written to logs.';
COMMENT ON COLUMN app.accounts.payer_id IS 'The payer of a user. NULL for an admin.';
GRANT SELECT, INSERT ON app.accounts TO payments_app;

-- Down Migration
DROP TABLE app.accounts;
