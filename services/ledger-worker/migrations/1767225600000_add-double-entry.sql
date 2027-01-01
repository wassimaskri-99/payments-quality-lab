-- Up Migration
CREATE TABLE app.ledger_postings (
  entry_id bigint NOT NULL,
  account text NOT NULL,
  direction text NOT NULL,
  amount_cents bigint NOT NULL,
  currency char(3) NOT NULL,
  CONSTRAINT pk_ledger_postings PRIMARY KEY (entry_id, account),
  CONSTRAINT fk_ledger_postings_entry_id FOREIGN KEY (entry_id) REFERENCES app.ledger_entries (id) ON DELETE RESTRICT,
  CONSTRAINT chk_ledger_postings_account CHECK (account IN ('mangopay_clearing', 'beneficiary_payable')),
  CONSTRAINT chk_ledger_postings_direction CHECK (direction IN ('credit', 'debit')),
  CONSTRAINT chk_ledger_postings_amount_cents CHECK (amount_cents > 0),
  CONSTRAINT chk_ledger_postings_currency CHECK (currency IN ('EUR', 'USD', 'GBP'))
);
COMMENT ON TABLE app.ledger_postings IS 'Double entry: the postings of each row of ledger_entries, debits = credits. Append-only.';
COMMENT ON COLUMN app.ledger_postings.account IS 'mangopay_clearing: asset, money held by Mangopay. beneficiary_payable: liability, money owed to the beneficiary.';
COMMENT ON COLUMN app.ledger_postings.amount_cents IS 'Integer cents, always positive: the direction gives the sign.';

-- Runs at the commit, when the entry and all its postings are there. An entry that no longer exists has nothing to check.
CREATE FUNCTION app.check_ledger_entry_balanced() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  touched bigint[];
  refused bigint;
BEGIN
  IF TG_TABLE_NAME = 'ledger_entries' THEN
    touched := ARRAY[NEW.id];
  ELSE
    touched := ARRAY[NEW.entry_id, OLD.entry_id];
  END IF;
  SELECT e.id INTO refused
  FROM app.ledger_entries e LEFT JOIN app.ledger_postings p ON p.entry_id = e.id
  WHERE e.id = ANY (touched)
  GROUP BY e.id
  HAVING count(p.entry_id) < 2
    OR sum(p.amount_cents) FILTER (WHERE p.direction = 'debit') IS DISTINCT FROM e.amount_cents
    OR sum(p.amount_cents) FILTER (WHERE p.direction = 'credit') IS DISTINCT FROM e.amount_cents
    OR bool_or(p.currency <> e.currency)
    OR bool_or((p.account = 'beneficiary_payable') <> (p.direction = e.direction));
  IF FOUND THEN
    RAISE EXCEPTION 'the postings of ledger entry % are missing or not balanced', refused
      USING ERRCODE = 'check_violation', SCHEMA = TG_TABLE_SCHEMA, TABLE = TG_TABLE_NAME, CONSTRAINT = TG_NAME;
  END IF;
  RETURN NULL;
END
$$;
COMMENT ON FUNCTION app.check_ledger_entry_balanced IS 'Each entry has two postings at least, debits = credits = its amount, in its currency, the beneficiary in its direction.';
REVOKE ALL ON FUNCTION app.check_ledger_entry_balanced FROM PUBLIC;

CREATE CONSTRAINT TRIGGER chk_ledger_entries_balanced AFTER INSERT OR UPDATE ON app.ledger_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_ledger_entry_balanced();
CREATE CONSTRAINT TRIGGER chk_ledger_postings_balanced AFTER INSERT OR UPDATE OR DELETE ON app.ledger_postings
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_ledger_entry_balanced();

-- The entries already there. The table is locked since its foreign key: none can arrive in between.
INSERT INTO app.ledger_postings (entry_id, account, direction, amount_cents, currency)
SELECT id, 'mangopay_clearing', CASE direction WHEN 'credit' THEN 'debit' ELSE 'credit' END, amount_cents, currency FROM app.ledger_entries
UNION ALL
SELECT id, 'beneficiary_payable', direction, amount_cents, currency FROM app.ledger_entries;
-- Checked now: a table with pending checks cannot be altered, and the next migrations run in the same transaction.
SET CONSTRAINTS app.chk_ledger_postings_balanced IMMEDIATE;
SET CONSTRAINTS app.chk_ledger_postings_balanced DEFERRED;

GRANT SELECT, INSERT ON app.ledger_postings TO ledger_app;
REVOKE UPDATE, DELETE, TRUNCATE ON app.ledger_postings FROM ledger_app;

-- Down Migration
DROP TRIGGER chk_ledger_entries_balanced ON app.ledger_entries;
DROP TABLE app.ledger_postings;
DROP FUNCTION app.check_ledger_entry_balanced();
