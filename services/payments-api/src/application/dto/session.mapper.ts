import type { Account } from '../../domain/account/account.js';
import type { Actor } from './actor.js';
import type { SessionView } from './session.dto.js';

export const toActor = (account: Account): Actor =>
  account.role === 'user'
    ? { accountId: account.id, role: 'user', payerId: account.payerId }
    : { accountId: account.id, role: 'admin' };

export const toSessionView = (account: Account, expiresAt: Date): SessionView => ({
  ...toActor(account),
  email: account.email,
  expiresAt: expiresAt.toISOString(),
});
