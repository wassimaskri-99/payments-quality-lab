# NOTIFICATIONS_MISSING — Mangopay ne nous prévient plus

## Ce que voit l'utilisateur

Son paiement reste « en cours » 20 à 25 minutes, puis passe au bon résultat : la réconciliation le lit à la place de la notification. Aucun argent n'est perdu.

## Confirmer

```bash
docker compose exec payments-api wget -qO- http://127.0.0.1:9464/metrics | grep -E 'payins_reconciled_total|route="/hooks/mangopay"'
docker compose exec postgres psql -U postgres -d payments -c "SELECT event_type, max(received_at) AS last, count(*) FROM app.webhook_receipts WHERE received_at > now() - interval '3 days' GROUP BY 1"
```

Un type absent ou ancien, alors que des paiements se terminent = ce hook est mort. Mangopay en a un par type d'événement : après 100 échecs d'affilée, il passe à `INVALID` et n'envoie plus rien ([documentation](https://docs.mangopay.com/webhooks)).

## Réparer

1. Notre côté d'abord : l'adresse publique de `/hooks/mangopay` répond-elle `200` en moins de 2 s ? Voir [WebhookFailing](WebhookFailing.md). Réactiver un hook vers une adresse en panne le refait tomber.
2. Chez Mangopay : tableau de bord, *Developers > Webhooks*. Pour `PAYIN_NORMAL_SUCCEEDED`, `PAYIN_NORMAL_FAILED`, `PAYIN_REFUND_SUCCEEDED` et `PAYIN_REFUND_FAILED` : adresse correcte, `Status` `ENABLED`, `Validity` `VALID`. Un hook `INVALID` : le désactiver, puis le réactiver.
3. Renseigner l'e-mail d'alerte du hook : Mangopay prévient alors lui-même.

Les notifications perdues n'ont pas à être rejouées : la réconciliation a lu, ou lira, chaque résultat.

## Vérifier

L'alerte s'éteint dès qu'un paiement du même résultat est notifié. La deuxième commande montre une date récente pour chaque type.
