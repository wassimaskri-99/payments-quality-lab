import { RelayOutbox } from '@payments-api/application/use-cases/relay-outbox';
import { toMessage } from '@payments-api/infrastructure/messaging/payment-event.message';
import { RecordingEventPublisher, KafkaTransport } from '@payments-api/infrastructure/messaging/publishers';
import { PostgresDatabase } from '@payments-api/infrastructure/persistence/postgres/postgres-database';
import { PostgresPendingEvents } from '@payments-api/infrastructure/persistence/postgres/postgres-outbox';
import { PostgresUnitOfWork } from '@payments-api/infrastructure/persistence/postgres/postgres-unit-of-work';
import { adminSettings, appSettings, ledgerAppSettings, poolSettings, sql } from '@support/database';
import { hookUrl, newResourceId } from '@support/events';
import { createTopic, isolatedPrefix, kafkaClient, messagesOn } from '@support/kafka';
import { aContext, anEvent } from '@support/payment-events';
import { expect, test } from '@support/persistence-test';
import { RecordingMetrics } from '../unit/payments-api/fakes';
import { LANE } from '@support/ports';
import { ApiProcess, WorkerProcess } from '@support/service-process';
import { TcpProxy } from '@support/tcp-proxy';

// Kafka + PostgreSQL + real processes that are stopped, killed and cut from their dependencies.
// The project exists only when both are configured (playwright.config.ts).
const BROKER = process.env.KAFKA_BROKERS!.split(',')[0]!;
const TYPE = 'PAYIN_NORMAL_SUCCEEDED';
const DATE = 1765980000;

const databaseEnv = (settings: ReturnType<typeof appSettings>, port = LANE.postgres) => ({
  PERSISTENCE: 'postgres',
  DB_PORT: String(port),
  DB_NAME: settings.database,
  DB_USER: settings.user,
  DB_PASSWORD: settings.password,
});

