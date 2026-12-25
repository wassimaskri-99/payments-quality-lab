import { aRecord } from '../../application/fake-admin-gateway';
import { paymentsCsv } from './payments-csv';

describe('paymentsCsv', () => {
  it('one line for each payment: amounts with a comma, dates in UTC, the words of the pages', () => {
    const { payment, payer } = aRecord('pay_1', 123_456);
    const failed = {
      ...payment,
      id: 'pay_2',
      amountInCents: 5,
      currency: 'GBP',
      status: 'FAILED',
      failureCode: '101101',
    } as const;
    const lines = paymentsCsv([
      { payment: { ...payment, refundedInCents: 1000 }, payer },
      { payment: failed, payer: { ...payer, firstName: '=1+1' } },
    ]).split('\r\n');
    expect(lines).toEqual([
      '\uFEFFNuméro;Créé le (UTC);Payeur;E-mail;Numéro de payeur;Montant;Remboursé;Devise;Statut;Code Mangopay',
      'pay_1;2026-12-17 15:00:00;Ada Lovelace;ada@example.com;usr_000000000001;1234,56;10,00;EUR;Payé;',
      "pay_2;2026-12-17 15:00:00;'=1+1 Lovelace;ada@example.com;usr_000000000001;0,05;0,00;GBP;Échoué;101101",
      '',
    ]);
  });
});
