import { openUserAccount } from '../../domain/account/account.js';
import { LoginEmail, Password } from '../../domain/account/value-objects.js';
import { parseIdentity, type Payer, type PayerIdentity, registerPayer } from '../../domain/payer/payer.js';
import { ApplicationError } from '../application-error.js';
import type { CreateAccountCommand } from '../dto/account.dto.js';
import type { CreatePayerResult } from '../dto/payer.dto.js';
import { toPayerView } from '../dto/payer.mapper.js';
import type { RequestContext } from '../dto/request-context.js';
import type { AccountRepository } from '../ports/account-repository.js';
import type { IdempotencyStore } from '../ports/idempotency-store.js';
import type { PasswordHasher } from '../ports/password-hasher.js';
import type { PaymentProvider } from '../ports/payment-provider.js';
import type { Clock, IdGenerator } from '../ports/system.js';
import type { UnitOfWork } from '../ports/unit-of-work.js';
import type { ComparePassword } from './compare-password.js';
import { keyReused, oncePerKey, requireKey } from './once-per-key.js';
import { fromProvider } from './provider-call.js';

export interface CreateAccountDeps {
  readonly provider: PaymentProvider;
  readonly hasher: Pick<PasswordHasher, 'hash'>;
  readonly comparePassword: Pick<ComparePassword, 'execute' | 'forgetAttempts'>;
  readonly accounts: Pick<AccountRepository, 'findByEmail'>;
  readonly unitOfWork: UnitOfWork;
  readonly idempotency: IdempotencyStore<Payer>;
  readonly clock: Clock;
  readonly ids: Pick<IdGenerator, 'newPayerId' | 'newAccountId'>;
  /** Resolves once the admins of the environment are stored: before, somebody could take the e-mail of one of them. */
  readonly adminsUpToDate: () => Promise<void>;
}

interface Credentials {
  readonly email: LoginEmail;
  readonly password: Password;
}

const emailUsed = () => new ApplicationError('EMAIL_ALREADY_USED', 'An account already has this e-mail: sign in');

/** Use case: sign up. A payer at Mangopay, and the account of this payer, exactly once per idempotency key. */
export class CreateAccount {
  constructor(private readonly deps: CreateAccountDeps) {}

  async execute(cmd: CreateAccountCommand, ctx: RequestContext): Promise<CreatePayerResult> {
    const key = requireKey(cmd.idempotencyKey);
    const identity = parseIdentity(cmd);
    const credentials = { email: LoginEmail.parse(cmd.email), password: Password.choose(cmd.password) };
    await this.deps.adminsUpToDate();
    // without the password: a fast hash of it would be stored
    const content = ['account', identity.firstName, identity.lastName, identity.email];
    const { value, replayed } = await oncePerKey(this.deps.idempotency, key, content, () =>
      this.open(identity, credentials, { key, ctx }),
    );
    if (replayed && !(await this.isTheirPassword(credentials))) throw keyReused();
    return { payer: toPayerView(value), replayed };
  }

  /**
   * What can be refused comes before Mangopay; payer and account are then stored together. After a crash in between, the
   * same key gives the same Mangopay user again. A crash once they are stored, before the answer: the retry is told that
   * the e-mail is used, which is true, and the person can sign in.
   */
  private async open(
    identity: PayerIdentity,
    { email, password }: Credentials,
    { key, ctx }: { readonly key: string; readonly ctx: RequestContext },
  ): Promise<Payer> {
    const { accounts, hasher, provider, ids, clock, unitOfWork } = this.deps;
    if (await accounts.findByEmail(email)) throw emailUsed();
    const passwordHash = await hasher.hash(password);
    const { providerUserId } = await fromProvider(provider.createPayer(identity, key, ctx));
    const createdAt = clock.now();
    const payer = registerPayer(identity, { id: ids.newPayerId(), providerUserId }, createdAt);
    const account = openUserAccount({ id: ids.newAccountId(), email, passwordHash, payerId: payer.id, createdAt });
    return unitOfWork.run(async stores => {
      // created before by POST /users with this key: nobody proved that this payer is theirs
      if ((await stores.payers.save(payer)).id !== payer.id) throw keyReused();
      if (!(await stores.accounts.create(account))) throw emailUsed();
      return payer;
    });
  }

  /** A guess like a sign-in: it counts as one. */
  private async isTheirPassword({ email, password }: Credentials): Promise<boolean> {
    const { accounts, comparePassword } = this.deps;
    const account = await accounts.findByEmail(email);
    if (!account || !(await comparePassword.execute(email, password, account.passwordHash))) return false;
    await comparePassword.forgetAttempts(email);
    return true;
  }
}
