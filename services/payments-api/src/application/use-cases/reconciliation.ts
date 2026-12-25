import { ApplicationError } from '../application-error.js';
import type { RequestContext } from '../dto/request-context.js';
import type { PageRequest, Position } from '../ports/page-request.js';
import type { Clock } from '../ports/system.js';

/** Operations whose result was never told. */
export interface Unsettled<T> {
  /** Those old enough to be read, and not given up; the oldest first, after `page.after`. */
  find(now: Date, page: PageRequest): Promise<readonly T[]>;
  /** Those without a result for so long that they are not read any more. */
  countAbandoned(now: Date): Promise<number>;
  /** Asks Mangopay about this one. true = it has got its result. */
  settle(item: T, ctx: RequestContext): Promise<boolean>;
  /** The oldest one that is still read. */
  readFrom(now: Date): Date;
}

export interface ReconciliationDeps {
  readonly clock: Clock;
  readonly newRequestId: () => string;
}

export interface ReconciliationPass {
  /** X-Request-Id of the calls to Mangopay and of the changes of this pass. */
  readonly requestId: string;
  readonly settled: number;
  /** Without those unknown to Mangopay that a previous pass has already told. */
  readonly failures: readonly { readonly id: string; readonly error: unknown }[];
  /** Those of this pass that Mangopay does not know, told or not. */
  readonly unknown: number;
  /** Somebody must look at them. */
  readonly abandoned: number;
}

/** Reads of one pass: bounds the calls to Mangopay. */
const MAX_READS = 100;
const FAILURES_IN_A_ROW = 3;

/** Mangopay refuses who asks, not only what is asked: a key withdrawn or a right missing refuses the next ones too. */
const ACCESS_REFUSED: readonly unknown[] = [401, 403];

const providerStatusOf = (error: unknown) =>
  error instanceof ApplicationError ? error.details['providerStatus'] : undefined;
/** Mangopay answers, but not about this one: the next one can be read. Anything else can fail them all. */
const concernsOne = (error: unknown) =>
  error instanceof ApplicationError &&
  error.code === 'PROVIDER_REJECTED' &&
  !ACCESS_REFUSED.includes(providerStatusOf(error));
/** It will not change: no use telling it every 5 minutes for 7 days. */
const isUnknownAtProvider = (error: unknown) => providerStatusOf(error) === 404;

/**
 * Asks Mangopay again about the operations whose result was never notified (docs/adr/0013). One call = one pass, one operation
 * at a time. A pass starts where the previous one ended, so that no operation keeps the next ones from being read.
 */
export class Reconciliation<T extends Position> {
  private position: Position | undefined;
  /** Already told as unknown to Mangopay, with their date of creation: forgotten when they are not read any more. */
  private readonly toldUnknown = new Map<string, Date>();

  constructor(
    private readonly unsettled: Unsettled<T>,
    private readonly deps: ReconciliationDeps,
  ) {}

  /** `stop`: the operation being settled is finished, the next one is not read. */
  async execute(stop: AbortSignal): Promise<ReconciliationPass> {
    const now = this.deps.clock.now();
    const items = await this.unsettled.find(now, { after: this.position, limit: MAX_READS });
    const abandoned = await this.unsettled.countAbandoned(now);
    const from = this.unsettled.readFrom(now);
    for (const [id, createdAt] of this.toldUnknown) if (createdAt < from) this.toldUnknown.delete(id);
    const requestId = this.deps.newRequestId();
    const { read, ...result } = await this.settleEach(items, { requestId }, stop);
    const everyOneSeen = read === items.length && items.length < MAX_READS;
    this.position = everyOneSeen ? undefined : (items[read - 1] ?? this.position);
    return { requestId, abandoned, ...result };
  }

  private async settleEach(items: readonly T[], ctx: RequestContext, stop: AbortSignal) {
    const failures: { id: string; error: unknown }[] = [];
    let [read, settled, unknown, failuresInARow] = [0, 0, 0, 0];
    for (const item of items) {
      if (stop.aborted || failuresInARow === FAILURES_IN_A_ROW) break;
      read++;
      try {
        if (await this.unsettled.settle(item, ctx)) settled++;
        failuresInARow = 0;
      } catch (error) {
        if (!this.toldUnknown.has(item.id) || !isUnknownAtProvider(error)) failures.push({ id: item.id, error });
        if (isUnknownAtProvider(error)) {
          unknown++;
          this.toldUnknown.set(item.id, item.createdAt);
        }
        failuresInARow = concernsOne(error) ? 0 : failuresInARow + 1;
      }
    }
    return { read, settled, unknown, failures };
  }
}
