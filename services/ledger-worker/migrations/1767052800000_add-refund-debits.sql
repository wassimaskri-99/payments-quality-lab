-- Up Migration
ALTER TABLE app.ledger_entries
  ADD COLUMN refund_id text,
  ADD CONSTRAINT chk_ledger_entries_refund_id CHECK (refund_id ~ '^ref_[a-z0-9]{12}$'),
  ADD CONSTRAINT chk_ledger_entries_direction_refund_id CHECK ((direction = 'debit') = (refund_id IS NOT NULL));
COMMENT ON COLUMN app.ledger_entries.refund_id IS 'Refund of payments-api that this debit pays. NULL for a credit. Logical link, like payin_id.';
CREATE UNIQUE INDEX uq_ledger_entries_refund_debit ON app.ledger_entries (refund_id) WHERE direction = 'debit';
COMMENT ON INDEX app.uq_ledger_entries_refund_debit IS 'A refund is debited once, whatever the number of events that say it succeeded.';

-- Down Migration
DROP INDEX app.uq_ledger_entries_refund_debit;
ALTER TABLE app.ledger_entries DROP COLUMN refund_id;
