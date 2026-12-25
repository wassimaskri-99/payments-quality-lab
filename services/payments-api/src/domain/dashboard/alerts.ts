export interface Waiting {
  /** Later than normal, still looked at again. */
  readonly count: number;
  /** Not looked at any more: somebody must. */
  readonly abandoned: number;
}

export interface Situation {
  /** Numbers of finished pay-ins of the period. */
  readonly succeeded: number;
  readonly failed: number;
  readonly payinsWithoutResult: Waiting;
  readonly refundsWithoutResult: Waiting;
  /** One for each currency; undefined = no comparison possible. */
  readonly comparisons: readonly Comparison[] | undefined;
}

/** Integer cents that the ledger may not have recorded yet: settled for less than LEDGER_DELAY_MS. */
export interface RecentMoves {
  readonly received: number;
  readonly given: number;
}

export interface Comparison {
  /** What the ledger misses, in cents; negative = what it has too many. */
  readonly gap: number;
  readonly recent: RecentMoves;
}

export type Alert =
  'FAILURE_RATE_HIGH' | 'PAYINS_WITHOUT_RESULT' | 'REFUNDS_WITHOUT_RESULT' | 'LEDGER_GAP' | 'LEDGER_UNAVAILABLE';

const HIGH_FAILURE_RATE = 0.1;
/** With fewer, one card refused would be an alert. */
const ENOUGH_FINISHED = 10;
/** Time left to an event to go through Kafka to the ledger. */
export const LEDGER_DELAY_MS = 5 * 60_000;

/** What somebody should look at (docs/adr/0015-refunds.md, contract: Dashboard.alerts). */
export function alertsFor(situation: Situation): readonly Alert[] {
  const { payinsWithoutResult, refundsWithoutResult, comparisons } = situation;
  const checks: readonly (readonly [Alert, boolean])[] = [
    ['FAILURE_RATE_HIGH', failsTooOften(situation)],
    ['PAYINS_WITHOUT_RESULT', isWaiting(payinsWithoutResult)],
    ['REFUNDS_WITHOUT_RESULT', isWaiting(refundsWithoutResult)],
    ['LEDGER_GAP', (comparisons ?? []).some(isLasting)],
    ['LEDGER_UNAVAILABLE', comparisons === undefined],
  ];
  return checks.filter(([, raised]) => raised).map(([alert]) => alert);
}

function failsTooOften({ succeeded, failed }: Situation): boolean {
  const finished = succeeded + failed;
  return finished >= ENOUGH_FINISHED && failed / finished > HIGH_FAILURE_RATE;
}

const isWaiting = ({ count, abandoned }: Waiting): boolean => count > 0 || abandoned > 0;

/**
 * Events on their way explain a gap up to what was just received, or down to what was just given back. Beyond, something settled
 * for longer is missing, however many payments follow each other.
 */
const isLasting = ({ gap, recent }: Comparison): boolean => gap > recent.received || gap < -recent.given;
