# WebhookFailing — nous refusons les notifications de Mangopay

## Ce que voit l'utilisateur

Son paiement reste « en cours » plus longtemps. Après 100 échecs d'affilée, Mangopay coupe le hook, et chaque résultat prend 20 à 25 minutes.

## Confirmer

```bash
docker compose exec payments-api wget -qO- http://127.0.0.1:9464/metrics | grep -E 'route="/hooks/mangopay"|rate_limited_total.*webhook'
docker compose exec payments-api wget -qO- http://127.0.0.1:9464/metrics | grep -E 'provider_attempts_total.*(get_payin|get_refund)'
docker compose logs --since 1h payments-api | grep -E 'hooks/mangopay'
```

Mangopay compte comme échec tout ce qui n'est pas un `200` en 2 s.

## Réparer

- `rate_limited_total{limit="webhook"}` monte : notre limite refuse (`429`). Derrière un proxy, vérifier d'abord `TRUSTED_PROXIES` : sans lui,
  Mangopay partage son compteur avec tout le monde ([CallersRefused](CallersRefused.md)). Sinon, savoir qui appelle (plus bas).
- `503` : PostgreSQL, ou Kafka en mode `memory`. `curl -s http://127.0.0.1:3000/ready` dit lequel.
- `502` ou `504` : nous relisons chaque résultat chez Mangopay, et il ne répond pas ou ne confirme pas. En masse avec des identifiants inconnus : des notifications forgées. Filtrer les adresses IP au proxy.
- `aborted`, ou `200` mais lent : la relecture chez Mangopay prend plus de 2 s. Attendre : il renvoie pendant 3 jours, et un doublon est sans effet.

**Est-ce Mangopay qui est refusé ?** L'adresse n'est jamais dans nos logs. Le champ `resource` y est : l'identifiant annoncé, qu'un inconnu
ne peut pas deviner. Prendre ceux des refus :

```bash
docker compose logs --no-log-prefix --since 1h payments-api | grep -E 'too many requests, refused' | grep -oE '"requestId":"[^"]+"' | sort -u > /tmp/refused
docker compose logs --no-log-prefix --since 1h payments-api | grep -F -f /tmp/refused | grep -oE '"resource":"[^"]+"' | sort | uniq -c
docker compose exec postgres psql -U postgres -d payments -c "SELECT id, status FROM app.payins WHERE provider_payin_id IN ('IDENTIFIANTS')"
```

Ils sont à nous : c'est Mangopay, monter `RATE_LIMIT_WEBHOOK_PER_MINUTE`. Inconnus : quelqu'un d'autre, le bloquer au proxy. Le journal d'accès
du proxy, quand il y en a un, donne aussi les adresses.

## Vérifier

Les nouvelles notifications sont en `2xx`. Puis vérifier que le hook n'a pas été coupé : [NOTIFICATIONS_MISSING](NOTIFICATIONS_MISSING.md), étape 2.