test.describe('Outbox and ledger with Kafka and PostgreSQL', () => {
  test.describe.configure({ timeout: 90_000 });
  const processes: { stop(signal?: 'SIGKILL'): Promise<unknown> }[] = [];
  const proxies: TcpProxy[] = [];
  const started = async <T extends ApiProcess | WorkerProcess>(service: T): Promise<T> => {
    processes.push(service);
    await service.start();
    return service;
  };
  const proxyTo = async (port: number) => {
    const proxy = new TcpProxy(port);
    proxies.push(proxy);
    return { proxy, port: await proxy.start() };
  };
  test.afterEach(async () => {
    await Promise.all(processes.splice(0).map(p => p.stop()));
    await Promise.all(proxies.splice(0).map(p => p.stop()));
  });
  const processed = (database: string) =>
    sql<{ event_id: string; resource_id: string; occurred_at: Date }>(
      adminSettings(database),
      'SELECT event_id, resource_id, occurred_at FROM app.processed_events ORDER BY processed_at',
    );

  test('Kafka down: the webhook answers 200 and the event waits; Kafka back: published and recorded once', async ({
    freshDatabase,
    freshLedger,
  }) => {
    const KAFKA_TOPIC_PREFIX = isolatedPrefix();
    await started(
      new WorkerProcess({ ...databaseEnv(ledgerAppSettings(freshLedger)), KAFKA_BROKERS: BROKER, KAFKA_TOPIC_PREFIX }),
    );
    const kafka = await proxyTo(Number(BROKER.split(':')[1]));
    kafka.proxy.down();
    const api = await started(
      new ApiProcess({
        ...databaseEnv(appSettings(freshDatabase)),
        KAFKA_BROKERS: `127.0.0.1:${kafka.port}`,
        KAFKA_TOPIC_PREFIX,
      }),
    );
    const rid = newResourceId();
    const hook = await fetch(api.url + hookUrl({ EventType: TYPE, RessourceId: rid, Date: DATE }));
    expect([hook.status, await hook.json()]).toEqual([200, { status: 'published' }]);
    const outbox = () =>
      sql<{ published: boolean; attempts: number }>(
        adminSettings(freshDatabase),
        'SELECT published_at IS NOT NULL AS published, attempts FROM app.outbox',
      );
    await expect.poll(async () => (await outbox())[0]!.attempts, { timeout: 20_000 }).toBeGreaterThan(0);
    expect(await outbox()).toEqual([{ published: false, attempts: expect.any(Number) }]);

    kafka.proxy.mode = 'up';
    await expect.poll(async () => (await outbox())[0]!.published, { timeout: 30_000 }).toBe(true);
    await expect
      .poll(async () => (await processed(freshLedger)).map(e => e.resource_id), { timeout: 20_000 })
      .toEqual([rid]);
    // the ledger would hide a second message: count them on the topic, once the API has nothing left to send
    expect(await api.stop()).toBe(0);
    expect(await messagesOn(BROKER, `${KAFKA_TOPIC_PREFIX}payments.events`)).toBe(1);
  });

  test('events accepted without KAFKA_BROKERS are in the ledger once the API has a broker', async ({
    freshDatabase,
    freshLedger,
  }) => {
    const kafka = { KAFKA_BROKERS: BROKER, KAFKA_TOPIC_PREFIX: isolatedPrefix() };
    await started(new WorkerProcess({ ...databaseEnv(ledgerAppSettings(freshLedger)), ...kafka }));
    const api = await started(new ApiProcess({ ...databaseEnv(appSettings(freshDatabase)), KAFKA_BROKERS: '' }));
    const rid = newResourceId();
    for (const date of [DATE, DATE + 1]) {
      const hook = await fetch(api.url + hookUrl({ EventType: TYPE, RessourceId: rid, Date: date }));
      expect([hook.status, await hook.json()]).toEqual([200, { status: 'published' }]);
    }
    expect(await api.stop()).toBe(0);
    await api.start(kafka);
    await expect
      .poll(async () => (await processed(freshLedger)).map(e => e.occurred_at.getTime() / 1000), { timeout: 20_000 })
      .toEqual([DATE, DATE + 1]);
  });

  test('PERSISTENCE=memory, Kafka down: the webhook answers 503 and keeps nothing; Kafka back: the retry is published once', async () => {
    const KAFKA_TOPIC_PREFIX = isolatedPrefix();
    await createTopic(BROKER, `${KAFKA_TOPIC_PREFIX}payments.events`);
    const kafka = await proxyTo(Number(BROKER.split(':')[1]));
    const env = { PERSISTENCE: 'memory', KAFKA_BROKERS: `127.0.0.1:${kafka.port}`, KAFKA_TOPIC_PREFIX };
    const api = await started(new ApiProcess(env));
    const url = api.url + hookUrl({ EventType: TYPE, RessourceId: newResourceId(), Date: DATE });
    const call = async (path: string) => {
      const res = await fetch(path);
      const { status, code } = (await res.json()) as { status?: string; code?: string };
      return [res.status, code ?? status];
    };

    kafka.proxy.down();
    expect(await call(url)).toEqual([503, 'EVENT_BUS_UNAVAILABLE']);
    expect(await call(`${api.url}/ready`)).toEqual([503, 'NOT_READY']);
    await api.stop(); // nothing was accepted: a restart loses nothing
    await api.start();
    kafka.proxy.mode = 'up';
    await expect.poll(() => call(url), { timeout: 20_000 }).toEqual([200, 'published']);
    expect(await call(url)).toEqual([200, 'duplicate']);
    expect(await call(`${api.url}/ready`)).toEqual([200, 'ready']);
    expect(await api.stop()).toBe(0);
    expect(await messagesOn(BROKER, `${KAFKA_TOPIC_PREFIX}payments.events`)).toBe(1);
  });

  test('KPI: outbox_pending and outbox_oldest_age_seconds rise while Kafka is down, and fall to 0 when it is back', async ({
    freshDatabase,
  }) => {
    const topic = `${isolatedPrefix()}payments.events`;
    await createTopic(BROKER, topic);
    const kafka = await proxyTo(Number(BROKER.split(':')[1]));
    const db = new PostgresDatabase(poolSettings(freshDatabase), () => undefined);
    const transport = new KafkaTransport({ brokers: [`127.0.0.1:${kafka.port}`], topic, publishTimeoutMs: 1000 });
    const metrics = new RecordingMetrics();
    const relay = new RelayOutbox({
      pendingEvents: new PostgresPendingEvents(db),
      publisher: new RecordingEventPublisher(transport, topic),
      metrics,
      batchSize: 10,
    });
    const gauges = () =>
      ['outbox_pending', 'outbox_oldest_age_seconds'].map(
        name => metrics.recorded.filter(m => m.name === name).at(-1)!.value,
      ) as [number, number];
    const accept = () => new PostgresUnitOfWork(db).run(({ outbox }) => outbox.add(anEvent(), aContext()));

    kafka.proxy.down();
    await accept();
    await relay.execute();
    const [pending, age] = gauges();
    expect(pending).toBe(1);
    await accept();
    await relay.execute();
    expect(gauges()[0]).toBe(2);
    expect(gauges()[1]).toBeGreaterThan(age);

    kafka.proxy.mode = 'up';
    await expect.poll(async () => (await relay.execute()) && gauges(), { timeout: 20_000 }).toEqual([0, 0]);
    expect(await messagesOn(BROKER, topic)).toBe(2);
    await transport.close();
    await db.close();
  });

  test('two events say the same pay-in succeeded: both are processed, one credit, and one line in the log', async ({
    freshLedger,
  }) => {
    const KAFKA_TOPIC_PREFIX = isolatedPrefix();
    const topic = `${KAFKA_TOPIC_PREFIX}payments.events`;
    const worker = await started(
      new WorkerProcess({ ...databaseEnv(ledgerAppSettings(freshLedger)), KAFKA_BROKERS: BROKER, KAFKA_TOPIC_PREFIX }),
    );
    const payin = { payinId: 'pay_0123456789ab', status: 'SUCCEEDED', amount: { value: 2500, currency: 'EUR' } };
    const producer = kafkaClient(BROKER).producer();
    await producer.connect();
    await producer.send({
      topic,
      messages: ['a', 'b'].map(id => {
        const event = anEvent('payin_m_1');
        const value = JSON.stringify({ ...toMessage(event), eventId: `evt_${id.repeat(24)}`, payin });
        return { partition: 0, key: 'payin_m_1', value };
      }),
    });
    await producer.disconnect();
    await expect
      .poll(async () => (await fetch(`${worker.url}/stats`)).json(), { timeout: 30_000 })
      .toEqual({ processed: 2, duplicates: 0, deadLettered: 0 });
    expect(await sql(adminSettings(freshLedger), 'SELECT event_id, payin_id FROM app.ledger_entries')).toEqual([
      { event_id: `evt_${'a'.repeat(24)}`, payin_id: payin.payinId },
    ]);
    expect(await worker.stop()).toBe(0);
    const lines = worker.output.split('\n').filter(l => l.includes('already-credited by another event'));
    expect(lines.map(l => JSON.parse(l))).toEqual([
      expect.objectContaining({ level: 'warn', partition: 0, offset: '1' }),
    ]);
  });

  test('API killed in the middle of the relay: no event lost, duplicates absorbed by the ledger, order kept', async ({
    freshDatabase,
    freshLedger,
  }) => {
    const KAFKA_TOPIC_PREFIX = isolatedPrefix();
    const kafka = { KAFKA_BROKERS: BROKER, KAFKA_TOPIC_PREFIX };
    const worker = await started(new WorkerProcess({ ...databaseEnv(ledgerAppSettings(freshLedger)), ...kafka }));
    // 40 resources x 15 events, as the webhook would have stored them
    await sql(
      adminSettings(freshDatabase),
      `INSERT INTO app.outbox (aggregate_id, event_type, payload, headers, created_at)
       SELECT 'payin_m_' || r, $1,
              jsonb_build_object('eventId', 'evt_' || left(md5(r || '-' || n), 24), 'type', $1::text,
                'resourceId', 'payin_m_' || r, 'occurredAt', to_char(timestamp '2026-12-18' + n * interval '1 s', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                'receivedAt', '2026-12-18T10:00:00.000Z', 'source', 'mangopay-webhook'),
              jsonb_build_object('content-type', 'application/json', 'x-request-id', gen_random_uuid()),
              now() + n * interval '1 ms'
       FROM generate_series(1, 40) AS r, generate_series(1, 15) AS n`,
      [TYPE],
    );
    const api = new ApiProcess({ ...databaseEnv(appSettings(freshDatabase)), ...kafka });
    await started(api);
    await expect.poll(async () => (await processed(freshLedger)).length, { intervals: [10] }).toBeGreaterThan(0);
    await api.stop('SIGKILL');
    const pending = async () =>
      (
        await sql<{ n: number }>(
          adminSettings(freshDatabase),
          'SELECT count(*)::int AS n FROM app.outbox WHERE published_at IS NULL',
        )
      )[0]!.n;
    expect(await pending()).toBeGreaterThan(0); // really interrupted

    await api.start();
    await expect.poll(pending, { timeout: 40_000 }).toBe(0);
    await expect.poll(async () => (await processed(freshLedger)).length, { timeout: 20_000 }).toBe(600);
    // what the killed relay had sent without marking it was sent again, and ignored
    const onKafka = await messagesOn(BROKER, `${KAFKA_TOPIC_PREFIX}payments.events`);
    const stats = async () => (await (await fetch(`${worker.url}/stats`)).json()) as Record<string, number>;
    await expect.poll(stats).toEqual({ processed: 600, duplicates: onKafka - 600, deadLettered: 0 });
    const lastSeen = new Map<string, number>();
    for (const { resource_id, occurred_at } of await processed(freshLedger)) {
      expect(occurred_at.getTime()).toBeGreaterThan(lastSeen.get(resource_id) ?? 0);
      lastSeen.set(resource_id, occurred_at.getTime());
    }
  });

  test('ledger database down: the event waits in Kafka, then is recorded once with its credit', async ({
    freshLedger,
  }) => {
    const KAFKA_TOPIC_PREFIX = isolatedPrefix();
    const database = await proxyTo(LANE.postgres);
    const worker = await started(
      new WorkerProcess({
        ...databaseEnv(ledgerAppSettings(freshLedger), database.port),
        KAFKA_BROKERS: BROKER,
        KAFKA_TOPIC_PREFIX,
        DB_QUERY_TIMEOUT_MS: '300',
      }),
    );
    database.proxy.down();
    const rid = newResourceId();
    const event = (id: string, changes: object = {}) => ({
      eventId: `evt_${id.repeat(24)}`,
      type: TYPE,
      resourceId: rid,
      occurredAt: '2026-12-18T10:00:00.000Z',
      receivedAt: '2026-12-18T10:00:01.000Z',
      source: 'mangopay-webhook',
      payin: { payinId: 'pay_0123456789ab', status: 'SUCCEEDED', amount: { value: 2500, currency: 'EUR' } },
      ...changes,
    });
    const impossible = 'nul\0'; // valid for the JSON Schema, refused by PostgreSQL
    const producer = kafkaClient(BROKER).producer();
    await producer.connect();
    await producer.send({
      topic: `${KAFKA_TOPIC_PREFIX}payments.events`,
      messages: [
        {
          partition: 0,
          key: impossible,
          value: JSON.stringify(event('a', { resourceId: impossible })),
          headers: { 'x-request-id': '7d9f1e2a-4b6c-4d8e-a0f1-b2c3d4e5f6a7' },
        },
        { partition: 0, key: rid, value: JSON.stringify(event('b')) },
      ],
    });
    await producer.disconnect();
    await expect.poll(async () => (await fetch(`${worker.url}/entries`)).status).toBe(503);
    expect(await (await fetch(`${worker.url}/stats`)).json()).toEqual({ processed: 0, duplicates: 0, deadLettered: 0 });

    database.proxy.mode = 'up';
    // the impossible event goes to the DLQ instead of blocking the partition
    await expect
      .poll(async () => (await fetch(`${worker.url}/stats`)).json(), { timeout: 60_000 })
      .toEqual({ processed: 1, duplicates: 0, deadLettered: 1 });
    expect(
      await sql(adminSettings(freshLedger), 'SELECT event_id, amount_cents, direction FROM app.ledger_entries'),
    ).toEqual([{ event_id: `evt_${'b'.repeat(24)}`, amount_cents: '2500', direction: 'credit' }]);
    expect(await worker.stop()).toBe(0);
    const line = worker.output.split('\n').find(l => l.includes('dead letter'));
    expect(JSON.parse(line ?? '{}')).toMatchObject({
      reason: expect.stringMatching(/SQLSTATE 22/),
      partition: 0,
      offset: '0',
      requestId: '7d9f1e2a-4b6c-4d8e-a0f1-b2c3d4e5f6a7',
    });
  });
});
