-- Up Migration
CREATE INDEX ix_refunds_unsettled ON app.refunds (created_at, id) WHERE status = 'CREATED';
COMMENT ON INDEX app.ix_refunds_unsettled IS 'Reconciliation: refunds still without a result, oldest first (ADR 0015).';

-- Down Migration
DROP INDEX app.ix_refunds_unsettled;
