import type { Params } from '@angular/router';
import type { Alert, Dashboard, Waiting } from '../../domain/dashboard';
import { dayOf } from '../../domain/payment-filters';
import { money } from '../money';
import { toAddress } from './filter-address';

export interface AlertLine {
  readonly alert: Alert;
  readonly text: string;
  /** Filters of the payments to look at, when a list can show them. */
  readonly payments?: { readonly label: string; readonly query: Params };
}

const several = (count: number, one: string, many: string) => `${count} ${count > 1 ? many : one}`;

/** The two numbers never overlap: some are still asked to Mangopay, the others are left to a person. */
function waitingText({ count, abandoned }: Waiting, one: string, many: string): string {
  const late = count > 0 ? `${several(count, one, many)} sans résultat depuis trop longtemps.` : '';
  const left =
    abandoned > 0
      ? `${several(abandoned, one, many)} que nous n'interrogeons plus : regardez dans le tableau de bord de Mangopay.`
      : '';
  return [late, left].filter(Boolean).join(' ');
}

const LINES: Readonly<Record<Alert, (dashboard: Dashboard) => Omit<AlertLine, 'alert'>>> = {
  FAILURE_RATE_HIGH: ({ failureRate = 0, from, to }) => ({
    text: `${Math.round(failureRate * 100)} % des paiements terminés ont échoué sur la période.`,
    payments: {
      label: 'Voir les paiements échoués',
      query: toAddress({ status: 'FAILED', fromDay: dayOf(new Date(from)), toDay: dayOf(new Date(to)) }),
    },
  }),
  PAYINS_WITHOUT_RESULT: ({ payments }) => ({
    text: waitingText(payments, 'paiement', 'paiements'),
    payments: { label: 'Voir les paiements en attente', query: toAddress({ status: 'CREATED' }) },
  }),
  REFUNDS_WITHOUT_RESULT: ({ refunds }) => ({
    text: `${waitingText(refunds, 'remboursement', 'remboursements')} Ne les refaites pas : l'argent est peut-être déjà rendu.`,
    payments: { label: 'Voir les remboursements en cours', query: toAddress({ refundStatus: 'CREATED' }) },
  }),
  NOTIFICATIONS_MISSING: () => ({
    text: 'Mangopay ne nous prévient plus des résultats : nous allons les chercher nous-mêmes, avec 20 à 25 minutes de retard. Vérifiez les notifications (hooks) dans le tableau de bord de Mangopay.',
  }),
  LEDGER_GAP: ({ ledger = [] }) => {
    const gaps = ledger.filter(({ gap }) => gap !== 0);
    const amounts = gaps.map(({ gap, currency }) => money(gap, currency)).join(', ');
    const [first] = gaps;
    const only = gaps.length === 1 && first ? { currency: first.currency } : {};
    return {
      text: `Le registre comptable ne correspond pas aux paiements. Écart : ${amounts}.`,
      payments: { label: 'Voir les paiements réussis', query: toAddress({ status: 'SUCCEEDED', ...only }) },
    };
  },
  LEDGER_UNAVAILABLE: () => ({
    text: 'Le registre comptable ne répond pas : la comparaison est impossible. Les autres chiffres sont justes.',
  }),
};

export const alertLine = (alert: Alert, dashboard: Dashboard): AlertLine => ({ alert, ...LINES[alert](dashboard) });
