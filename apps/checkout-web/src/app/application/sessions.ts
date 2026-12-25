import type { Session } from '../domain/session';
import type { AccountsGateway, Credentials } from './accounts-gateway';
import { resultOf, type Result } from './result';
import type { TabMemory } from './tab-memory';

/** Use case: open a session. What the tab remembers of somebody else is forgotten. */
export class SignIn {
  constructor(
    private readonly gateway: AccountsGateway,
    private readonly memory: TabMemory,
  ) {}

  async execute({ email, password }: Credentials): Promise<Result<Session>> {
    const result = await resultOf(this.gateway.signIn({ email: email.trim(), password }));
    if (result.kind === 'done') this.memory.belongsTo(result.value.accountId);
    return result;
  }
}

/** Use case: who is signed in, undefined when nobody is. */
export class ReadSession {
  constructor(
    private readonly gateway: AccountsGateway,
    private readonly memory: TabMemory,
  ) {}

  async execute(): Promise<Result<Session | undefined>> {
    const result = await resultOf(this.gateway.readSession());
    if (result.kind === 'done' && result.value) this.memory.belongsTo(result.value.accountId);
    return result;
  }
}

/** Use case: end the session. Until the API has said yes, the person is still signed in and nothing is forgotten. */
export class SignOut {
  constructor(
    private readonly gateway: AccountsGateway,
    private readonly memory: TabMemory,
  ) {}

  async execute(): Promise<Result<void>> {
    const result = await resultOf(this.gateway.signOut());
    if (result.kind === 'done') this.memory.clear();
    return result;
  }
}
