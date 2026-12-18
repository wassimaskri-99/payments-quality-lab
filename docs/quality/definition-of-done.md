# Charte qualité — Claude Code, `payments-quality-lab`

> S'ajoute à `docs/prompts/agent-dev-lead.md` et au prompt parallèle (vagues). En cas de conflit, **la règle la plus
> stricte gagne**. Elle s'applique à **chaque PR**, à toi comme à chaque sous-agent. Une PR qui ne la respecte pas
> n'est pas « prête » : ne la présente pas.
>
> Enregistrée dans la PR W0a (2026-12-17). Catalogue des métriques : [`kpi-catalogue.md`](kpi-catalogue.md).

---

## 1. Ordre des priorités (quand deux exigences se contredisent)

**Correct > sûr (sécurité, données) > clair > testable > simple > rapide.**
Pas d'optimisation sans mesure. Pas d'abstraction sans au moins deux usages réels ou une frontière d'architecture.

## 2. Boucle obligatoire pour chaque tâche

1. **Comprendre** — critères d'acceptation en Étant donné / Quand / Alors ; cas nominal, cas limites, cas d'erreur.
2. **Note de conception** (≤ 15 lignes, dans la PR) — couche(s) touchée(s), ports, types de données à chaque
   frontière, erreurs possibles, alternative rejetée et pourquoi. Décision durable → un ADR.
3. **Rouge** — les tests des critères échouent pour la bonne raison (montre la sortie).
4. **Vert** — le minimum de code.
5. **Refactor** — avec les tests verts : noms, découpage, duplication.
6. **Revue fonction par fonction** (§4).
7. **Revue de flux** (§5).
8. **Gates** (§6) puis **livrabilité** (§7).
9. **Revue adversariale à 4 rôles** (§8), corrections, puis rapport (§9).

Arrête-toi et demande si : critère ambigu, changement cassant, règle bloquante, 2 échecs sur le même problème.

## 3. Bonnes pratiques par type de tâche

| Type | Exigences |
|---|---|
| **Contrat (OpenAPI, JSON Schema, Pact)** | Contrat d'abord, puis code. Chaque champ : type, format, bornes (`minimum`, `maxLength`, `pattern`), `required` explicite, `additionalProperties: false` sur les entrées. Chaque réponse d'erreur déclarée avec son `code`. Exemples valides. Compatibilité : ajout = optionnel ; jamais renommer, supprimer, rendre requis ou changer un code HTTP sans STOP. Pact provider vert = preuve. |
| **Domaine** | Aucune dépendance (ni framework, ni I/O, ni horloge système). Value objects immuables, construits par `parse`/`create` qui valident et lèvent une `DomainError` typée. Invariants dans le constructeur. Machines à états : table des transitions explicite, toute transition non listée refusée. Montants : `Money` en centimes entiers + devise, jamais de float. |
| **Use case (application)** | Un use case = une intention métier, une méthode publique `execute`. Entrée = command, sortie = result/DTO, jamais une entité exposée. Dépend uniquement de ports. Erreurs = `ApplicationError` avec code, sans statut HTTP. Idempotence et ordre des effets de bord décidés ici et documentés (que se passe-t-il si l'étape 2 échoue après l'étape 1 ?). |
| **Port / adaptateur** | Port = interface minimale, nommée par le besoin métier (pas par la techno), commentée en TSDoc (contrat, erreurs, idempotence). Adaptateur : mapping par **un seul** mapper, timeouts explicites, erreurs techniques traduites en erreurs d'application, aucune fuite de type fournisseur au-delà de l'adaptateur. Un fake par port, utilisé par les tests unitaires. |
| **Route HTTP** | Validation par le contrat uniquement, mapping DTO ↔ command, appel du use case, présentation de l'erreur par le presenter. Zéro logique métier. Codes et en-têtes conformes au contrat (`X-Request-Id`, `Idempotent-Replayed`, `Provider-Attempts`). |
| **Messaging (Kafka)** | Message validé par son schéma à l'émission et à la réception. Clé = id de ressource (ordre par ressource). Consommateur idempotent (dédup par `eventId`). Message invalide → DLQ avec raison, jamais de boucle infinie. En-tête de corrélation propagé. Arrêt propre (SIGTERM : finir le message en cours, quitter le groupe). |
| **Stockage / idempotence** | Bornes explicites (TTL, taille max), éviction testée, horloge injectée, pas de croissance mémoire infinie. Accès concurrent : deux requêtes identiques simultanées → un seul effet. |
| **Configuration** | Lue et validée **une fois** au démarrage (`main/config.ts`), échec immédiat et lisible si invalide. Valeurs par défaut sûres. Aucun secret par défaut, aucun secret loggé. Chaque variable documentée dans le README. |
| **Front — domain / application** | Même règles que le backend. Use cases testés avec un fake du gateway. View models immuables, pas d'état global caché. |
| **Front — UI** | Composants sans logique métier ni `fetch`. États : chargement, succès, erreur métier, erreur réseau, vide. Accessibilité : labels, rôles, focus, contraste ; axe sans violation grave. Pas de double soumission. Textes d'erreur utiles et sans donnée personnelle. |
| **Tests** | Pyramide : beaucoup d'unitaires, des intégrations ciblées, peu d'E2E. Un test = un comportement, nom en phrase (« rejette un montant de 0 centime »). Arrange / Act / Assert. Données uniques par test, aucune dépendance d'ordre. Pas de `sleep` (horloge injectée, attente sur condition). Assertions sur le comportement observable, pas sur l'implémentation. Bornes testées (min−1, min, max, max+1). |
| **CI / Docker / compose** | Étapes reproductibles (`npm ci`, versions épinglées). Échec rapide (lint/typecheck avant les tests longs). Artefacts de rapport. Image : utilisateur non root, `HEALTHCHECK`, pas de devDependencies en prod si possible. Nouveau service compose derrière un profil. |
| **Documentation** | README à jour (lancer, tester, variables). ADR pour chaque décision durable. Commentaires = **pourquoi**, jamais **quoi**. |

