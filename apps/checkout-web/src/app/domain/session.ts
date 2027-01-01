/** Who is signed in. A user is one payer; an admin is none, and cannot pay. */
export type Session =
  | { readonly role: 'user'; readonly accountId: string; readonly email: string; readonly payerId: string }
  | { readonly role: 'admin'; readonly accountId: string; readonly email: string };

export type Role = Session['role'];

const OUR_SPACES = /^\/(espace|admin)(?:[/?]|$)/;

/**
 * Where to go after the sign-in, from the address of the page: anybody can write it. Only a path of the two spaces is
 * followed, never another site ("//example.com", "/\example.com").
 */
export const returnPath = (raw: unknown): string | undefined =>
  typeof raw === 'string' && OUR_SPACES.test(raw) ? raw : undefined;
