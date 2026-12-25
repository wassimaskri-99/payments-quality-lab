import { checkAmount } from './amount';
import { type Currency, CURRENCIES, type Status, STATUSES } from './payment';

/** Which payments an admin wants to see: every filter given must match. Nothing personal: it is in the address. */
export interface PaymentFilters {
  /** Our number (pay_…) or the one of Mangopay. */
  readonly id?: string;
  readonly payerId?: string;
  readonly status?: Status;
  readonly refundStatus?: Status;
  readonly currency?: Currency;
  readonly minInCents?: number;
  readonly maxInCents?: number;
  /** "2026-12-25": the whole day, in the time zone of the person. */
  readonly fromDay?: string;
  readonly toDay?: string;
}

export type FilterName = keyof PaymentFilters;
/** What is typed in the form, or written in the address. */
export type RawFilters = Readonly<Partial<Record<FilterName, string>>>;
export type FilterProblem = 'invalid' | 'order';
export interface FilterCheck {
  /** Those that can be used. */
  readonly filters: PaymentFilters;
  readonly problems: Readonly<Partial<Record<FilterName, FilterProblem>>>;
}

const PAYMENT_ID = /^[A-Za-z0-9_-]{1,128}$/;
const PAYER_ID = /^usr_[a-z0-9]{12}$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Midnight at the beginning of a day (`offset` days later), in the time zone of the person. */
export function startOfDay(day: string, offset = 0): Date {
  const [, year, month, date] = DAY.exec(day) ?? [];
  return new Date(Number(year), Number(month) - 1, Number(date) + offset);
}

/** The day of a moment, in the time zone of the person. */
export function dayOf(moment: Date): string {
  const [year, month, date] = [moment.getFullYear(), moment.getMonth() + 1, moment.getDate()];
  return `${year}-${String(month).padStart(2, '0')}-${String(date).padStart(2, '0')}`;
}

const matching = (pattern: RegExp) => (raw: string) => (pattern.test(raw) ? raw : undefined);
const among =
  <T extends string>(allowed: readonly T[]) =>
  (raw: string) =>
    allowed.find(value => value === raw);
const cents = (raw: string) => {
  const checked = checkAmount(raw);
  return checked.ok ? checked.cents : undefined;
};
/** "2026-02-31" is not a day. */
const day = (raw: string) => (DAY.test(raw) && dayOf(startOfDay(raw)) === raw ? raw : undefined);

const READERS: { readonly [name in FilterName]-?: (raw: string) => PaymentFilters[name] | undefined } = {
  id: matching(PAYMENT_ID),
  payerId: matching(PAYER_ID),
  status: among(STATUSES),
  refundStatus: among(STATUSES),
  currency: among(CURRENCIES),
  minInCents: cents,
  maxInCents: cents,
  fromDay: day,
  toDay: day,
};
const NAMES = Object.keys(READERS) as FilterName[];

/** An empty field is no filter. */
export function checkFilters(raw: RawFilters): FilterCheck {
  const given = NAMES.map(name => [name, (raw[name] ?? '').trim()] as const).filter(([, value]) => value !== '');
  const read = given.map(([name, value]) => [name, READERS[name](value)] as const);
  const filters = Object.fromEntries(read.filter(([, value]) => value !== undefined)) as PaymentFilters;
  const invalid = read.filter(([, value]) => value === undefined).map(([name]) => [name, 'invalid'] as const);
  return { filters, problems: { ...Object.fromEntries(invalid), ...wrongOrder(filters) } };
}

function wrongOrder({ minInCents, maxInCents, fromDay, toDay }: PaymentFilters): FilterCheck['problems'] {
  const amounts = minInCents !== undefined && maxInCents !== undefined && minInCents > maxInCents;
  const days = fromDay !== undefined && toDay !== undefined && fromDay > toDay;
  return { ...(amounts && { maxInCents: 'order' as const }), ...(days && { toDay: 'order' as const }) };
}
