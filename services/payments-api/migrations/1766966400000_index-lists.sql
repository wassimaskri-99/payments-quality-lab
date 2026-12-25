-- Up Migration
CREATE INDEX ix_payins_payer_id_created_at ON app.payins (payer_id, created_at, id);
COMMENT ON INDEX app.ix_payins_payer_id_created_at IS 'Serves GET /payins and GET /admin/payins?payerId=: the newest pay-ins of a payer, page by page.';
CREATE INDEX ix_payins_created_at ON app.payins (created_at, id);
COMMENT ON INDEX app.ix_payins_created_at IS 'Serves GET /admin/payins: the newest pay-ins, page by page.';
CREATE INDEX ix_payers_created_at ON app.payers (created_at, id);
COMMENT ON INDEX app.ix_payers_created_at IS 'Serves GET /admin/payers: the newest payers, page by page.';

-- Down Migration
DROP INDEX app.ix_payers_created_at;
DROP INDEX app.ix_payins_created_at;
DROP INDEX app.ix_payins_payer_id_created_at;
