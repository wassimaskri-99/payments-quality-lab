export interface Waiting {
  /** Later than normal, still looked at again. */
  readonly count: number;
  /** Not looked at any more: somebody must. */
  readonly abandoned: number;
}

export interface Situation {
  readonly now: Date;
  /** Numbers of finished pay-ins of the period. */
  readonly succeeded: number;
  readonly failed: number;
  readonly payinsWithoutResult: Waiting;
  readonly refundsWithoutResult: Waiting;
  /** What the ledger misses in each currency, in cents; undefined = no comparison possible. */
  readonly gaps: readonly number[] | undefined;
  /** When money moved for the last time; undefined = never. */
  readonly lastSettledAt: Date | undefined;
}

export type Alert =
  'FAILURE_RATE_HIGH' | 'PAYINS_WITHOUT_RESULT' | 'REFUNDS_WITHOUT_RESULT' | 'LEDGER_GAP' | 'LEDGER_UNAVAILABLE';

const HIGH_FAILURE_RATE = 0.1;
/** With fewer, one card refused would be an alert. */
const ENOUGH_FINISHED = 10;
/** Time left to an event to go through Kafka to the ledger. */
const LEDGER_DELAY_MS = 5 * 60_000;

/** What somebody should look at (docs/adr/0015-refunds.md, contract: Dashboard.alerts). */
export function alertsFor(situation: Situation): readonly Alert[] {
  const { payinsWithoutResult, refundsWithoutResult, gaps } = situation;
  const checks: readonly (readonly [Alert, boolean])[] = [
    ['FAILURE_RATE_HIGH', failsTooOften(situation)],
    ['PAYINS_WITHOUT_RESULT', isWaiting(payinsWithoutResult)],
    ['REFUNDS_WITHOUT_RESULT', isWaiting(refundsWithoutResult)],
    ['LEDGER_GAP', hasLastingGap(situation)],
    ['LEDGER_UNAVAILABLE', gaps === undefined],
  ];
  return checks.filter(([, raised]) => raised).map(([alert]) => alert);
}

function failsTooOften({ succeeded, failed }: Situation): boolean {
  const finished = succeeded + failed;
  return finished >= ENOUGH_FINISHED && failed / finished > HIGH_FAILURE_RATE;
}

const isWaiting = ({ count, abandoned }: Waiting): boolean => count > 0 || abandoned > 0;

/** A gap just after a result only says that its event is on its way. */
function hasLastingGap({ gaps = [], lastSettledAt, now }: Situation): boolean {
  const mayBeLate = lastSettledAt !== undefined && now.getTime() - lastSettledAt.getTime() < LEDGER_DELAY_MS;
  return gaps.some(gap => gap !== 0) && !mayBeLate;
}
