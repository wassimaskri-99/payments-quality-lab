# La démonstration sur AWS, pas à pas

Pour quelqu'un qui n'a jamais utilisé AWS. À la fin : une adresse `https://….cloudfront.net` où l'on crée un compte, où l'on paie (faux
paiement) et où l'admin voit tout. Le pourquoi, le schéma et le calcul des coûts : [ADR 0019](adr/0019-aws-demo.md).

Compter une heure la première fois, dont 40 minutes d'attente.

| À savoir avant | |
| --- | --- |
| Coût | environ **15 $ par mois**, pris sur les 100 $ de crédits. Aucune carte n'est débitée avec l'offre « Free plan » |
| Fin | le compte **ferme** quand les crédits sont épuisés, ou le 22/06/2027 |
| Horaires | allumé de 8 h à 20 h (Tunis), du lundi au vendredi. En dehors, le site s'ouvre et dit « Le service de paiement ne répond pas » |
| À ne jamais faire | accepter AWS Organizations, Control Tower ou « Upgrade plan » : le compte passe au plan payant, sans retour |

## 1. Protéger le compte (5 min)

1. Ouvrir <https://console.aws.amazon.com>. En haut à droite, choisir la région **Europe (Stockholm) eu-north-1**.
2. Chercher **IAM**, puis **Add MFA** : le téléphone demandera un code à chaque connexion. C'est la protection la plus utile du compte.
3. Ne créer aucune « access key » : ce projet n'en a pas besoin, et c'est ce qui se fait voler.

## 2. Créer l'environnement (30 min)

1. En bas à gauche de la console, ouvrir **CloudShell** (`>_`) : un terminal dans le navigateur, déjà connecté au compte.
   Si Stockholm ne le propose pas, l'ouvrir dans une autre région : les scripts créent tout à Stockholm.
2. Prendre le code, sur une branche qui contient `infra/aws` :

   ```bash
   git clone https://github.com/wassimaskri-99/payments-quality-lab.git && cd payments-quality-lab
   ```

   Dépôt privé : sur GitHub, **Code > Download ZIP**, puis dans CloudShell **Actions > Upload file**, et `unzip`.
3. Lancer la création, avec l'adresse qui recevra les alertes de coût :

   ```bash
   infra/aws/create.sh prenom@example.com
   ```

   Dépôt privé : GitHub ne donne pas ses numéros. Les lire sur un poste où `gh` est connecté, puis ajouter devant la commande
   `GITHUB_IMMUTABLE=proprietaire@id/nom@id` :

   ```bash
   gh api repos/wassimaskri-99/payments-quality-lab --jq '"\(.owner.login)@\(.owner.id)/\(.name)@\(.id)"'
   ```
4. Attendre environ 20 minutes. CloudShell se ferme sans activité : appuyer sur une touche de temps en temps. S'il se ferme, la création
   continue ; relancer la même commande, elle reprend où elle en est.
5. Noter les deux lignes de la fin : l'adresse, et `AWS_ROLE_ARN=…`.

La commande peut être relancée sans risque : elle ne change que ce qui a changé dans `infra/aws`.

### « CloudFront refuse »

`Your account must be verified before you can add new CloudFront resources` : fréquent sur un compte neuf. Rien de payant n'a été créé.
Dans la console, **Support > Create case > Account and billing**, coller le message, demander la vérification du compte pour CloudFront.
Cela prend de quelques heures à plusieurs jours. Ensuite, relancer la commande.

### Autre erreur

Console > **CloudFormation** > la pile `pql-demo` > **Events** : la première ligne rouge dit la cause. Après un échec de la première création :
`infra/aws/destroy.sh`, corriger, recommencer.

## 3. Relier GitHub (5 min)

Aucune clé : GitHub prouve son identité à AWS à chaque exécution.

1. Dépôt > **Settings > Environments > New environment** : `aws`. Dans **Deployment branches**, choisir **Selected branches** et
   ajouter `main` et `develop`. Sans cela, toute branche peut être déployée.
2. **Settings > Secrets and variables > Actions > onglet Variables > New repository variable** : nom `AWS_ROLE_ARN`, valeur notée à
   l'étape 2. Une variable **du dépôt**, pas de l'environnement : sinon le workflow ne la voit pas et ne fait rien.
3. Le fichier `.github/workflows/aws.yml` doit être sur la branche par défaut (`main`) : GitHub ne montre le bouton qu'à cette condition.

## 4. Déployer (15 min)

**Actions > aws > Run workflow** : choisir la branche, l'action `deploy`, puis **Run**. Le workflow allume l'environnement s'il dort,
construit les images, publie les pages, arrête le worker, migre la base, démarre les services, puis teste l'adresse publique : les smoke tests, et un vrai
parcours (inscription, page de paiement, retour, notification).

