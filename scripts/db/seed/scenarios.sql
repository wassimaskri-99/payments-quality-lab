-- The payments both databases are filled from: what clients really do on a Mangopay card page, one line each.
-- Behaviours and result codes: docs/data/seed.md (official sources). Fixed ids and dates: running the seed twice
-- changes nothing. Names are fake and every address is on example.com (RFC 2606).
CREATE TEMP TABLE seed_payin ON COMMIT DROP AS
SELECT n, payer, cents, currency::char(3) AS currency, final, code, started, settled_after, notified_after,
       'pay_seed' || lpad(n::text, 8, '0') AS payin_id,
       'usr_seed' || lpad(payer::text, 8, '0') AS payer_id,
       'payin_m_01JSEED' || lpad(n::text, 19, '0') AS provider_payin_id
FROM (VALUES
  --  n  payer cents   cur    final        code      started                                 settled       notified after its event
  ( 1, 1,    2500, 'EUR', 'SUCCEEDED', NULL,     timestamptz '2026-12-15 09:12:04+00', interval '48 s',  interval '1 s'),  -- 3DS frictionless
  ( 2, 1,    4990, 'EUR', 'SUCCEEDED', NULL,     timestamptz '2026-12-15 18:40:31+00', interval '95 s',  interval '1 s'),  -- 3DS challenge, slower
  ( 3, 2,   12000, 'EUR', 'FAILED',    '101101', timestamptz '2026-12-16 11:02:10+00', interval '62 s',  interval '2 s'),  -- refused by the bank
  ( 4, 2,   12000, 'EUR', 'SUCCEEDED', NULL,     timestamptz '2026-12-16 11:06:45+00', interval '70 s',  interval '1 s'),  -- same basket, another card
  ( 5, 3,     999, 'GBP', 'FAILED',    '101002', timestamptz '2026-12-16 20:15:00+00', interval '25 s',  interval '1 s'),  -- cancelled on the page
  ( 6, 3,     999, 'GBP', 'FAILED',    '101109', timestamptz '2026-12-16 20:17:30+00', interval '15 min', interval '1 s'), -- page left open: session over
  ( 7, 4,   35000, 'EUR', 'FAILED',    '101301', timestamptz '2026-12-17 08:30:12+00', interval '130 s', interval '1 s'),  -- 3DS failed
  ( 8, 5,       1, 'EUR', 'SUCCEEDED', NULL,     timestamptz '2026-12-17 12:00:00+00', interval '40 s',  interval '1 s'),  -- smallest amount
  ( 9, 6, 1000000, 'EUR', 'SUCCEEDED', NULL,     timestamptz '2026-12-17 14:21:09+00', interval '110 s', interval '1 s'),  -- largest amount
  (10, 6,    7550, 'USD', 'SUCCEEDED', NULL,     timestamptz '2026-12-18 03:05:55+00', interval '51 s',  interval '10 min'), -- our API was down: first retry
  (11, 7,    1500, 'EUR', 'SUCCEEDED', NULL,     timestamptz '2026-12-18 09:00:00+00', interval '45 s',  interval '1 s'),  -- success notified twice (dates differ)
  (12, 8,    6400, 'EUR', NULL,        NULL,     timestamptz '2026-12-18 16:45:00+00', NULL,             interval '1 s')   -- still on the payment page
) AS v (n, payer, cents, currency, final, code, started, settled_after, notified_after);

-- The notifications Mangopay sent: creation, then the result. `again` = one more event for the same result.
CREATE TEMP TABLE seed_event ON COMMIT DROP AS
SELECT e.*, 'evt_' || left(encode(sha256(convert_to(e.type || '|' || e.resource_id || '|' || extract(epoch FROM e.occurred_at)::bigint, 'UTF8')), 'hex'), 24) AS event_id,
       md5(e.type || e.payin_id || e.occurred_at::text)::uuid AS request_id
FROM (
  SELECT payin_id, provider_payin_id AS resource_id, 'PAYIN_NORMAL_CREATED' AS type, 'CREATED' AS status,
         started AS occurred_at, started + interval '1 s' AS received_at, false AS again, cents, currency
  FROM seed_payin
  UNION ALL
  SELECT payin_id, provider_payin_id, 'PAYIN_NORMAL_' || final, final,
         started + settled_after, started + settled_after + notified_after, false, cents, currency
  FROM seed_payin WHERE final IS NOT NULL
  UNION ALL
  SELECT payin_id, provider_payin_id, 'PAYIN_NORMAL_' || final, final,
         started + settled_after + interval '3 s', started + settled_after + interval '4 s', true, cents, currency
  FROM seed_payin WHERE n = 11
) AS e;

-- Money given back: a part of pay-in 2, asked by an admin three days later. Mangopay answers at once that it is done.
CREATE TEMP TABLE seed_refund ON COMMIT DROP AS
SELECT *, 'evt_' || left(encode(sha256(convert_to('read|PAYIN_REFUND_SUCCEEDED|' || provider_refund_id, 'UTF8')), 'hex'), 24) AS event_id,
       md5('refund' || refund_id)::uuid AS request_id
FROM (
  SELECT 'ref_seed00000001' AS refund_id, payin_id, 'refund_m_01JSEED0000000000000000001' AS provider_refund_id, 1990 AS cents, currency,
         timestamptz '2026-12-18 10:30:00+00' AS asked, timestamptz '2026-12-18 10:30:00.8+00' AS done
  FROM seed_payin WHERE n = 2
) AS r;
