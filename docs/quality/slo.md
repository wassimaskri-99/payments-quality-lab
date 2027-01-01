# SLO : ce que le service promet, et comment on le mesure

Quatre promesses, sur 30 jours glissants. Mesurées avec les métriques du [catalogue](kpi-catalogue.md), calculées et surveillées par
`infra/monitoring/alerts.yml`. Décision : [ADR 0018](../adr/0018-metrics-and-slo.md).

| SLO | Ce qui est compté | Objectif | Budget d'erreur |
|---|---|---|---|
| 1. Disponibilité | part des requêtes des clients sans `5xx` : `http_request_duration_seconds_count` | 99,5 % | 0,5 % : 5 requêtes sur 1 000, ou 3 h 36 de panne totale |
| 2. Latence du paiement | part des `POST /payins` réussis en moins de 2,5 s, parmi les réussis et les abandonnés : `http_request_duration_seconds_bucket` | 95 % | 5 % |
| 3. Délai jusqu'au ledger | part des écritures enregistrées moins de 60 s après que l'API connaît le résultat : `ledger_delay_seconds_bucket` | 99 % | 1 % |
| 4. Argent juste | le ledger et les paiements sont d'accord au centime : `dashboard_alerts{alert="LEDGER_GAP"}` et `reconciliation_gap` | toujours | **aucun** |

## Ce qui n'est pas compté, et pourquoi

- **SLO 1** : `/health`, `/ready` et les adresses inconnues ne sont pas des clients. `/hooks/mangopay` non plus : n'importe qui peut
  l'appeler et provoquer des `502`. Il a son alerte, [WebhookFailing](../runbooks/WebhookFailing.md). Les pannes de Mangopay **sont** comptées :
  le payeur les voit.
- **SLO 2** : Mangopay est appelé pendant la requête. Un délai de 3 s dépassé, puis une reprise, c'est une requête lente. Un payeur qui
  part avant la réponse (`aborted`) est un échec, même s'il est parti vite : on ne sait pas ce qu'il aurait attendu. Un refus (`4xx`, `5xx`)
  n'est pas une lenteur : il n'est pas compté ici.
- **SLO 3** : commence quand l'API connaît le résultat, par une notification ou par sa propre lecture. Le temps que Mangopay met à
  notifier n'y est pas : [NOTIFICATIONS_MISSING](../runbooks/NOTIFICATIONS_MISSING.md) le surveille. Un worker arrêté n'enregistre rien,
  donc ne mesure rien : c'est le SLO 4 qui le voit.
- **SLO 4** : un centime perdu n'a pas de budget. Deux règles, car une seule ne suffit pas :
  - `LEDGER_GAP` : l'écart dépasse ce qui a été réglé dans les 5 dernières minutes. Rapide, mais muette sur une perte plus petite que ce
    montant tant que des paiements se suivent ;
  - [LedgerGapLasting](../runbooks/LedgerGapLasting.md) : l'écart n'est pas repassé par 0 en 30 minutes. Elle voit cette perte, en 40 minutes.

## Quand on alerte

Vitesse de consommation (*burn rate*) : combien de fois plus vite que permis le budget part. Deux fenêtres à la fois : la longue dit que
c'est important, la courte que c'est encore en cours ([SRE workbook, chapitre 5](https://sre.google/workbook/alerting-on-slos/)).

| Gravité | Fenêtres | Vitesse | Budget déjà parti | SLO 1 | SLO 2 | SLO 3 |
|---|---|---|---|---|---|---|
| page | 1 h et 5 min | 14,4 | 2 % | > 7,2 % de `5xx` | > 72 % de lents | > 14,4 % en retard |
| page | 6 h et 30 min | 6 | 5 % | > 3 % | > 30 % | > 6 % |
| ticket | 3 jours et 6 h | 1 | 10 % | > 0,5 % | > 5 % | > 1 % |

**Peu de trafic.** Avec 10 requêtes par heure, un seul échec dépasse tous les seuils. Une page demande donc au moins 20 mesures dans
l'heure ; en dessous, seul le ticket reste. Une panne totale sans trafic se voit par [TargetDown](../runbooks/TargetDown.md).

**Budget épuisé.** Plus de nouvelle fonction avant d'avoir corrigé la cause. Budget intact depuis longtemps : l'objectif peut monter.

## Limites connues

- SLO 4 : deux erreurs qui se compensent (un crédit et un débit perdus, du même montant et de la même devise) ne se voient pas dans une
  somme. Au-delà d'environ un résultat par seconde en continu, l'écart ne repasse plus par 0 et LedgerGapLasting se lève sans perte : il
  faudra alors comparer les paiements un par un, ou jusqu'à une date donnée.
- Ces objectifs viennent des seuils du catalogue et du mode mock, pas d'un trafic réel. À revoir après un mois de vraies mesures.
- Les compteurs repartent de 0 à chaque redémarrage. Prometheus le sait ; une lecture à la main, non.
- La toute première requête d'une route avec un nouveau statut ne compte pas dans un taux : sa série n'existait pas avant elle.
- La syntaxe des règles a été lue par un analyseur PromQL une fois, à l'écriture. `promtool` n'est pas dans la CI.
