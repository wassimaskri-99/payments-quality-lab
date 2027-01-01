import type { FastifyInstance } from 'fastify';
import { PostgresDatabase } from '@payments-api/infrastructure/persistence/postgres/postgres-database';
import { PostgresPendingEvents } from '@payments-api/infrastructure/persistence/postgres/postgres-outbox';
import { PostgresUnitOfWork } from '@payments-api/infrastructure/persistence/postgres/postgres-unit-of-work';
import { PostgresPayerRepository } from '@payments-api/infrastructure/persistence/postgres/postgres-payer-repository';
import { settlePayin } from '@payments-api/domain/payin/payin';
import type { PaymentEvent } from '@payments-api/domain/payment-event/payment-event';
import { buildApp } from '@payments-api/main/app';
import { loadConfig } from '@payments-api/main/config';
import { validateAgainst } from '@support/contract';
import { adminSettings, appSettings, poolSettings, sql } from '@support/database';
import { hookUrl, newResourceId } from '@support/events';
import { aContext, anEvent, aPayin } from '@support/payment-events';
import { expect, test } from '@support/persistence-test';
import { freePort, LANE } from '@support/ports';
import { ApiProcess } from '@support/service-process';
import { aPayer } from '@support/suites/payer-repository.suite';
import { TcpProxy } from '@support/tcp-proxy';

