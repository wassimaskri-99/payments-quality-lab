import type { FastifyReply, FastifyRequest } from 'fastify';

const NAME = 'session';
/** 32 bytes in base64url: anything else is not a token of ours. */
const SESSION = /^session=([A-Za-z0-9_-]{43})$/;
// Lax, not Strict: the way back from the payment page of Mangopay is a navigation from another site
const ATTRIBUTES = 'Path=/; HttpOnly; SameSite=Lax';

export interface SessionCookie {
  readonly write: (reply: FastifyReply, token: string) => void;
  readonly remove: (reply: FastifyReply) => void;
}

export const readSessionToken = (req: FastifyRequest): string | undefined =>
  req.headers.cookie
    ?.split(';')
    .map(pair => SESSION.exec(pair.trim())?.[1])
    .find(token => token !== undefined);

/** `secure: false` only for http on this machine. No Max-Age: the browser forgets it when it closes, the API before. */
export function sessionCookie({ secure }: { readonly secure: boolean }): SessionCookie {
  const attributes = `${ATTRIBUTES}${secure ? '; Secure' : ''}`;
  return {
    write: (reply, token) => void reply.header('Set-Cookie', `${NAME}=${token}; ${attributes}`),
    remove: reply => void reply.header('Set-Cookie', `${NAME}=; ${attributes}; Max-Age=0`),
  };
}
