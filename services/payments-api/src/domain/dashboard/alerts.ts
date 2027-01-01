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
  /**
   * The pay-ins ended one after the other without their notification, up to now; 0 as soon as one is notified again. The larger
   * number of the two results: Mangopay has one hook for each.
   */
  readonly endedWithoutNotification: number;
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
  | 'FAILURE_RATE_HIGH'
  | 'PAYINS_WITHOUT_RESULT'
  | 'REFUNDS_WITHOUT_RESULT'
  | 'NOTIFICATIONS_MISSING'
  | 'LEDGER_GAP'
  | 'LEDGER_UNAVAILABLE';

const HIGH_FAILURE_RATE = 0.1;
/** With fewer, one card refused would be an alert. */
const ENOUGH_FINISHED = 10;
/** One can be lost. Several in a row: Mangopay no longer sends them, or cannot reach us (docs/runbooks/NOTIFICATIONS_MISSING.md). */
const MISSING_IN_A_ROW = 3;
/** Time left to an event to go through Kafka to the ledger. */
export const LEDGER_DELAY_MS = 5 * 60_000;

/** What somebody should look at (docs/adr/0015-refunds.md, contract: Dashboard.alerts). */
export function alertsFor(situation: Situation): readonly Alert[] {
  const { payinsWithoutResult, refundsWithoutResult, comparisons } = situation;
  const checks: readonly (readonly [Alert, boolean])[] = [
    ['FAILURE_RATE_HIGH', failsTooOften(situation)],
    ['PAYINS_WITHOUT_RESULT', isWaiting(payinsWithoutResult)],
    ['REFUNDS_WITHOUT_RESULT', isWaiting(refundsWithoutResult)],
    ['NOTIFICATIONS_MISSING', situation.endedWithoutNotification >= MISSING_IN_A_ROW],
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
 * Events on their way can explain a gap up to what was just received, or down to what was just given back. Beyond, something
 * settled for longer is missing for sure. Below, nobody knows: with payments that follow each other, a smaller loss is not told here.
 * One reading cannot tell it, several can: LedgerGapLasting (infra/monitoring/alerts.yml).
 */
const isLasting = ({ gap, recent }: Comparison): boolean => gap > recent.received || gap < -recent.given;