## 4. Revue fonction par fonction (chaque fonction créée ou modifiée)

Pour chaque fonction, tout doit être vrai. Une exception = justifiée par écrit dans la PR.

- [ ] Nom = verbe + intention métier ; le lire suffit à savoir ce qu'elle fait.
- [ ] Une seule responsabilité ; un seul niveau d'abstraction.
- [ ] ≤ 40 lignes, complexité cyclomatique ≤ 10, imbrication ≤ 3, ≤ 3 paramètres (au-delà : un objet nommé).
- [ ] Aucun paramètre booléen qui change le comportement (deux fonctions à la place).
- [ ] Pure si possible ; sinon effets de bord visibles dans le nom ou la signature.
- [ ] Aucune dépendance cachée : temps via `Clock`, ids via `IdGenerator`, I/O via un port.
- [ ] Ne modifie pas ses entrées ; retourne de nouvelles valeurs.
- [ ] Types précis : pas de `any`, pas de `as` non justifié, pas de `!` non justifié, unions discriminées pour les cas.
- [ ] Retour anticipé plutôt que `else` imbriqués ; pas de nombre ou chaîne magique (constante nommée).
- [ ] Erreurs : typées, avec un code, message actionnable, **sans donnée personnelle** ; jamais avalées en silence.
- [ ] Chaque branche couverte par un test ; mutants survivants expliqués.
- [ ] Pas de code mort, pas de `TODO` sans numéro de ticket.

## 5. Revue de flux (chaque flux touché par la PR)

Pour chaque flux (création payeur, pay-in, webhook → statut, événement → ledger, parcours front), remplis ce
tableau dans la PR :

| Étape | Entrée (type) | Validation | Mapper | Effet de bord | Si ça échoue ici | Idempotent ? | Observable (log / métrique / trace) | Test qui le prouve |
|---|---|---|---|---|---|---|---|---|

Puis la **matrice de pannes** — pour chaque panne pertinente, le comportement attendu **et** le test :
timeout fournisseur · 5xx · 429 + `Retry-After` · 401 · JSON invalide ou incomplet · doublon de requête ·
doublon de webhook · webhook arrivé avant la réponse de création · ressource inconnue · Kafka indisponible ·
crash entre deux effets de bord · arrêt (SIGTERM) pendant un traitement · double clic dans le front.

Règle : aucun état à moitié écrit, jamais de `500` pour une panne prévue, chaque échec visible dans les logs avec
le `X-Request-Id`.

