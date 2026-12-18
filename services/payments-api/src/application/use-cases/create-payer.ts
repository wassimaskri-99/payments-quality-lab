import { createHash } from 'node:crypto';
import { registerPayer, type Payer, type PayerIdentity } from '../../domain/payer/payer.js';
import { Email, PersonName } from '../../domain/payer/value-objects.js';
import { ApplicationError } from '../application-error.js';
import type { CreatePayerCommand, CreatePayerResult } from '../dto/payer.dto.js';
import type { RequestContext } from '../dto/request-context.js';
import { toPayerView } from '../dto/payer.mapper.js';
import type { IdempotencyStore } from '../ports/idempotency-store.js';
import type { PayerRepository } from '../ports/payer-repository.js';
import { type PaymentProvider, ProviderFailure } from '../ports/payment-provider.js';
import type { Clock, IdGenerator } from '../ports/system.js';

export const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{16,64}$/;

export interface CreatePayerDeps {
  readonly provider: PaymentProvider;
  readonly payers: PayerRepository;
  readonly idempotency: IdempotencyStore<Payer>;
  readonly clock: Clock;
  readonly ids: IdGenerator;
}

/** Use case: register a payer at Mangopay exactly once per idempotency key. */
export class CreatePayer {
  constructor(private readonly deps: CreatePayerDeps) {}

  async execute(cmd: CreatePayerCommand, ctx: RequestContext): Promise<CreatePayerResult> {
    const key = cmd.idempotencyKey;
    if (!key || !IDEMPOTENCY_KEY.test(key)) {
      throw new ApplicationError(
        'IDEMPOTENCY_KEY_REQUIRED',
        'Header Idempotency-Key is required (16-64 chars: letters, digits, - or _)',
      );
    }
    const identity: PayerIdentity = {
      firstName: PersonName.parse(cmd.firstName, 'firstName'),
      lastName: PersonName.parse(cmd.lastName, 'lastName'),
      email: Email.parse(cmd.email),
    };
    const outcome = await this.deps.idempotency.run(key, fingerprint(identity), () =>
      this.register(identity, key, ctx),
    );
    if (outcome.kind === 'conflict') {
      throw new ApplicationError(
        'IDEMPOTENCY_KEY_REUSED',
        'This Idempotency-Key was already used with a different body',
      );
    }
    if (outcome.kind === 'in_progress') {
      throw new ApplicationError(
        'IDEMPOTENCY_REQUEST_IN_PROGRESS',
        'The first request with this Idempotency-Key is still running, retry later',
        { retryAfterSeconds: Math.max(1, Math.ceil(outcome.retryAfterMs / 1000)) },
      );
    }
    return { payer: toPayerView(outcome.value), replayed: outcome.kind === 'replay' };
  }

  private async register(identity: PayerIdentity, key: string, ctx: RequestContext): Promise<Payer> {
    const { providerUserId } = await this.callProvider(identity, key, ctx);
    const payer = registerPayer(identity, { id: this.deps.ids.newPayerId(), providerUserId }, this.deps.clock.now());
    return this.deps.payers.save(payer);
  }

  private async callProvider(identity: PayerIdentity, key: string, ctx: RequestContext) {
    try {
      return await this.deps.provider.createPayer(identity, key, ctx);
    } catch (e) {
      if (!(e instanceof ProviderFailure)) throw e;
      const code =
        e.kind === 'TIMEOUT'
          ? 'PROVIDER_TIMEOUT'
          : e.kind === 'REJECTED'
            ? 'PROVIDER_REJECTED'
            : 'PROVIDER_UNAVAILABLE';
      throw new ApplicationError(code, e.message, { attempts: e.attempts });
    }
  }
}

/** Stable fingerprint of the request content (same identity -> same fingerprint). */
const fingerprint = (i: PayerIdentity): string =>
  createHash('sha256')
    .update(JSON.stringify([i.firstName, i.lastName, i.email]))
    .digest('hex');
