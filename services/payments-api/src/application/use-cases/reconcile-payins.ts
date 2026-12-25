import type { Payin } from '../../domain/payin/payin.js';
import { ApplicationError } from '../application-error.js';
import type { RequestContext } from '../dto/request-context.js';
import type { PayinPosition } from '../ports/payin-repository.js';
import type { Clock } from '../ports/system.js';
import type { UnitOfWork } from '../ports/unit-of-work.js';
import type { SettlePayin } from './settle-payin.js';

export interface ReconcilePayinsDeps {
  readonly unitOfWork: UnitOfWork;
  readonly settlePayin: Pick<SettlePayin, 'execute'>;
  readonly clock: Clock;
  readonly newRequestId: () => string;
}

export interface ReconciliationPass {
  /** X-Request-Id of the calls to Mangopay and of the changes of this pass. */
  readonly requestId: string;
  readonly settled: number;
  /** Without the pay-ins unknown to Mangopay that a previous pass has already told. */
  readonly failures: readonly { readonly payinId: string; readonly error: unknown }[];
  /** Pay-ins of this pass that Mangopay does not know, told or not. */
  readonly unknown: number;
  /** Pay-ins without a result for so long that they are not read any more: somebody must look at them. */
  readonly abandoned: number;
}

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** The payment session of Mangopay lasts 15 minutes; its notification normally comes at once. */
const SETTLED_BY_THEN_MS = 20 * MINUTE_MS;
const GIVE_UP_AFTER_MS = 7 * DAY_MS;
/** Reads of one pass: bounds the calls to Mangopay. */
const MAX_READS = 100;
const FAILURES_IN_A_ROW = 3;

/** Mangopay answers, but not about this pay-in: the next one can be read. Anything else can fail them all. */
const concernsOnePayin = (error: unknown) => error instanceof ApplicationError && error.code === 'PROVIDER_REJECTED';
/** It will not change: no use telling it every 5 minutes for 7 days. */
const isUnknownAtProvider = (error: unknown) =>
  error instanceof ApplicationError && error.details['providerStatus'] === 404;

/**
 * Use case: read again at Mangopay the pay-ins whose result was never notified (docs/adr/0013). One call = one pass, one
 * pay-in at a time. A pass starts where the previous one ended, so that no pay-in keeps the next ones from being read.
 */
export class ReconcilePayins {
  private position: PayinPosition | undefined;
  /** Pay-ins already told as unknown to Mangopay, with their date of creation: forgotten when they are not read any more. */
  private readonly toldUnknown = new Map<string, Date>();

  constructor(private readonly deps: ReconcilePayinsDeps) {}

  /** `stop`: the pay-in being settled is finished, the next one is not read. */
  async execute(stop: AbortSignal): Promise<ReconciliationPass> {
    const { unitOfWork, clock, newRequestId } = this.deps;
    const now = clock.now().getTime();
    const from = new Date(now - GIVE_UP_AFTER_MS);
    const window = { from, to: new Date(now - SETTLED_BY_THEN_MS), after: this.position, limit: MAX_READS };
    const { unsettled, abandoned } = await unitOfWork.run(async ({ payins }) => ({
      unsettled: await payins.findUnsettled(window),
      abandoned: await payins.countUnsettledBefore(from),
    }));
    for (const [id, createdAt] of this.toldUnknown) if (createdAt < from) this.toldUnknown.delete(id);
    const requestId = newRequestId();
    const { read, ...result } = await this.settleEach(unsettled, { requestId }, stop);
    const everyPayinSeen = read === unsettled.length && unsettled.length < MAX_READS;
    this.position = everyPayinSeen ? undefined : (unsettled[read - 1] ?? this.position);
    return { requestId, abandoned, ...result };
  }

  private async settleEach(unsettled: readonly Payin[], ctx: RequestContext, stop: AbortSignal) {
    const failures: { payinId: string; error: unknown }[] = [];
    let [read, settled, unknown, failuresInARow] = [0, 0, 0, 0];
    for (const payin of unsettled) {
      if (stop.aborted || failuresInARow === FAILURES_IN_A_ROW) break;
      read++;
      try {
        if (await this.deps.settlePayin.execute(payin, ctx)) settled++;
        failuresInARow = 0;
      } catch (error) {
        if (!this.toldUnknown.has(payin.id) || !isUnknownAtProvider(error)) failures.push({ payinId: payin.id, error });
        if (isUnknownAtProvider(error)) {
          unknown++;
          this.toldUnknown.set(payin.id, payin.createdAt);
        }
        failuresInARow = concernsOnePayin(error) ? 0 : failuresInARow + 1;
      }
    }
    return { read, settled, unknown, failures };
  }
}