## 6. Gates (tout doit être vert, sortie de commande collée dans la PR)

| Gate | Commande | Seuil |
|---|---|---|
| Types | `npm run typecheck` | 0 erreur |
| Lint + format | `npm run lint` | 0 erreur, 0 warning nouveau |
| Architecture | `npm run lint:arch` | 0 violation |
| Contrats | `npm run lint:contracts` | valides, types générés sans dérive |
| Tests | `npm run verify` | 100 % verts, 0 `skip` ajouté |
| Couverture | `npm run test:coverage` | ≥ 90 % lignes (seuil inchangé) |
| Mutation | `npm run test:mutation` | ≥ 80 %, survivants justifiés un par un |
| Duplication | `npx jscpd services apps --min-tokens 50` | < 3 % |
| Dépendances | `npm audit --omit=dev --audit-level=high` | 0 high / critical |
| Outils API | Postman, Karate (si l'API change) | 100 % verts |
| Stabilité | toute suite modifiée, lancée 3 fois | 3 fois le même résultat |

## 7. Livrabilité (la PR peut partir en test sans moi)

- [ ] `docker compose build` et `docker compose up` (profils concernés) démarrent, `/health` et `/ready` OK.
- [ ] Smoke vert contre la stack compose (`TARGET_URL`).
- [ ] Compatibilité prouvée : Pact provider vert, aucun changement cassant.
- [ ] Nouvelles variables d'env : documentées, valeur par défaut sûre, ajoutées à `config/env/*.env` (sans secret).
- [ ] Retour arrière possible : la PR se revert seule ; si des données changent de forme, plan de rollback écrit.
- [ ] Aucun secret, token, mot de passe ou donnée personnelle dans le code, les tests, les logs ou le rapport.
- [ ] README / ADR / catalogue KPI à jour ; description de PR complète ; commits Conventional, un par intention.
- [ ] CI verte sur la branche (lien du run dans la PR).

## 8. Revue adversariale à 4 rôles (avant de présenter la PR)

Relis ton diff 4 fois, une fois par rôle, et note chaque constat avec une sévérité
(**bloquant / majeur / mineur**). Tous les bloquants et majeurs sont corrigés avant la PR.

1. **Architecte** — une dépendance va-t-elle dans le mauvais sens ? un type fuit-il d'une couche ? une abstraction
   est-elle inutile ou manquante ? le nom dit-il le métier ?
2. **Testeur QA** — quel cas limite n'est pas testé ? quel test passerait encore si le code était faux ? quel test
   est fragile (temps, ordre, port, réseau) ?
3. **Ops / SRE** — comment je vois que ça casse en prod ? que se passe-t-il sous charge, au redémarrage, si une
   dépendance tombe ? la mémoire est-elle bornée ?
4. **Sécurité / données** — une entrée non validée ? une donnée personnelle dans un log, une métrique, une trace,
   un message d'erreur ? un secret possible ? une dépendance vulnérable ?

## 9. Ajout au rapport de PR (en plus du format existant)

```
### Note de conception
### Revue des fonctions
<liste des fonctions créées/modifiées : ✓ si la checklist §4 est entièrement respectée, sinon l'exception et sa justification>
### Revue de flux
<tableau §5 + matrice de pannes>
### Gates
<tableau §6 avec chiffres réels et sortie des commandes>
### Livrabilité
<checklist §7>
### Revue adversariale
<constats par rôle, sévérité, correction ou justification>
```

## 10. Interdits (refus immédiat, sans discussion)

`any` · `@ts-ignore` · `eslint-disable` · `.skip` / `.only` / `fixme` ajoutés · assertion affaiblie · timeout
augmenté pour passer · `sleep` en test unitaire · test supprimé · seuil baissé · float sur un montant · logique
métier dans une route ou un composant · `fetch` hors `infrastructure/` · type de contrat recopié à la main ·
secret ou donnée personnelle en clair · appel au vrai sandbox Mangopay · push sur `main`, tag, force-push ·
modification de `deploy.yml` ou des protections sans accord écrit.

## Registres externes autorisés (décision du 2026-12-17)

npm, Maven (dont JMeter via Maven), PyPI (versions épinglées dans `requirements.txt`), image Docker Redpanda.
Tout autre registre ou image : demander avant.