test.describe('Relay on PostgreSQL (persistence)', () => {
  let db: PostgresDatabase;
  let problems: string[];
  test.beforeEach(({ freshDatabase }) => {
    problems = [];
    db = new PostgresDatabase(poolSettings(freshDatabase), problem => problems.push(problem));
  });
  test.afterEach(() => db.close());

  const store = (events: PaymentEvent[]) =>
    new PostgresUnitOfWork(db).run(async ({ outbox }) => {
      for (const event of events) await outbox.add(event, aContext());
    });

  test('3 relays on 300 events of 30 resources: each event once, in order for each resource', async () => {
    const resources = Array.from({ length: 30 }, () => newResourceId());
    const events = resources.flatMap(rid => Array.from({ length: 10 }, (_, n) => anEvent(rid, n)));
    await store(events);
    const published: PaymentEvent[] = [];
    const relay = async () => {
      const pending = new PostgresPendingEvents(db);
      while ((await pending.backlog()).pending > 0) {
        await pending.publishBatch(7, async event => void published.push(event));
      }
    };
    await Promise.all([relay(), relay(), relay()]);

    expect(published).toHaveLength(300);
    for (const rid of resources) {
      expect(published.filter(e => e.resourceId === rid)).toEqual(events.filter(e => e.resourceId === rid));
    }
  });

  test('a relay that loses its connection in the middle of a batch loses no event and does not crash', async ({
    freshDatabase,
  }) => {
    const events = [anEvent(), anEvent(), anEvent()];
    await store(events);
    const pending = new PostgresPendingEvents(db);
    const sent: string[] = [];
    const interrupted = pending.publishBatch(10, async event => {
      sent.push(event.eventId);
      if (sent.length === 2) {
        await sql(
          adminSettings('postgres'),
          "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND state = 'idle in transaction'",
          [freshDatabase],
        );
      }
    });
    await expect(interrupted).rejects.toMatchObject({ code: 'STORAGE_UNAVAILABLE' });
    expect(problems).toContain('database connection lost');
    expect((await pending.backlog()).pending).toBe(3);

    await pending.publishBatch(10, async event => void sent.push(event.eventId));
    // at least once: what was sent before the crash is sent again, ledger-worker ignores it
    expect(new Set(sent)).toEqual(new Set(events.map(e => e.eventId)));
    expect((await pending.backlog()).pending).toBe(0);
  });

  test('the server ends a transaction left idle (relay cut from the network): its events are free again', async ({
    freshDatabase,
  }) => {
    await store([anEvent()]);
    const frozen = new PostgresDatabase(
      poolSettings(freshDatabase, { idleTransactionTimeoutMs: 200 }),
      () => undefined,
    );
    let unfreeze: (() => void) | undefined;
    const batch = new PostgresPendingEvents(frozen)
      .publishBatch(1, () => new Promise<void>(resolve => (unfreeze = resolve)))
      .catch((e: unknown) => e);
    await expect.poll(() => unfreeze).toBeDefined(); // the first relay holds the event
    const pending = new PostgresPendingEvents(db);
    await expect.poll(async () => (await pending.publishBatch(1, () => Promise.resolve())).published).toBe(1);
    unfreeze!();
    expect(await batch).toMatchObject({ code: 'STORAGE_UNAVAILABLE' });
    await frozen.close();
  });

  test('an event waits for the older one of its resource to be committed: published in that order', async () => {
    const older = anEvent();
    const next = anEvent(older.resourceId, 1);
    const unitOfWork = new PostgresUnitOfWork(db);
    let commitOlder!: () => void;
    const inserted = new Promise<void>(resolve => {
      void unitOfWork.run(async ({ outbox }) => {
        await outbox.add(older, aContext());
        resolve();
        await new Promise<void>(commit => (commitOlder = commit));
      });
    });
    await inserted;
    let nextStored = false;
    const storing = store([next]).then(() => (nextStored = true));
    const other = anEvent();
    await store([other]); // another resource does not wait
    const pending = new PostgresPendingEvents(db);
    const published: PaymentEvent[] = [];
    const relay = () => pending.publishBatch(10, async event => void published.push(event));
    await relay();
    expect(nextStored).toBe(false);
    commitOlder();
    await storing;
    await relay();
    await relay();
    expect(published).toEqual([other, older, next]);
  });

  test('published events are purged after the retention, pending ones never', async ({ freshDatabase }) => {
    const admin = adminSettings(freshDatabase);
    await store([anEvent()]);
    const pending = new PostgresPendingEvents(db);
    await pending.publishBatch(1, () => Promise.resolve());
    await store([anEvent()]);
    await sql(admin, "UPDATE app.outbox SET published_at = now() - interval '31 d' WHERE published_at IS NOT NULL");
    expect(await pending.purge(new Date(Date.now() - 30 * 86_400_000))).toBe(1);
    expect((await pending.backlog()).pending).toBe(1);
  });

  test('every status of a pay-in is in its history, with the request that caused it', async ({ freshDatabase }) => {
    const payer = await new PostgresPayerRepository(db).save(aPayer());
    const payin = aPayin(payer.id);
    const [created, settled] = [aContext(), aContext()];
    const unitOfWork = new PostgresUnitOfWork(db);
    await unitOfWork.run(({ payins }) => payins.create(payin, created));
    const later = new Date('2026-12-18T10:05:00.000Z');
    const failed = settlePayin(payin, { status: 'FAILED', failureCode: '101001' }, later);
    await unitOfWork.run(({ payins }) => payins.changeStatus(failed, 'CREATED', settled));
    await unitOfWork.run(({ payins }) => payins.changeStatus(failed, 'CREATED', aContext()));
    expect(
      await sql(
        adminSettings(freshDatabase),
        'SELECT payin_id, from_status, to_status, request_id, occurred_at FROM app.payin_status_history ORDER BY id',
      ),
    ).toEqual([
      {
        payin_id: payin.id,
        from_status: null,
        to_status: 'CREATED',
        request_id: created.requestId,
        occurred_at: payin.createdAt,
      },
      {
        payin_id: payin.id,
        from_status: 'CREATED',
        to_status: 'FAILED',
        request_id: settled.requestId,
        occurred_at: later,
      },
    ]);
  });
});

/** The API on this database, in this process; no broker unless `changes` gives one. */
const appOn = (database: string, port: number, changes: Record<string, string> = {}) =>
  buildApp(
    loadConfig({
      PERSISTENCE: 'postgres',
      DB_PORT: String(port),
      DB_NAME: database,
      DB_USER: appSettings(database).user,
      DB_PASSWORD: appSettings(database).password,
      DB_CONNECT_TIMEOUT_MS: '300',
      DB_QUERY_TIMEOUT_MS: '300',
      LOG: 'off',
      OUTBOX_POLL_INTERVAL_MS: '20',
      ...changes,
    }),
  );

