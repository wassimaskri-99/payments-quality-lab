-- Up Migration
CREATE INDEX ix_payins_unsettled ON app.payins (created_at, id) WHERE status = 'CREATED';
COMMENT ON INDEX app.ix_payins_unsettled IS 'Reconciliation: pay-ins still without a result, oldest first (docs/adr/0013-payin-reconciliation.md).';

CREATE INDEX ix_webhook_receipts_resource_id ON app.webhook_receipts (resource_id);
COMMENT ON INDEX app.ix_webhook_receipts_resource_id IS 'New pay-in: was its result notified before it was stored?';

-- Down Migration
DROP INDEX app.ix_webhook_receipts_resource_id;
DROP INDEX app.ix_payins_unsettled;
