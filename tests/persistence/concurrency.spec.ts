import { randomUUID } from 'node:crypto';
import { LeasedIdempotencyStore } from '@payments-api/infrastructure/idempotency/leased-idempotency-store';
import { PostgresDatabase } from '@payments-api/infrastructure/persistence/postgres/postgres-database';
import { PostgresIdempotencyRecords } from '@payments-api/infrastructure/persistence/postgres/postgres-idempotency-records';
import { sleep, systemClock } from '@payments-api/infrastructure/system/system';
import { adminSettings, poolSettings, sql } from '@support/database';
import { newKey } from '@support/keys';
import { expect, test } from '@support/persistence-test';
import { faults, resetWireMock, userCalls } from '@support/wiremock';

test.describe('Concurrency (persistence)', () => {
  test.beforeEach(resetWireMock);

  test('20 simultaneous POST /users with one key: 1 row, 1 Mangopay call, 19 replays', async ({ request }) => {
    await faults.slow(300); // all 20 arrive while Mangopay is still working
    const key = newKey();
    const email = `${randomUUID()}@example.com`;
    const responses = await Promise.all(
      Array.from({ length: 20 }, () =>
        request.post('/users', {
          headers: { 'Idempotency-Key': key },
          data: { firstName: 'Ada', lastName: 'Lovelace', email },
        }),
      ),
    );

    expect(responses.map(r => r.status())).toEqual(Array.from({ length: 20 }, () => 201));
    expect(responses.filter(r => r.headers()['idempotent-replayed'] === 'true')).toHaveLength(19);
    expect(new Set(await Promise.all(responses.map(r => r.text()))).size).toBe(1);
    expect(await userCalls()).toHaveLength(1);
    const db = adminSettings('payments');
    expect(await sql(db, 'SELECT count(*)::int AS n FROM app.payers WHERE email = $1', [email])).toEqual([{ n: 1 }]);
    expect(await sql(db, 'SELECT status FROM app.idempotency_keys WHERE key = $1', [key])).toEqual([
      { status: 'completed' },
    ]);
  });

  test('a pool of 5 serves 20 slow calls: no connection is held while Mangopay works', async ({ database }) => {
    // a connection held during the work would make calls 6 to 20 fail: 1500 ms > the 1000 ms wait for the pool
    const db = new PostgresDatabase(poolSettings(database, { poolMax: 5, connectTimeoutMs: 1000 }), () => undefined);
    const store = new LeasedIdempotencyStore<number>({
      records: new PostgresIdempotencyRecords(db, 201),
      codec: { encode: n => n, decode: Number },
      clock: systemClock,
      sleep,
      policy: { leaseMs: 30_000, ttlMs: 60_000, waitMs: 5_000 },
    });
    let running = 0;
    let mostRunning = 0;
    const slowProvider = async () => {
      mostRunning = Math.max(mostRunning, ++running);
      await sleep(1500);
      return running--;
    };
    try {
      const outcomes = await Promise.all(
        Array.from({ length: 20 }, () => store.run(newKey(), 'a'.repeat(64), slowProvider)),
      );
      expect(outcomes.map(o => o.kind)).toEqual(Array.from({ length: 20 }, () => 'first'));
      expect(mostRunning).toBe(20);
    } finally {
      await db.close();
    }
  });
});
