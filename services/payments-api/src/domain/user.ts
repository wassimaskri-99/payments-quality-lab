import { randomBytes } from 'node:crypto';

export interface NewUser {
  readonly firstName: string;
  readonly lastName: string;
  readonly email: string;
}

export interface User extends NewUser {
  readonly id: string;
  readonly providerUserId: string;
  readonly createdAt: string;
}

export const newUserId = (): string => `usr_${randomBytes(6).toString('hex')}`;
