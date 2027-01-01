-- Database ledger: every published event once, and one credit for each pay-in that succeeded.
WITH published AS (
  SELECT *, (get_byte(sha256(convert_to(resource_id, 'UTF8')), 0) % 3) AS partition
  FROM seed_event WHERE payin_id NOT IN (SELECT payin_id FROM seed_payin WHERE final IS NULL)
)
INSERT INTO app.processed_events (event_id, type, resource_id, occurred_at, partition, "offset", processed_at)
SELECT event_id, type, resource_id, occurred_at, partition,
       row_number() OVER (PARTITION BY partition ORDER BY received_at) - 1, received_at + interval '300 ms'
FROM published ORDER BY received_at
ON CONFLICT DO NOTHING;

-- `again`: the second success of a pay-in is stored above, but never credited (uq_ledger_entries_payin_credit)
INSERT INTO app.ledger_entries (event_id, payin_id, amount_cents, currency, direction, recorded_at)
SELECT event_id, payin_id, cents, currency, 'credit', received_at + interval '300 ms'
FROM seed_event WHERE status = 'SUCCEEDED' AND NOT again ORDER BY received_at
ON CONFLICT DO NOTHING;

INSERT INTO app.processed_events (event_id, type, resource_id, occurred_at, partition, "offset", processed_at)
SELECT event_id, 'PAYIN_REFUND_SUCCEEDED', provider_refund_id, done, 0, 1000, done + interval '300 ms' FROM seed_refund
ON CONFLICT DO NOTHING;

INSERT INTO app.ledger_entries (event_id, payin_id, refund_id, amount_cents, currency, direction, recorded_at)
SELECT event_id, payin_id, refund_id, cents, currency, 'debit', done + interval '300 ms' FROM seed_refund
ON CONFLICT DO NOTHING;

-- Double entry, as postingsOf() of the worker does: checked at the commit (chk_ledger_entries_balanced)
INSERT INTO app.ledger_postings (entry_id, account, direction, amount_cents, currency)
SELECT id, account, CASE WHEN account = 'beneficiary_payable' THEN direction WHEN direction = 'credit' THEN 'debit' ELSE 'credit' END,
       amount_cents, currency
FROM app.ledger_entries, unnest(ARRAY['mangopay_clearing', 'beneficiary_payable']) AS account
ON CONFLICT DO NOTHING;
