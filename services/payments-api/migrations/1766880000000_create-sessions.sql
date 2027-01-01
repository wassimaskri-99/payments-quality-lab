-- Up Migration
ALTER TABLE app.accounts
  ADD COLUMN disabled_at timestamptz,
  ADD CONSTRAINT chk_accounts_disabled_at CHECK (disabled_at IS NULL OR role = 'admin');
COMMENT ON COLUMN app.accounts.disabled_at IS 'Since when this admin is no longer in ADMIN_ACCOUNTS. NULL = can sign in.';
-- the e-mail, the role and the payer of an account never change
GRANT UPDATE (password_hash, disabled_at) ON app.accounts TO payments_app;

CREATE TABLE app.sessions (
  token_hash text NOT NULL,
  account_id text NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  CONSTRAINT pk_sessions PRIMARY KEY (token_hash),
  CONSTRAINT fk_sessions_account_id FOREIGN KEY (account_id) REFERENCES app.accounts (id) ON DELETE RESTRICT,
  CONSTRAINT chk_sessions_token_hash CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  CONSTRAINT chk_sessions_expires_at CHECK (expires_at > created_at)
);
COMMENT ON TABLE app.sessions IS 'Open sessions (ADR 0014). Deleted by the sign-out, or by the purge after expires_at.';
COMMENT ON COLUMN app.sessions.token_hash IS 'SHA-256 of the token of the cookie. The token itself is stored nowhere.';
COMMENT ON COLUMN app.sessions.expires_at IS 'Fixed when the session opens (SESSION_TTL_MINUTES), never prolonged.';
GRANT SELECT, INSERT, DELETE ON app.sessions TO payments_app;

CREATE TABLE app.login_attempts (
  email_hash text NOT NULL,
  attempts integer NOT NULL,
  expires_at timestamptz NOT NULL,
  CONSTRAINT pk_login_attempts PRIMARY KEY (email_hash),
  CONSTRAINT chk_login_attempts_email_hash CHECK (email_hash ~ '^[a-f0-9]{64}$'),
  CONSTRAINT chk_login_attempts_attempts CHECK (attempts > 0)
);
COMMENT ON TABLE app.login_attempts IS 'Attempts to sign in for each e-mail, known or not, during 15 minutes. Deleted by a success or by the purge.';
COMMENT ON COLUMN app.login_attempts.email_hash IS 'SHA-256 of the e-mail in lower case: a known e-mail can be checked, so it is personal data.';
COMMENT ON COLUMN app.login_attempts.expires_at IS 'End of the window that started with the first attempt.';
GRANT SELECT, INSERT, UPDATE, DELETE ON app.login_attempts TO payments_app;

-- Down Migration
DROP TABLE app.login_attempts;
DROP TABLE app.sessions;
REVOKE UPDATE (password_hash, disabled_at) ON app.accounts FROM payments_app;
ALTER TABLE app.accounts DROP COLUMN disabled_at;
