# LedgerGapLasting — l'écart avec le ledger ne revient jamais à 0

## Ce que voit l'utilisateur

Rien. L'admin non plus : tant que des paiements se suivent, un écart plus petit que les 5 dernières minutes de paiements ne lève pas
`LEDGER_GAP` à l'écran. Ici, l'écart est resté du même signe pendant plus de 30 minutes : une écriture est probablement perdue.

## Confirmer

```bash
docker compose exec payments-api wget -qO- http://127.0.0.1:9464/metrics | grep -E 'reconciliation_gap|dashboard_read_timestamp_seconds'
```

Relire plusieurs fois, à une minute d'intervalle. La plus petite valeur est proche du montant perdu. Date de lecture ancienne : la valeur
est périmée, voir [DashboardNotRead](DashboardNotRead.md).

## Réparer

Le même chemin que [LEDGER_GAP](LEDGER_GAP.md). Chercher d'abord un message refusé de ce montant ([DeadLetters](DeadLetters.md)).

Aucune perte, et plus d'un résultat par seconde en continu : il y a toujours un événement en route, et l'écart n'a plus le temps de passer
par 0. La règle n'est plus adaptée à ce trafic ([slo.md](../quality/slo.md#limites-connues)).

## Vérifier

`reconciliation_gap` repasse par 0. L'alerte s'éteint aussitôt.
