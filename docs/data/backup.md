# Sauvegarde et restauration (local)

| Objectif | Cible | Comment |
|---|---|---|
| RPO (perte maximale) | 24 h | Service compose `db-backup` : une sauvegarde au démarrage, puis une par jour |
| RTO (remise en service) | < 15 min | Mesuré par le « restore drill » à chaque CI : quelques secondes sur les données de test |

Pour la production, la cible est différente (PITR, chiffrement) : [ADR 0011](../adr/0011-production-backups.md), non implémenté.

## Ce qui est sauvegardé

- Un fichier par base : `backups/<base>-<date UTC>.dump` (`pg_dump -Fc`, schéma `app`) et son `.sha256`.
- Rétention : 7 quotidiennes, 4 hebdomadaires, et les 5 dernières `-premigrate` (faites avant chaque migration).
- **Non sauvegardés** : les rôles et leurs mots de passe. Ils sont recréés par `infra/postgres/init/` à partir de `.env`.
- `db-backup` n'est « healthy » que si **chaque** base a une sauvegarde de moins de 25 h.
- Les fichiers contiennent des **emails** : lisibles par leur propriétaire seulement, ignorés par git, jamais envoyés
  hors de la machine ([données personnelles](personal-data.md)).

## Sauvegarder

```bash
docker compose --profile db up -d     # PostgreSQL + sauvegarde quotidienne
npm run db:backup                     # tout de suite, les deux bases
```

Sous Linux, si ton utilisateur n'a pas l'id 1000 : `BACKUP_UID=$(id -u) BACKUP_GID=$(id -g)` devant `docker compose`,
et crée le dossier `backups/` avant.

## Restaurer, pas à pas

1. Arrêter l'API, pour que rien ne soit écrit pendant la restauration : `docker compose stop payments-api`.
2. Choisir le fichier : `ls -t backups/payments-*.dump | head`.
3. Base perdue ou volume abîmé : supprimer le volume (`docker compose --profile db down -v`, **efface la base locale**,
   pas `backups/`), puis `docker compose --profile db up -d postgres` (les rôles sont recréés).
4. Restaurer : `npm run db:restore -- payments backups/payments-<date>.dump`.
   - SHA-256 absent ou faux : refus.
   - Base qui contient déjà des tables : refus. `--force` **remplace** son contenu ; faire une sauvegarde avant.
   - Une seule transaction : en cas d'échec, la base reste comme avant.
5. Redémarrer et vérifier : `docker compose --profile db up -d`, puis `curl -f http://127.0.0.1:3000/ready`,
   **et lire un payeur connu** : `curl -f http://127.0.0.1:3000/users/<id>`. `/ready` seul ne suffit pas : il est vert
   aussi en mémoire, si `PERSISTENCE=postgres` manque dans `.env`.

Les écritures faites après la sauvegarde sont perdues. Un payeur créé entre-temps existe encore chez Mangopay ;
l'API ne le connaît plus.

### Cas de la base `ledger`

Même procédure avec `ledger` (arrêter `ledger-worker` à l'étape 1). Les événements reçus après la sauvegarde manquent
dans la base, mais Kafka considère qu'ils sont lus. Avant de redémarrer le worker, faire relire le topic depuis le début :

```bash
docker compose --profile kafka exec redpanda rpk group seek ledger-worker --to start
```

Les événements déjà enregistrés sont ignorés (clé primaire `event_id`). Ceux que Kafka n'a plus (rétention du topic)
sont perdus. Après une restauration de `payments`, les événements encore en attente dans la sauvegarde sont publiés une
seconde fois : le worker les ignore aussi.

## Migration du ledger en partie double

Arrêter `ledger-worker` avant `1767225600000_add-double-entry`, puis démarrer la nouvelle version : l'ancienne n'écrit pas les écritures, ses
messages iraient dans `payments.events.dlq` ([ADR 0017](../adr/0017-double-entry-ledger.md)).

## Migration en échec

`npm run db:migrate` sauvegarde d'abord, puis applique toutes les migrations en attente dans une transaction, pour `payments` puis pour `ledger`.

1. La migration échoue : rien n'est appliqué, corriger le fichier SQL et relancer.
2. La migration passe mais elle est mauvaise : `npm run db:migrate:down` annule la dernière de `payments` (`db:migrate:down:ledger` pour `ledger`).
3. Le `down` ne suffit pas (données perdues) : restaurer le fichier `-premigrate` affiché, avec `--force`.

## Preuve

`npm run db:restore-drill` (job CI `restore-drill`) : données créées par l'API → sauvegarde → fichier abîmé refusé →
restauration dans un conteneur neuf → mêmes nombres de lignes, contraintes, index, triggers, fonctions et droits → écriture déséquilibrée refusée par la base restaurée → smoke vert.
