# CallersRefused — nos propres limites refusent des appelants

## Ce que voit l'utilisateur

« Trop de tentatives », avec le temps à attendre. Rien n'a été fait : il peut renvoyer la même demande. Pour `webhook`, l'appelant est
Mangopay ou quelqu'un qui l'imite : voir [WebhookFailing](WebhookFailing.md).

## Confirmer

```bash
docker compose exec payments-api wget -qO- http://127.0.0.1:9464/metrics | grep -E 'rate_limited_total'
docker compose exec payments-api printenv TRUSTED_PROXIES
docker compose logs --since 1h payments-api | grep -E 'too many requests, refused'
```

L'étiquette `limit` dit quelle limite ([ADR 0016](../adr/0016-rate-limits-and-headers.md)).

## Réparer

1. **`TRUSTED_PROXIES` vide ou incomplet, et un proxy devant l'API** : la première cause à chercher. Tous les appelants ont alors l'adresse
   du proxy et partagent un seul compteur. Signe : `passwords` et `webhook` refusent en même temps, sans attaque. Y mettre **chaque** proxy
   de la chaîne, puis redémarrer l'API.
2. Beaucoup de personnes derrière une adresse (entreprise, opérateur mobile) : monter `RATE_LIMIT_PASSWORDS_PER_MINUTE`.
3. `creations` avec une session : une seule personne, ou son programme, boucle. Voir [ReplaysHigh](ReplaysHigh.md).
4. Une attaque : la limite fait son travail. La bloquer au proxy, qui voit les adresses. Nos logs ne les ont pas, exprès.

## Vérifier

`rate_limited_total` ne monte plus, et une connexion depuis un autre réseau passe.
