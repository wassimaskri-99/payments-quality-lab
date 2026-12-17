import { ApiError } from '../errors.js';
import { type NewUser, type User, newUserId } from '../domain/user.js';
import { IDEMPOTENCY_KEY_PATTERN, IdempotencyStore } from '../idempotency/idempotency-store.js';
import { type MangopayClient, ProviderError } from '../providers/mangopay-client.js';
import type { UserRepository } from './user-repository.js';

export interface CreateUserResult {
  readonly user: User;
  readonly replayed: boolean;
}

/** Use cases on payers. Knows nothing about HTTP frameworks: it throws ApiError, the HTTP layer renders it. */
export class UserService {
  private readonly idempotency = new IdempotencyStore<User>();

  constructor(
    private readonly provider: MangopayClient,
    private readonly users: UserRepository,
  ) {}

  async create(input: NewUser, idempotencyKey: string | undefined): Promise<CreateUserResult> {
    if (!idempotencyKey || !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
      throw new ApiError(
        400,
        'IDEMPOTENCY_KEY_REQUIRED',
        'Header Idempotency-Key is required (16-64 chars: letters, digits, - or _)',
      );
    }
    const outcome = await this.idempotency.run(idempotencyKey, input, () =>
      this.createAtProvider(input, idempotencyKey),
    );
    if (outcome.kind === 'conflict') {
      throw new ApiError(422, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used with a different body');
    }
    return { user: outcome.value, replayed: outcome.kind === 'replay' };
  }

  get(id: string): User {
    const user = this.users.find(id);
    if (!user) throw new ApiError(404, 'NOT_FOUND', `User ${id} not found`);
    return user;
  }

  /** Test hook only (TEST_HOOKS=1): seeds a payer for Pact provider states. */
  seed(user: User): void {
    this.users.save(user);
  }

  private async createAtProvider(input: NewUser, idempotencyKey: string): Promise<User> {
    try {
      const mp = await this.provider.createNaturalUser(input, idempotencyKey);
      const user: User = {
        id: newUserId(),
        firstName: input.firstName,
        lastName: input.lastName,
        email: input.email,
        providerUserId: mp.Id,
        createdAt: new Date().toISOString(),
      };
      this.users.save(user);
      return user;
    } catch (e) {
      throw e instanceof ProviderError ? toApiError(e) : e;
    }
  }
}

function toApiError(e: ProviderError): ApiError {
  const headers = { 'Provider-Attempts': String(e.attempts) };
  if (e.kind === 'TIMEOUT') return new ApiError(504, 'PROVIDER_TIMEOUT', e.message, headers);
  if (e.kind === 'REJECTED') return new ApiError(502, 'PROVIDER_REJECTED', e.message, headers);
  return new ApiError(502, 'PROVIDER_UNAVAILABLE', e.message, headers);
}
