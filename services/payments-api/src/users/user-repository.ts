import type { User } from '../domain/user.js';

/** Storage of payers. In memory for the lab; the interface is what the service depends on. */
export interface UserRepository {
  save(user: User): void;
  find(id: string): User | undefined;
}

export class InMemoryUserRepository implements UserRepository {
  private readonly users = new Map<string, User>();

  save(user: User): void {
    this.users.set(user.id, user);
  }

  find(id: string): User | undefined {
    return this.users.get(id);
  }
}
