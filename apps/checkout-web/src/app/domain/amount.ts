// What the person typed as an amount in euros, checked with the limits of contracts/payments-api.yaml (Money).
export type AmountProblem = 'missing' | 'invalid' | 'tooSmall' | 'tooLarge';
export type AmountCheck =
  { readonly ok: true; readonly cents: number } | { readonly ok: false; readonly problem: AmountProblem };

const MAX_CENTS = 1_000_000;
/** Spaces are accepted only where they separate thousands: "25 50" may well mean 25,50. */
const AMOUNT = /^(\d+|[1-9]\d{0,2}(?:[ \u00a0\u202f]\d{3})+)(?:[.,](\d{1,2}))?$/;

/** "25", "25,5", "1 000.00": euros and cents are read apart, never through a decimal number (0.29 * 100 is not 29). */
export function checkAmount(raw: string): AmountCheck {
  const typed = raw.trim().replace(/\s*€$/, '');
  if (typed === '') return { ok: false, problem: 'missing' };
  const [, euros, cents = ''] = AMOUNT.exec(typed) ?? [];
  if (euros === undefined) return { ok: false, problem: 'invalid' };
  const total = Number(euros.replace(/\s/g, '')) * 100 + Number(cents.padEnd(2, '0'));
  if (total === 0) return { ok: false, problem: 'tooSmall' };
  return total > MAX_CENTS ? { ok: false, problem: 'tooLarge' } : { ok: true, cents: total };
}
