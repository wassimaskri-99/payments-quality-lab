# payments-quality-lab — règles de travail autonome

Référence : docs/quality/definition-of-done.md (charte) et docs/prompts/w0b-w0d-decisions.md.

## Micro-boucle (répéter jusqu'à l'objectif, sans attendre d'ordre)
1. Découper l'étape en micro-tâches de ≤ 30 min, listées dans la TodoList.
2. Pour chaque micro-tâche : test rouge → code minimal → tests ciblés verts → refactor →
   checklist fonction (charte §4) → commit Conventional (un commit = une intention).
3. Toutes les 3 micro-tâches : suite du projet Playwright concerné + couverture.
4. Échec : lire l'erreur, corriger la cause (jamais affaiblir un test, jamais `skip`, jamais
   augmenter un timeout). 2 échecs sur le même problème → STOP et explication.
5. Fin d'étape : gates charte §6 (sorties réelles), agent `reviewer` sur le diff, correction de
   tous ses bloquants/majeurs, PR vers develop, rapport §9. Ne jamais merger.

## Commandes
npm run verify · npm run test:coverage · npm run test:mutation · npm run lint:contracts ·
npm run test:postman · npm run test:karate

## STOP obligatoire (demander à Wassim)
changement cassant du contrat · nouvelle dépendance ou image non listée · deploy.yml ·
ambiguïté de spec · règle de la charte qui bloque.

## Fichiers de configuration de Claude
CLAUDE.md, .claude/settings.json et .claude/agents/ sont gérés par Wassim : ne pas les modifier,
ne pas les inclure dans un commit de ticket (ils ont leur propre PR `chore`).
