-- Database payments: payers, their pay-ins, the history of each status, and what the webhook left behind.
INSERT INTO app.payers (id, provider_user_id, first_name, last_name, email, created_at)
SELECT 'usr_seed' || lpad(n::text, 8, '0'), 'user_m_01JSEED' || lpad(n::text, 19, '0'), first_name, last_name, email,
       timestamptz '2026-12-14 10:00:00+00' + n * interval '1 hour'
FROM (VALUES
  (1, 'Alex', 'Smith', 'alex.smith@example.com'),
  (2, 'Zoé-Hélène', 'Lefèvre', 'zoe.lefevre@example.com'),
  (3, 'Seán', 'O''Connor', 'sean.oconnor@example.com'),
  (4, 'Mohamed Ali', 'Ben Salah', 'mohamed.bensalah@example.com'),
  (5, 'Li', 'Ó', 'li@example.com'),
  (6, 'Łukasz', 'Żółć', 'lukasz+payments@example.com'),
  (7, 'وسيم', 'بن علي', 'wassim.benali@example.com'),
  (8, 'Ada', 'van der Berg', 'ada.vanderberg@example.com')
) AS v (n, first_name, last_name, email)
ON CONFLICT DO NOTHING;

INSERT INTO app.payins (id, payer_id, provider_payin_id, amount_cents, currency, status, failure_code, return_url,
                        redirect_url, created_at, updated_at)
SELECT payin_id, payer_id, provider_payin_id, cents, currency, coalesce(final, 'CREATED'), code,
       'http://localhost:5173/payins/return', 'http://127.0.0.1:4010/secure-mode/' || provider_payin_id,
       started, started + coalesce(settled_after + notified_after, interval '0')
FROM seed_payin ORDER BY n
ON CONFLICT DO NOTHING;

INSERT INTO app.payin_status_history (payin_id, from_status, to_status, request_id, occurred_at)
SELECT payin_id, CASE status WHEN 'CREATED' THEN NULL ELSE 'CREATED' END, status, request_id, received_at
FROM seed_event WHERE NOT again ORDER BY received_at
ON CONFLICT DO NOTHING;

INSERT INTO app.webhook_receipts (event_key, event_type, resource_id, received_at)
SELECT event_id, type, resource_id, received_at FROM seed_event
ON CONFLICT DO NOTHING;

-- Everything is published, except the last event: the API stopped before its relay could send it. Start the stack
-- with Kafka and it goes out.
INSERT INTO app.outbox (id, aggregate_id, event_type, payload, headers, created_at, published_at, attempts)
SELECT md5('outbox' || event_id)::uuid, resource_id, type,
       jsonb_build_object(
         'eventId', event_id, 'type', type, 'resourceId', resource_id, 'source', 'mangopay-webhook',
         'occurredAt', to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
         'receivedAt', to_char(received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
         'payin', jsonb_build_object('payinId', payin_id, 'status', status,
                                     'amount', jsonb_build_object('value', cents, 'currency', currency))),
       jsonb_build_object('content-type', 'application/json', 'x-request-id', request_id),
       received_at, CASE WHEN pending THEN NULL ELSE received_at + interval '200 ms' END, 0
FROM (SELECT *, payin_id IN (SELECT payin_id FROM seed_payin WHERE final IS NULL) AS pending FROM seed_event) AS e
ON CONFLICT DO NOTHING;
