import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { PasswordHasher } from '../../application/ports/password-hasher.js';
import type { Password } from '../../domain/account/value-objects.js';
import { BoundedQueue } from './bounded-queue.js';

// 16 MiB and 164 ms on the lab machine (docs/adr/0014-accounts-sessions-authorisation.md)
const COST = { N: 16_384, r: 8, p: 5 };
const SALT_BYTES = 16;
const HASH_BYTES = 32;
/** Two at once: the four threads of Node also serve DNS and files. 22 hashes last about 2 s. */
const LIMITS = { running: 2, waiting: 20, retryAfterSeconds: 2 };

const PREFIX = `scrypt:${COST.N}:${COST.r}:${COST.p}`;
/** Base64url and no "$", which docker compose would expand. Another cost will come with the code that reads both. */
const FORMAT = new RegExp(`^${PREFIX}:[A-Za-z0-9_-]{22}:[A-Za-z0-9_-]{43}$`);

export const isPasswordHash = (raw: string): boolean => FORMAT.test(raw);

/** Compared with when there is no account: no password gives it. */
const NOBODY = `${PREFIX}:${'A'.repeat(22)}:${'A'.repeat(43)}`;

const derive = (password: Password, salt: Buffer): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    scrypt(password, salt, HASH_BYTES, COST, (error, key) => (error ? reject(error) : resolve(key)));
  });

export class ScryptPasswordHasher implements PasswordHasher {
  private readonly queue = new BoundedQueue(LIMITS);

  async hash(password: Password): Promise<string> {
    const salt = randomBytes(SALT_BYTES);
    const key = await this.queue.run(() => derive(password, salt));
    return [PREFIX, salt.toString('base64url'), key.toString('base64url')].join(':');
  }

  async verify(password: Password, hash: string = NOBODY, onTurn?: () => Promise<void>): Promise<boolean> {
    if (!isPasswordHash(hash)) throw new Error('Stored password hash is unreadable');
    const [salt = '', expected = ''] = hash.split(':').slice(-2);
    const key = await this.queue.run(async () => {
      await onTurn?.();
      return derive(password, Buffer.from(salt, 'base64url'));
    });
    return timingSafeEqual(key, Buffer.from(expected, 'base64url'));
  }
}
