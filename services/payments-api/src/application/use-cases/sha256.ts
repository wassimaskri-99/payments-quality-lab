import { createHash } from 'node:crypto';

/** For what is random or not secret. Never for a password: too fast. */
export const sha256 = (content: string): string => createHash('sha256').update(content).digest('hex');
