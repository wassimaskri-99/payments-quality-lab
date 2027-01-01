import { registerLocaleData } from '@angular/common';
import french from '@angular/common/locales/fr';
import type { Dashboard } from '../../domain/dashboard';
import { alertLine } from './alerts';

registerLocaleData(french);

const dashboard: Dashboard = {
  from: new Date(2026, 11, 24, 10).toISOString(),
  to: new Date(2026, 11, 25, 10).toISOString(),
  totals: [],
  failureRate: 0.256,
  payments: { count: 1, abandoned: 0 },
  refunds: { count: 0, abandoned: 2 },
  ledger: [
    { currency: 'EUR', credits: 5000, debits: 0, gap: 0 },
    { currency: 'GBP', credits: 5000, debits: 0, gap: -1050 },
  ],
  alerts: [],
};

describe('alertLine', () => {
  it('too many failures: the rate, and the failed payments of the period', () => {
    expect(alertLine('FAILURE_RATE_HIGH', dashboard)).toMatchObject({
      text: '26 % des paiements terminés ont échoué sur la période.',
      payments: { query: { statut: 'FAILED', du: '2026-12-24', au: '2026-12-25' } },
    });
  });

  it('payments late, still read at Mangopay', () => {
    const { text, payments } = alertLine('PAYINS_WITHOUT_RESULT', dashboard);
    expect(text).toBe('1 paiement sans résultat depuis trop longtemps.');
    expect(payments?.query).toEqual({ statut: 'CREATED' });
  });

  it('refunds that nobody reads any more: a person must look, and not do them again', () => {
    const { text, payments } = alertLine('REFUNDS_WITHOUT_RESULT', dashboard);
    expect(text).toMatch(/^2 remboursements que nous n'interrogeons plus.*Ne les refaites pas/);
    expect(payments?.query).toEqual({ remboursement: 'CREATED' });
  });

  it('both numbers are told when both are there', () => {
    const { text } = alertLine('PAYINS_WITHOUT_RESULT', { ...dashboard, payments: { count: 3, abandoned: 1 } });
    expect(text).toMatch(/^3 paiements sans résultat.* 1 paiement que nous/);
  });

  it('no notification any more: where to look, and no list can help', () => {
    expect(alertLine('NOTIFICATIONS_MISSING', dashboard)).toEqual({
      alert: 'NOTIFICATIONS_MISSING',
      text: expect.stringContaining('Vérifiez les notifications (hooks)'),
    });
  });

  it('a gap with the ledger: only the currency concerned, in its own money', () => {
    const { text, payments } = alertLine('LEDGER_GAP', dashboard);
    expect(text).toMatch(/Écart : -10,50\s£GB\.$/);
    expect(payments?.query).toEqual({ statut: 'SUCCEEDED', devise: 'GBP' });
  });

  it('no ledger: said, and no list can help', () => {
    expect(alertLine('LEDGER_UNAVAILABLE', { ...dashboard, ledger: undefined })).toEqual({
      alert: 'LEDGER_UNAVAILABLE',
      text: expect.stringContaining('ne répond pas'),
    });
  });
});