test.describe('Webhook on PostgreSQL (persistence)', () => {
  let app: FastifyInstance;
  let proxy: TcpProxy;
  test.beforeEach(async ({ freshDatabase }) => {
    proxy = new TcpProxy(LANE.postgres);
    app = appOn(freshDatabase, await proxy.start(), { TEST_HOOKS: '1' }); // its bus in memory plays Kafka
  });
  test.afterEach(async () => {
    await app.close();
    await proxy.stop();
  });

  test('database down: 503 STORAGE_UNAVAILABLE, then the retry is accepted and published by the relay', async ({
    freshDatabase,
  }) => {
    const url = hookUrl({ EventType: 'PAYIN_NORMAL_SUCCEEDED', RessourceId: newResourceId(), Date: 1765980000 });
    proxy.down();
    const refused = await app.inject(url);
    expect(refused.statusCode).toBe(503);
    expect(validateAgainst('Error', refused.json())).toEqual([]);
    expect(refused.json().code).toBe('STORAGE_UNAVAILABLE');

    proxy.mode = 'up';
    expect((await app.inject(url)).json()).toEqual({ status: 'published' });
    const rows = () =>
      sql(
        adminSettings(freshDatabase),
        'SELECT published_at IS NOT NULL AS published, count(*)::int AS n FROM app.outbox GROUP BY 1',
      );
    // the relay also recovers by itself
    await expect.poll(rows, { timeout: 10_000 }).toEqual([{ published: true, n: 1 }]);
    expect((await app.inject(url)).json()).toEqual({ status: 'duplicate' });
  });
});

// Not in the group above: its own API has a bus, and its relay would publish the event.
test('Kafka unreachable: 200, the event is kept across a restart of the API, and /ready stays 200', async ({
  freshDatabase,
}) => {
  const kafkaDown = { KAFKA_BROKERS: '127.0.0.1:1', KAFKA_PUBLISH_TIMEOUT_MS: '300' };
  const first = appOn(freshDatabase, LANE.postgres, kafkaDown);
  const url = hookUrl({ EventType: 'PAYIN_NORMAL_SUCCEEDED', RessourceId: newResourceId(), Date: 1765980000 });
  const accepted = await first.inject(url);
  expect([accepted.statusCode, accepted.json()]).toEqual([200, { status: 'published' }]);
  const ready = await first.inject('/ready');
  expect(ready.statusCode).toBe(200);
  expect(validateAgainst('Ready', ready.json())).toEqual([]);
  await first.close();

  const second = appOn(freshDatabase, LANE.postgres, kafkaDown);
  expect((await second.inject(url)).json()).toEqual({ status: 'duplicate' });
  await second.close();
  expect(
    await sql(adminSettings(freshDatabase), 'SELECT count(*)::int AS n FROM app.outbox WHERE published_at IS NULL'),
  ).toEqual([{ n: 1 }]);
});

test('Kafka refuses the event of a resource that is an email: the log finds the event, without this email', async ({
  freshDatabase,
}) => {
  const lines: string[] = [];
  const { user, password } = appSettings(freshDatabase);
  const settings = {
    ...{ PERSISTENCE: 'postgres', DB_PORT: String(LANE.postgres), DB_NAME: freshDatabase, DB_USER: user },
    ...{ DB_PASSWORD: password, KAFKA_BROKERS: '127.0.0.1:1', KAFKA_PUBLISH_TIMEOUT_MS: '300' },
  };
  const app = buildApp(loadConfig(settings), { write: line => void lines.push(line) });
  // anybody can call the webhook, and chooses this id
  const email = 'ada@example.com';
  expect(
    (await app.inject(hookUrl({ EventType: 'DISPUTE_CREATED', RessourceId: email, Date: 1765980000 }))).statusCode,
  ).toBe(200);
  const told = () => lines.filter(line => line.includes('outbox not published'));
  await expect.poll(() => told().length, { timeout: 10_000 }).toBeGreaterThan(0);
  await app.close();
  expect(JSON.parse(told()[0]!)).toMatchObject({ eventId: expect.stringMatching(/^evt_/), attempts: 1 });
  expect(lines.join('')).not.toContain(email);
});

