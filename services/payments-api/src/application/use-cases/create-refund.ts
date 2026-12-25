import { AccountId, LoginEmail } from '../../domain/account/value-objects.js';
import { Money, PayinId } from '../../domain/payin/value-objects.js';
import { type Refund, refundObstacle, requestRefund } from '../../domain/refund/refund.js';
import { ApplicationError } from '../application-error.js';
import type { CreateRefundCommand, CreateRefundResult } from '../dto/refund.dto.js';
import { toRefundView } from '../dto/refund.mapper.js';
import type { RequestContext } from '../dto/request-context.js';
import type { Clock, IdGenerator } from '../ports/system.js';
import type { TransactionalStores, UnitOfWork } from '../ports/unit-of-work.js';
import { keyReused, requireKey } from './once-per-key.js';
import type { SendRefund } from './send-refund.js';

export interface CreateRefundDeps {
  /** false = closed here: a storage that forgets a refund cannot prevent a second one. */
  readonly enabled: boolean;
  readonly unitOfWork: UnitOfWork;
  readonly sendRefund: Pick<SendRefund, 'execute'>;
  readonly clock: Clock;
  readonly ids: Pick<IdGenerator, 'newRefundId'>;
  /** The refund is stored, its result is not known: it stays CREATED and keeps its amount. */
  readonly onUnknownResult: (refund: Refund, error: ApplicationError) => void;
}

const REFUSALS = {
  PAYIN_NOT_REFUNDABLE: 'This pay-in has not succeeded: there is nothing to refund',
  REFUND_EXCEEDS_PAYIN: 'More than what is left of this pay-in, refunds without a result included, or another currency',
} as const;

/**
 * Use case, for the admins: give back a part or all of a pay-in, once per idempotency key. The refund is stored before Mangopay
 * is asked (docs/adr/0015-refunds.md): after a crash or a lost answer, it is known, and never asked under another key.
 */
export class CreateRefund {
  constructor(private readonly deps: CreateRefundDeps) {}

  async execute(cmd: CreateRefundCommand, ctx: RequestContext): Promise<CreateRefundResult> {
    if (!this.deps.enabled) throw new ApplicationError('FORBIDDEN', 'Refunds are closed on this environment');
    const wanted = this.parse(cmd, ctx);
    const { refund, replayed } = await this.deps.unitOfWork.run(stores => reserve(wanted, stores));
    return { refund: toRefundView(replayed ? refund : await this.send(refund, ctx)), replayed };
  }

  /** An unknown result is no failure of the request: the refund is recorded, and its status says the rest. */
  private async send(refund: Refund, ctx: RequestContext): Promise<Refund> {
    try {
      return await this.deps.sendRefund.execute(refund, ctx);
    } catch (error) {
      if (!(error instanceof ApplicationError)) throw error;
      this.deps.onUnknownResult(refund, error);
      return refund;
    }
  }

  private parse(cmd: CreateRefundCommand, { requestId }: RequestContext): Refund {
    const requestKey = requireKey(cmd.idempotencyKey);
    if (!PayinId.is(cmd.payinId)) throw payinNotFound();
    return requestRefund({
      id: this.deps.ids.newRefundId(),
      payinId: cmd.payinId,
      amount: Money.create(cmd.amount.value, cmd.amount.currency),
      requestKey,
      requestedBy: {
        accountId: AccountId.parse(cmd.requestedBy.accountId),
        email: LoginEmail.parse(cmd.requestedBy.email),
      },
      requestId,
      createdAt: this.deps.clock.now(),
    });
  }
}

const payinNotFound = () => new ApplicationError('NOT_FOUND', 'Pay-in not found');

/** Step 1. The lock makes the refunds of one pay-in wait for each other: each one counts all those before it. */
async function reserve(wanted: Refund, { payins, refunds }: TransactionalStores) {
  const payin = await payins.lock(wanted.payinId);
  const known = await refunds.findByRequestKey(wanted.requestKey);
  if (known) {
    if (!isSameRequest(known, wanted)) throw keyReused();
    return { refund: known, replayed: true };
  }
  if (!payin) throw payinNotFound();
  const obstacle = refundObstacle(payin, await refunds.findByPayin(payin.id), wanted.amount);
  if (obstacle) throw new ApplicationError(obstacle, REFUSALS[obstacle]);
  // the key was free a moment ago: another request has just used it, for another pay-in (this one is locked)
  if (!(await refunds.create(wanted))) throw keyReused();
  return { refund: wanted, replayed: false };
}

const isSameRequest = (a: Refund, b: Refund): boolean =>
  a.payinId === b.payinId && a.amount.value === b.amount.value && a.amount.currency === b.amount.currency;
