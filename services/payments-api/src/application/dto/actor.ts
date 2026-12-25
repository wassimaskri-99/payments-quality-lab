import type { AdminAccount, UserAccount } from '../../domain/account/account.js';

/** Who asks, passed to every use case that must know what belongs to whom. */
export type Actor =
  | ({ readonly accountId: UserAccount['id'] } & Pick<UserAccount, 'role' | 'payerId'>)
  | ({ readonly accountId: AdminAccount['id'] } & Pick<AdminAccount, 'role'>);