test('no KAFKA_BROKERS: no relay, and the metrics still say how many events wait, and for how long', async ({
  freshDatabase,
}) => {
  const db = new PostgresDatabase(poolSettings(freshDatabase), () => undefined);
  await new PostgresUnitOfWork(db).run(({ outbox }) => outbox.add(anEvent(), aContext()));
  await sql(adminSettings(freshDatabase), "UPDATE app.outbox SET created_at = now() - interval '2 minutes'");
  await db.close();
  const { user, password } = appSettings(freshDatabase);
  const metricsPort = await freePort();
  const app = buildApp(
    loadConfig({
      ...{ PERSISTENCE: 'postgres', DB_PORT: String(LANE.postgres), DB_NAME: freshDatabase, DB_USER: user },
      ...{ DB_PASSWORD: password, LOG: 'off', METRICS_PORT: String(metricsPort) },
    }),
  );
  await app.ready();
  const waiting = async () => {
    const text = await (await fetch(`http://127.0.0.1:${metricsPort}/metrics`)).text();
    const valueOf = (name: string) => Number(new RegExp(`^${name} (\\S+)$`, 'm').exec(text)?.[1]);
    return { pending: valueOf('outbox_pending'), old: valueOf('outbox_oldest_age_seconds') > 100 };
  };
  await expect.poll(waiting).toEqual({ pending: 1, old: true });
  await app.close();
});

test('no KAFKA_BROKERS: the API works and says that the events wait; they are tried once a broker is given', async ({
  freshDatabase,
}) => {
  const { user, password } = appSettings(freshDatabase);
  const settings = {
    ...{ PERSISTENCE: 'postgres', DB_PORT: String(LANE.postgres), DB_NAME: freshDatabase, DB_USER: user },
    ...{ DB_PASSWORD: password, LOG: 'on', OUTBOX_POLL_INTERVAL_MS: '20' },
  };
  const outbox = () =>
    sql<{ published: boolean; attempts: number }>(
      adminSettings(freshDatabase),
      'SELECT published_at IS NOT NULL AS published, attempts FROM app.outbox',
    );
  const api = new ApiProcess({ ...settings, KAFKA_BROKERS: '', IDEMPOTENCY_PURGE_INTERVAL_MS: '100' });
  await api.start();
  const resourceId = newResourceId();
  const url = hookUrl({ EventType: 'PAYIN_NORMAL_SUCCEEDED', RessourceId: resourceId, Date: 1765980000 });
  const answer = async (path: string) => {
    const res = await fetch(api.url + path);
    return [res.status, ((await res.json()) as { status: string }).status];
  };
  expect(await answer(url)).toEqual([200, 'published']);
  expect(await answer(url)).toEqual([200, 'duplicate']);
  expect(await answer('/ready')).toEqual([200, 'ready']);
  expect(await api.stop()).toBe(0); // the stop would have finished the batch of a relay
  expect(await outbox()).toEqual([{ published: false, attempts: 0 }]);
  expect(api.output).toContain('no KAFKA_BROKERS: the events wait in the outbox');

  // nobody listens there: a try is enough to know that this event is not forgotten
  await api.start({ KAFKA_BROKERS: '127.0.0.1:1', KAFKA_PUBLISH_TIMEOUT_MS: '300' });
  await expect.poll(async () => (await outbox())[0]!.attempts, { timeout: 10_000 }).toBeGreaterThan(0);
  await api.stop();
  // the line that finds an event Kafka does not take: which one, what it holds back, how many tries, since when
  const line = api.output.split('\n').find(text => text.includes('outbox not published'))!;
  expect(JSON.parse(line)).toMatchObject({
    ...{
      eventId: expect.stringMatching(/^evt_/),
      resourceId,
      requestId: expect.any(String),
      reason: expect.any(String),
    },
    ...{ attempts: 1, waitingSince: expect.stringMatching(/^\d{4}-/) },
  });
  expect(line).not.toContain('occurredAt'); // of the payload
});
