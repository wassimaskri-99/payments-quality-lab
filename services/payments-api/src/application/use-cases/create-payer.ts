import { registerPayer, type Payer, type PayerIdentity } from '../../domain/payer/payer.js';
import { Email, PersonName } from '../../domain/payer/value-objects.js';
import type { CreatePayerCommand, CreatePayerResult } from '../dto/payer.dto.js';
import type { RequestContext } from '../dto/request-context.js';
import { toPayerView } from '../dto/payer.mapper.js';
import type { IdempotencyStore } from '../ports/idempotency-store.js';
import type { PayerRepository } from '../ports/payer-repository.js';
import type { PaymentProvider } from '../ports/payment-provider.js';
import type { Clock, IdGenerator } from '../ports/system.js';
import { oncePerKey, requireKey } from './once-per-key.js';
import { fromProvider } from './provider-call.js';

export interface CreatePayerDeps {
  readonly provider: PaymentProvider;
  readonly payers: PayerRepository;
  readonly idempotency: IdempotencyStore<Payer>;
  readonly clock: Clock;
  readonly ids: Pick<IdGenerator, 'newPayerId'>;
}

/** Use case: register a payer at Mangopay exactly once per idempotency key. */
export class CreatePayer {
  constructor(private readonly deps: CreatePayerDeps) {}

  async execute(cmd: CreatePayerCommand, ctx: RequestContext): Promise<CreatePayerResult> {
    const key = requireKey(cmd.idempotencyKey);
    const identity: PayerIdentity = {
      firstName: PersonName.parse(cmd.firstName, 'firstName'),
      lastName: PersonName.parse(cmd.lastName, 'lastName'),
      email: Email.parse(cmd.email),
    };
    const content = [identity.firstName, identity.lastName, identity.email];
    const { value, replayed } = await oncePerKey(this.deps.idempotency, key, content, () =>
      this.register(identity, key, ctx),
    );
    return { payer: toPayerView(value), replayed };
  }

  private async register(identity: PayerIdentity, key: string, ctx: RequestContext): Promise<Payer> {
    const { providerUserId } = await fromProvider(this.deps.provider.createPayer(identity, key, ctx));
    const payer = registerPayer(identity, { id: this.deps.ids.newPayerId(), providerUserId }, this.deps.clock.now());
    return this.deps.payers.save(payer);
  }
}
