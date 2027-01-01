import { spawnSync } from 'node:child_process';
import { expect, test } from '@playwright/test';
import { Password } from '@payments-api/domain/account/value-objects';
import { BoundedQueue } from '@payments-api/infrastructure/security/bounded-queue';
import { isPasswordHash, ScryptPasswordHasher } from '@payments-api/infrastructure/security/scrypt-password-hasher';

const PASSWORD = Password.choose('a sentence is easier');

test.describe('ScryptPasswordHasher (unit, real scrypt)', () => {
  test('a hash is not the password, has its own salt, and recognises only its password', async () => {
    const hasher = new ScryptPasswordHasher();
    const [first, second] = await Promise.all([hasher.hash(PASSWORD), hasher.hash(PASSWORD)]);
    expect(first).toMatch(/^scrypt:16384:8:5:[A-Za-z0-9_-]{22}:[A-Za-z0-9_-]{43}$/);
    expect(first).not.toBe(second);
    expect(await hasher.verify(PASSWORD, first)).toBe(true);
    expect(await hasher.verify(PASSWORD, second)).toBe(true);
    expect(await hasher.verify(Password.typed('a sentence is easie'), first)).toBe(false);
  });

  test('a known hash: the format does not change without us knowing', async () => {
    // scrypt(password, salt = 16 zero bytes, N=16384 r=8 p=5, 32 bytes), computed with Python's hashlib
    const known = 'scrypt:16384:8:5:AAAAAAAAAAAAAAAAAAAAAA:fDfUrx-VcMAz9rzqqpgMiBLlWR8D_kG5XCJyWEw6rE4';
    expect(await new ScryptPasswordHasher().verify(PASSWORD, known)).toBe(true);
  });

  test('nobody to compare with: the same scrypt is done, and the answer is no', async () => {
    const hasher = new ScryptPasswordHasher();
    const waiting = Array.from({ length: 22 }, () => hasher.verify(PASSWORD, undefined));
    await expect(hasher.verify(PASSWORD, undefined)).rejects.toMatchObject({ code: 'TOO_MANY_ATTEMPTS' }); // it queues too
    expect(new Set(await Promise.all(waiting))).toEqual(new Set([false]));
  });

  test('what runs at the turn of a call: before its scrypt, never for a refused call, and its failure is the answer', async () => {
    const hasher = new ScryptPasswordHasher();
    const turns: number[] = [];
    const verify = (i: number) => hasher.verify(PASSWORD, undefined, async () => void turns.push(i));
    const accepted = Array.from({ length: 22 }, (_, i) => verify(i));
    await expect(verify(22)).rejects.toMatchObject({ code: 'TOO_MANY_ATTEMPTS' });
    expect(turns).toEqual([0, 1]); // the others wait
    await Promise.all(accepted);
    expect(turns).toEqual(Array.from({ length: 22 }, (_, i) => i));
    const refused = Array.from({ length: 5 }, () =>
      hasher.verify(PASSWORD, undefined, () => Promise.reject(new Error('not allowed'))),
    );
    for (const { status } of await Promise.allSettled(refused)) expect(status).toBe('rejected');
    await expect(refused[0]).rejects.toThrow('not allowed');
    expect(await verify(23)).toBe(false); // their places are free again
  });

  test('a stored hash that is not one is our fault: an error that does not repeat it', async () => {
    const reading = new ScryptPasswordHasher().verify(PASSWORD, 'plain-text-password');
    await expect(reading).rejects.toThrow(/^Stored password hash is unreadable$/);
  });

  for (const [hash, ok] of [
    [`scrypt:16384:8:5:${'A'.repeat(22)}:${'A'.repeat(43)}`, true],
    [`scrypt:16:8:5:${'A'.repeat(22)}:${'A'.repeat(43)}`, false], // too fast to protect anything
    [`scrypt:16384:8:5:${'A'.repeat(21)}:${'A'.repeat(43)}`, false],
    [`scrypt:16384:8:5:${'A'.repeat(22)}:${'A'.repeat(43)}\n`, false],
    ['', false],
  ] as const) {
    test(`${JSON.stringify(hash.slice(0, 20))}… (${hash.length} characters) ${ok ? 'is' : 'is not'} a hash`, () => {
      expect(isPasswordHash(hash)).toBe(ok);
    });
  }
});

test.describe('Queue of the hashes (unit)', () => {
  /** Works that end when the test says so. */
  function works() {
    const started: (() => void)[] = [];
    const work = () => new Promise<string>(resolve => started.push(() => resolve('done')));
    return { started, work };
  }
  const tick = () => new Promise(resolve => setImmediate(resolve));

  test('23 works at once: 2 run, 20 wait, the last one is refused at once with a delay to try again', async () => {
    const queue = new BoundedQueue({ running: 2, waiting: 20, retryAfterSeconds: 2 });
    const { started, work } = works();
    const accepted = Array.from({ length: 22 }, () => queue.run(work));
    await expect(queue.run(work)).rejects.toMatchObject({
      code: 'TOO_MANY_ATTEMPTS',
      details: { retryAfterSeconds: 2 },
    });
    expect(started).toHaveLength(2);
    for (let done = 0; done < 22; done++) {
      started[done]!();
      await tick();
      expect(started).toHaveLength(Math.min(done + 3, 22)); // one ends, one begins
    }
    expect(await Promise.all(accepted)).toEqual(Array.from({ length: 22 }, () => 'done'));
    started.length = 0;
    void queue.run(work);
    expect(started).toHaveLength(1); // free again
  });

  test('a work that fails gives its place back', async () => {
    const queue = new BoundedQueue({ running: 1, waiting: 0, retryAfterSeconds: 1 });
    await expect(queue.run(() => Promise.reject(new Error('broken')))).rejects.toThrow('broken');
    expect(await queue.run(async () => 'next')).toBe('next');
  });
});

test.describe('npm run password:hash (unit, real process)', () => {
  const hashOf = (input: string) =>
    spawnSync(process.execPath, ['--import', 'tsx', 'services/payments-api/src/main/hash-password.ts'], {
      input,
      encoding: 'utf8',
    });

  test('reads the password on stdin, without its new line, and writes its hash only', async () => {
    const { stdout, status } = hashOf(`${PASSWORD}\n`);
    expect(status).toBe(0);
    expect(isPasswordHash(stdout.trimEnd())).toBe(true);
    expect(await new ScryptPasswordHasher().verify(PASSWORD, stdout.trimEnd())).toBe(true);
  });

  test('a password too short: exit 1, the reason, not the password', () => {
    const { stdout, stderr, status } = hashOf('hunter2');
    expect([status, stdout]).toEqual([1, '']);
    expect(stderr).toContain('A password has 12 to 128 characters');
    expect(stderr).not.toContain('hunter2');
  });
});
