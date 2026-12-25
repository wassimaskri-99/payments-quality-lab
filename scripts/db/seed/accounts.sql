-- Accounts, database payments. seed.sh gives the hash of DEMO_PASSWORD in the setting seed.demo_hash; empty = no account for
-- the payers. The account of the admin only signs the refund below: disabled, and no password gives its hash. Real admins come
-- from ADMIN_ACCOUNTS.
INSERT INTO app.accounts (id, email, password_hash, role, payer_id, created_at, disabled_at)
VALUES ('acc_seedadmin001', 'demo.admin@example.com', 'scrypt:16384:8:5:' || repeat('A', 22) || ':' || repeat('A', 43), 'admin', NULL,
        timestamptz '2026-12-14 09:00:00+00', timestamptz '2026-12-18 18:00:00+00')
ON CONFLICT DO NOTHING;

INSERT INTO app.accounts (id, email, password_hash, role, payer_id, created_at)
SELECT 'acc_' || substr(id, 5), lower(email), current_setting('seed.demo_hash', true), 'user', id, created_at
FROM app.payers
WHERE id LIKE 'usr_seed%' AND coalesce(current_setting('seed.demo_hash', true), '') <> ''
ON CONFLICT DO NOTHING;

INSERT INTO app.refunds (id, payin_id, amount_cents, currency, status, provider_refund_id, request_key, requested_by, request_id,
                         created_at, updated_at)
SELECT refund_id, payin_id, cents, currency, 'SUCCEEDED', provider_refund_id, 'demo-refund-' || refund_id, 'acc_seedadmin001',
       request_id, asked, done
FROM seed_refund
ON CONFLICT DO NOTHING;

INSERT INTO app.outbox (id, aggregate_id, event_type, payload, headers, created_at, published_at, attempts)
SELECT md5('outbox' || event_id)::uuid, provider_refund_id, 'PAYIN_REFUND_SUCCEEDED',
       jsonb_build_object(
         'eventId', event_id, 'type', 'PAYIN_REFUND_SUCCEEDED', 'resourceId', provider_refund_id, 'source', 'mangopay-webhook',
         'occurredAt', to_char(done AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
         'receivedAt', to_char(done AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
         'payin', jsonb_build_object('payinId', payin_id, 'status', 'SUCCEEDED', 'amount',
                                     (SELECT jsonb_build_object('value', p.cents, 'currency', p.currency) FROM seed_payin AS p
                                      WHERE p.payin_id = seed_refund.payin_id)),
         'refund', jsonb_build_object('refundId', refund_id, 'status', 'SUCCEEDED',
                                      'amount', jsonb_build_object('value', cents, 'currency', currency))),
       jsonb_build_object('content-type', 'application/json', 'x-request-id', request_id),
       done, done + interval '200 ms', 0
FROM seed_refund
ON CONFLICT DO NOTHING;
