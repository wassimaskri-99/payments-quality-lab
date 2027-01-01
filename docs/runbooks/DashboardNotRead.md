# DashboardNotRead — les alertes du tableau de bord ne sont plus calculées

## Ce que voit l'utilisateur

Rien. Mais `dashboard_alerts` et `reconciliation_gap` gardent une vieille valeur : un problème d'argent ne réveillerait personne.

## Confirmer

```bash
docker compose exec payments-api wget -qO- http://127.0.0.1:9464/metrics | grep -E 'dashboard_read_timestamp_seconds'
docker compose logs --since 1h payments-api | grep -E 'dashboard not read for the metrics'
```

## Réparer

L'étiquette `instance` dit quelle API. Une seule est touchée : la redémarrer suffit souvent. Toutes : la base.

Le champ `reason` donne la cause, presque toujours PostgreSQL : arrêté, pas migré (`npm run db:migrate`), ou une lecture plus longue que `DB_QUERY_TIMEOUT_MS`. Dans ce dernier cas, ouvrir un ticket : la somme de tous les paiements est devenue trop longue.

## Vérifier

La date avance de nouveau chaque minute. Lire `/admin` : une alerte a pu se lever pendant le silence.
