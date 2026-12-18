Réponses A–F + corrections. Enregistre ce message dans docs/prompts/w0b-w0d-decisions.md dans la PR W0b.
Charte qualité intégralement applicable. Tes constats sont justes : ma spec W0d supposait des ports que W0a
n'a pas figés et des ids UUID incompatibles avec le contrat. Ce message remplace ma spec W0d précédente.

## Décisions

A. Ordre : oui. W0b maintenant depuis develop (je merge PR #3 avant ; vérifie que develop contient W0a,
   sinon STOP). Puis W0d-1, puis W0d-2, puis W0c (Angular 22). Une PR et un STOP par étape.

B. Paquets : pg + @types/pg + node-pg-migrate (migrations SQL pur, up + down, table de suivi, verrou).
   Pas de query builder. Types de lignes écrits à la main + un mapper par table. ADR obligatoire (lib +
   outil de migration), avec ce qui ferait changer d'avis (ex. > 30 requêtes → réévaluer Kysely).

C. Images Docker autorisées, toutes épinglées en version exacte (jamais `latest`, jamais un tag majeur seul) :
   node:22-alpine (version exacte), stoplight/prism (version exacte, pas `prism:5`), postgres:18.7-alpine,
   testcontainers/ryuk (version exacte). Rien d'autre.

D. Conservation des emails : tant que le payeur existe. Écrit dans docs/data/personal-data.md avec
   « suppression / anonymisation : ticket RGPD à venir ». Email jamais dans les logs, métriques, traces,
   messages d'erreur.

E. Découpage : oui. W0d-1 puis W0d-2 (contenu ci-dessous).

F. Oui aux deux :
   - Webhook avec outbox : Kafka en panne → 200 (événement en outbox) ; 503 = stockage indisponible.
     Mets à jour dans la même PR : resilience, Postman, Karate, ADR 0008, et la description du 503 dans
     le contrat (le code EVENT_BUS_UNAVAILABLE reste déclaré pour compatibilité, documenté « plus émis
     par le webhook depuis W0d-2 »).
   - STORAGE_UNAVAILABLE (503, panne ou timeout de la base) : ajout additif sur toutes les routes qui
     touchent la base.

## Corrections que je t'impose (en plus de ta conception)

1. Ryuk : NE PAS désactiver. Garde Ryuk (image autorisée en C) pour qu'aucun conteneur ne reste orphelin
   si un test plante ; ajoute quand même un arrêt explicite en globalTeardown.
2. Idempotence en concurrence — trous à fermer :
   - Bail : la réservation `in_progress` a un `locked_until` (= timeout max de l'appel Mangopay + marge,
     configurable). Une réservation expirée est reprise par la requête suivante (processus mort pendant
     l'appel → la clé n'est pas bloquée à vie). Test : réservation orpheline + horloge avancée → reprise.
   - Attente bornée dépassée et clé toujours en cours → 409 `IDEMPOTENCY_REQUEST_IN_PROGRESS` + en-tête
     `Retry-After` (ajout additif au contrat). Jamais d'attente infinie, jamais de 500.
   - Échec Mangopay (5xx, timeout, 429 après retries) → la réservation est supprimée : le client peut
     rejouer avec la même clé (comportement existant « a failed call is not cached », à garder vert).
   - Même clé + corps différent pendant qu'une requête est en cours → 422 IDEMPOTENCY_KEY_REUSED (pas d'attente).
   - Aucune connexion du pool gardée pendant l'appel Mangopay (comme tu l'as prévu). Test : pool de 5,
     20 requêtes concurrentes → aucune erreur d'épuisement du pool.
3. Ids : clés primaires TEXT + CHECK avec la regex exacte du domaine (usr_…, pay_…). UUID seulement pour
   event_id, outbox.id, request_id. Le contrat ne change pas.
4. Outbox (W0d-2) :
   - Écriture métier + dédup webhook + ligne outbox dans UNE transaction via le port UnitOfWork.
   - Relais : `SELECT … FOR UPDATE SKIP LOCKED` par lots bornés, publication, marquage publié ; livraison
     au-moins-une-fois, ordre par resourceId (clé Kafka) ; plusieurs instances sans double envoi actif.
   - Arrêt propre au SIGTERM (lot en cours terminé, couverture écrite).
   - Métriques (port Metrics, ajoutées au catalogue KPI) : outbox_pending, outbox_oldest_age_seconds,
     outbox_published_total. Pas de label à forte cardinalité.
   - Tests : Kafka arrêté → webhook 200 + ligne en attente ; Kafka relancé → publié une fois ;
     relais tué au milieu d'un lot → aucun événement perdu, doublons absorbés par la dédup eventId du worker.
5. Ledger (W0d-2) : base `ledger` séparée, UNIQUE(event_id), UPDATE/DELETE révoqués pour le rôle app
   (test qui prouve le refus), `Ledger` devient une décision pure dans le domaine, stockage via
   LedgerRepository.
6. Rôles : test qui prouve que le rôle app ne peut pas faire de DDL (CREATE/DROP refusés) ni lire la
   base de l'autre service.

## W0b (GO maintenant)
- En premier, test rouge d'abord : corps JSON mal formé, corps vide et Content-Type non supporté sur
  POST /users → 400 VALIDATION_ERROR (aujourd'hui 500 INTERNAL_ERROR). Ajouté à Playwright, Postman, Karate.
- PQL_PORT_OFFSET (pas de 1000), port dédié du worker, KAFKA_TOPIC_PREFIX.
- Preuve : deux suites en parallèle (offsets 0 et 1000) vertes, 3 fois.
- Images épinglées (C) puis `docker compose build` vérifié.
- Explique l'écart « Karate 9/9 local » vs « 13/13 CI ».
- STOP après la PR W0b.

## W0d-1 (après mon GO)
pg + migrations + rôles + init script, PayerRepository et IdempotencyStore Postgres (bail, TTL, purge),
suites de contrat partagées fake/Postgres, PERSISTENCE=memory|postgres validé au démarrage, profil
compose `db`, STORAGE_UNAVAILABLE et IDEMPOTENCY_REQUEST_IN_PROGRESS dans le contrat, /ready = 503 si
la base est indisponible, tests API complets avec PERSISTENCE=postgres (Playwright, Postman, Karate,
smoke compose), redémarrage de l'API sans perte, README.

## W0d-2 (après mon GO)
Ports PayinRepository, WebhookDedupStore, Outbox, UnitOfWork (API) et LedgerRepository (worker) ;
outbox + relais ; dédup webhook en base ; ledger en base ; PayinRepository = adaptateur + suite de
contrat, sans route (PQL-07).

## Rapport attendu à chaque STOP
Format charte §9, plus : schéma (table → colonnes → contraintes → pourquoi), matrice de pannes incluant
« base indisponible / lente / contrainte violée / deadlock / processus tué pendant une réservation »,
sorties réelles des gates, 3 exécutions identiques des tests de concurrence.

GO W0b.