Tout est vert : ouvrir l'adresse. Le premier déploiement crée les mots de passe.

**Se connecter en admin** : `admin@example.com`. Le mot de passe est dans la console, **Systems Manager > Parameter Store >
`/pql-demo/admin-password` > Show decrypted value**. Ne pas le copier dans un fichier ni dans une discussion.

Changer ce mot de passe : supprimer les paramètres `/pql-demo/admin-password` et `/pql-demo/admin-accounts`, puis redéployer.

## 5. Allumer, éteindre

| | GitHub (Actions > aws) | CloudShell |
| --- | --- | --- |
| Allumer hors horaires | `start` (environ 6 min) | `infra/aws/env.sh start` |
| Éteindre | `stop` | `infra/aws/env.sh stop` |
| Voir | `status` | `infra/aws/env.sh status` (dit aussi les crédits restants) |

Ce qui est allumé à la main s'éteint au prochain arrêt, à 20 h. Un déploiement fait à 21 h reste donc allumé jusqu'au lendemain soir, pour
environ 1 $ : lancer `stop` ensuite.

Changer les horaires (exemple : arrêt à 18 h, environ 2 $ de moins par mois) :

```bash
aws cloudformation deploy --region eu-north-1 --stack-name pql-demo --template-file infra/aws/template.yml \
  --capabilities CAPABILITY_IAM --parameter-overrides StopHour=18
```

Rester entre 7 h et 16 h au moins : la sauvegarde de la base se fait à 13 h, sa maintenance à 14 h.

## 6. Surveiller le coût (2 min par semaine)

- Les alertes arrivent par e-mail à 50, 80 et 100 % de 17 $ par mois, et quand la dépense de l'année atteint 50, 75 et 90 $. Elles ont
  quelques heures de retard. Elles comptent la dépense **avant** les crédits : la facture, elle, affiche 0 $ jusqu'au dernier jour.
- Les crédits restants : `infra/aws/env.sh status` dans CloudShell, ou console > **Billing and Cost Management > Credits**.
- Repère : 15 $ par mois. Le 1er avril, il doit rester environ 55 $.
- Gagner des crédits : sur l'accueil de la console, la boîte **Explore AWS** propose cinq exercices à 20 $ chacun. Ensuite, redonner le total aux
  alertes :

  ```bash
  aws cloudformation deploy --region us-east-1 --stack-name pql-demo-budgets --template-file infra/aws/budgets.yml \
    --parameter-overrides TotalCredits=120
  ```

## 7. Quand quelque chose ne va pas

| Ce qu'on voit | Quoi faire |
| --- | --- |
| « Le service de paiement ne répond pas » | `status`. Hors horaires, c'est normal. Juste après 8 h, la base met environ 5 minutes |
| Le workflow est gris, « skipped » | la variable `AWS_ROLE_ARN` du dépôt n'existe pas (étape 3) |
| `Not authorized to perform sts:AssumeRoleWithWebIdentity` | l'environnement GitHub ne s'appelle pas `aws`, ou les numéros du dépôt sont faux : relancer `create.sh` avec `GITHUB_IMMUTABLE` |
| `ERROR the first start failed` | le premier démarrage de la machine n'a pas fini : lire `/var/log/cloud-init-output.log` comme ci-dessous |
| « Trop de tentatives » (429) | 20 connexions ou inscriptions par minute et par adresse : attendre une minute. Un bureau entier partage la même adresse |
| `ERROR the migrations have failed` | la version d'avant continue de tourner, seules les pages sont nouvelles : corriger la migration, redéployer |
| Une erreur de l'application | console > **EC2** > cocher `pql-demo` > **Connect > Session Manager**, puis `sudo docker ps` et `sudo docker logs pql-payments-api-1` |

Revenir en arrière : relancer `deploy` sur une branche où le code précédent est rétabli (`git revert`). Les migrations ne se défont pas
toutes seules. La base peut être ramenée à une minute précise des dernières 24 h (console > **RDS > Actions > Restore to point in time**) :
c'est une **nouvelle** base, à relier à la main.

## 8. Tout supprimer

```bash
infra/aws/destroy.sh
```

Elle demande le nom de la pile, puis supprime tout, la base et ses sauvegardes comprises, en 20 minutes environ. Elle finit par la liste de ce qui
pourrait encore être payé : chaque ligne doit être vide. Un compte utilisé pour autre chose y montrera aussi le reste. Supprimer ensuite la variable
`AWS_ROLE_ARN` sur GitHub.

Le faire **avant** le 22/06/2027 n'est pas obligatoire : à cette date, le compte ferme et tout s'arrête.
