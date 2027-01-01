# LEDGER_GAP — le ledger et les paiements ne sont pas d'accord

## Ce que voit l'utilisateur

Rien. Mais la comptabilité est fausse : un paiement ou un remboursement manque dans le ledger, ou y est en trop.

## Confirmer

```bash
docker compose exec payments-api wget -qO- http://127.0.0.1:9464/metrics | grep -E 'reconciliation_gap|outbox_(pending|oldest)'
docker compose exec ledger-worker wget -qO- http://127.0.0.1:9464/metrics | grep -E 'dlq_messages_total|ledger_entries_total'
docker compose exec postgres psql -U postgres -d ledger -c "SELECT payin_id, refund_id, direction, amount_cents, currency, recorded_at FROM app.ledger_entries ORDER BY recorded_at DESC LIMIT 20"
```

Écart positif : il manque un crédit. Écart négatif : il manque un débit, ou l'API a perdu des paiements (restauration, redémarrage en `memory`).

`LEDGER_GAP` éteint ne prouve pas que tout est juste quand des paiements se suivent : voir [LedgerGapLasting](LedgerGapLasting.md).

## Réparer

Suivre le chemin, dans cet ordre :

1. `outbox_pending` monte : [OutboxStuck](OutboxStuck.md).
2. `dlq_messages_total` n'est pas à 0 : [DeadLetters](DeadLetters.md).
3. Le worker ne tourne pas : [TargetDown](TargetDown.md).
4. Base `ledger` restaurée : faire relire le topic ([backup.md](../data/backup.md)).

Jamais d'écriture à la main dans le ledger. Il est en ajout seul, et PostgreSQL refuse une écriture déséquilibrée.

## Vérifier

`reconciliation_gap` revient à 0 dans chaque devise en une minute.
