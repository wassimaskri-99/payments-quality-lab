// What an event of payments.events means for the ledger. Pure: no Kafka, no JSON, no storage.
export interface PaymentEventFact {
  readonly eventId: string;
  readonly type: string;
  readonly resourceId: string;
  readonly occurredAt: Date;
  /** When payments-api learned it, by a notification or by its own reading. Only measured: never a reason to refuse. */
  readonly receivedAt: Date;
  /** Only on the events of a pay-in known by payments-api. */
  readonly payin?: {
    readonly payinId: string;
    readonly status: 'CREATED' | 'SUCCEEDED' | 'FAILED';
    readonly amount: Amount;
  };
  /** Only on the events of a refund known by payments-api, always with its pay-in. */
  readonly refund?: {
    readonly refundId: string;
    readonly status: 'CREATED' | 'SUCCEEDED' | 'FAILED';
    readonly amount: Amount;
  };
}

interface Amount {
  readonly value: number;
  readonly currency: 'EUR' | 'USD' | 'GBP';
}

/** A money movement, in integer cents. */
export interface LedgerEntry {
  readonly eventId: string;
  readonly payinId: string;
  /** Always on a debit, never on a credit. */
  readonly refundId?: string;
  readonly amountCents: number;
  readonly currency: string;
  readonly direction: 'credit' | 'debit';
}

/**
 * Money moves only when a pay-in has succeeded (credit of its amount) or a refund has (debit of the amount of the refund):
 * the type and the status must both say so. Any other event moves nothing.
 */
export function entryFor({ eventId, type, payin, refund }: PaymentEventFact): LedgerEntry | undefined {
  if (!payin) return undefined;
  const { payinId } = payin;
  if (type === 'PAYIN_NORMAL_SUCCEEDED' && payin.status === 'SUCCEEDED') {
    return { eventId, payinId, ...cents(payin.amount), direction: 'credit' };
  }
  if (type === 'PAYIN_REFUND_SUCCEEDED' && refund?.status === 'SUCCEEDED') {
    return { eventId, payinId, refundId: refund.refundId, ...cents(refund.amount), direction: 'debit' };
  }
  return undefined;
}

const cents = ({ value, currency }: Amount) => ({ amountCents: value, currency });

/**
 * The chart of accounts, closed (docs/adr/0017-double-entry-ledger.md): what Mangopay holds for the platform, and what the
 * platform owes to whoever the payers paid. An asset grows by a debit, a liability by a credit.
 */
const ACCOUNT_TYPES = { mangopay_clearing: 'asset', beneficiary_payable: 'liability' } as const;
export type Account = keyof typeof ACCOUNT_TYPES;

/** One side of an entry, on one account, in integer cents. */
export interface Posting {
  readonly account: Account;
  readonly direction: 'debit' | 'credit';
  readonly amountCents: number;
  readonly currency: string;
}

/** The two postings of an entry: the beneficiary in the direction of the entry, the money held by Mangopay in the other one. */
export function postingsOf({ direction, amountCents, currency }: LedgerEntry): readonly Posting[] {
  return [
    { account: 'mangopay_clearing', direction: direction === 'credit' ? 'debit' : 'credit', amountCents, currency },
    { account: 'beneficiary_payable', direction, amountCents, currency },
  ];
}

/** Sums of the postings of one account in one currency since the beginning, in integer cents. */
export interface AccountSums {
  readonly account: Account;
  readonly currency: string;
  readonly debits: number;
  readonly credits: number;
}

export interface AccountBalance extends AccountSums {
  readonly type: (typeof ACCOUNT_TYPES)[Account];
  /** In the normal direction of the account. Negative when a refund is booked before its pay-in. */
  readonly balance: number;
}

export function balanceOf(sums: AccountSums): AccountBalance {
  const type = ACCOUNT_TYPES[sums.account];
  const balance = type === 'asset' ? sums.debits - sums.credits : sums.credits - sums.debits;
  return { ...sums, type, balance };
}
