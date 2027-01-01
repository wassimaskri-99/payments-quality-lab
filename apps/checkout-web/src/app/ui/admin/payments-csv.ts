import type { PaymentWithPayer } from '../../application/admin-gateway';
import { toCsv } from '../../domain/csv';
import { PAYMENT_STATUS } from '../messages';

const COLUMNS = [
  'Numéro',
  'Créé le (UTC)',
  'Payeur',
  'E-mail',
  'Numéro de payeur',
  'Montant',
  'Remboursé',
  'Devise',
  'Statut',
  'Code Mangopay',
];

/** "42,50": a number for a French spreadsheet, without its currency. */
const amount = (cents: number) => (cents / 100).toFixed(2).replace('.', ',');
/** "2026-12-25 16:45:00": the same for everybody, whatever the time zone of the computer. */
const moment = (iso: string) => new Date(iso).toISOString().slice(0, 19).replace('T', ' ');

export const paymentsCsv = (payments: readonly PaymentWithPayer[]): string =>
  toCsv([
    COLUMNS,
    ...payments.map(({ payment, payer }) => [
      payment.id,
      moment(payment.createdAt),
      `${payer.firstName} ${payer.lastName}`,
      payer.email,
      payer.id,
      amount(payment.amountInCents),
      amount(payment.refundedInCents),
      payment.currency,
      PAYMENT_STATUS[payment.status],
      payment.failureCode ?? '',
    ]),
  ]);
