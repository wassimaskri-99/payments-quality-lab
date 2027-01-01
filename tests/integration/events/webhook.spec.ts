import { test, expect, type APIRequestContext } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { validateAgainst } from '@support/contract';
import { KAFKA_BROKERS, eventSchemaErrors, hookUrl, newResourceId } from '@support/events';
import { TOPIC } from '@support/ports';

// Webhook -> event, checked through what payments-api published (works with or without Kafka).
const DATE = 1765980000; // 2025-12-17T14:00:00Z

test.describe('Mangopay webhook -> payments.events', () => {
  const pending = async (request: APIRequestContext) =>
    ((await (await request.get('/__test/outbox')).json()) as { pending: number }).pending;
  /** Waits until the relay has nothing left to publish. */
  const relayed = (request: APIRequestContext) => expect.poll(() => pending(request), { timeout: 15_000 }).toBe(0);

  test.beforeEach(async ({ request }) => {
    await request.put('/__test/event-bus', { data: { down: false } });
    await relayed(request); // events of the previous tests
    await request.delete('/__test/published');
  });
  test.afterEach(async ({ request }) => {
    await request.put('/__test/event-bus', { data: { down: false } });
  });

  interface Published {
    key: string;
    topic: string;
    headers: Record<string, string>;
    value: { type: string; eventId: string } & Record<string, unknown>;
  }
  /** What the relay published for this resource, once the outbox is empty. */
  const published = async (request: APIRequestContext, resourceId: string) => {
    await relayed(request);
    return publishedSoFar(request, resourceId);
  };
  const publishedSoFar = async (request: APIRequestContext, resourceId: string) =>
    ((await (await request.get('/__test/published')).json()) as Published[]).filter(e => e.key === resourceId);

  test('a payin-succeeded notification is published once, keyed by resource, matching the event schema', async ({
    request,
  }) => {
    const rid = newResourceId();
    const res = await request.get(hookUrl({ EventType: 'PAYIN_NORMAL_SUCCEEDED', RessourceId: rid, Date: DATE }));
    expect(res.status()).toBe(200);
    expect(validateAgainst('HookAck', await res.json())).toEqual([]);
    expect((await res.json()).status).toBe('published');

    const events = await published(request, rid);
    expect(events).toHaveLength(1);
    const [event] = events;
    // with a broker the topic carries the lane prefix (KAFKA_TOPIC_PREFIX); the in-memory bus keeps the plain name
    expect(event!.topic).toBe(KAFKA_BROKERS ? TOPIC : 'payments.events');
    expect(eventSchemaErrors(event!.value)).toEqual([]);
    expect(event!.value).toMatchObject({
      type: 'PAYIN_NORMAL_SUCCEEDED',
      resourceId: rid,
      occurredAt: '2025-12-17T14:00:00.000Z',
      source: 'mangopay-webhook',
    });
  });

  test('the published event carries the X-Request-Id of the webhook call in its x-request-id header', async ({
    request,
  }) => {
    const id = randomUUID();
    const rid = newResourceId();
    const url = hookUrl({ EventType: 'PAYIN_NORMAL_SUCCEEDED', RessourceId: rid, Date: DATE });
    expect((await request.get(url, { headers: { 'X-Request-Id': id } })).status()).toBe(200);
    const [event] = await published(request, rid);
    expect(event!.headers).toEqual({ 'content-type': 'application/json', 'x-request-id': id });
  });

  test('Mangopay retries the same notification: second call is acknowledged as duplicate, nothing new published', async ({
    request,
  }) => {
    const rid = newResourceId();
    const url = hookUrl({ EventType: 'PAYIN_NORMAL_SUCCEEDED', RessourceId: rid, Date: DATE });
    await request.get(url);
    const again = await request.get(url);
    expect(again.status()).toBe(200);
    expect((await again.json()).status).toBe('duplicate');
    expect(await published(request, rid)).toHaveLength(1);
  });

  test('5 identical notifications at the same time publish a single event', async ({ request }) => {
    const rid = newResourceId();
    const url = hookUrl({ EventType: 'PAYIN_NORMAL_SUCCEEDED', RessourceId: rid, Date: DATE });
    const statuses = await Promise.all(Array.from({ length: 5 }, () => request.get(url).then(r => r.status())));
    expect(statuses).toEqual([200, 200, 200, 200, 200]);
    expect(await published(request, rid)).toHaveLength(1);
  });

  test('same resource, different event or date = a different event (not a duplicate)', async ({ request }) => {
    const rid = newResourceId();
    await request.get(hookUrl({ EventType: 'PAYIN_NORMAL_CREATED', RessourceId: rid, Date: DATE }));
    await request.get(hookUrl({ EventType: 'PAYIN_NORMAL_SUCCEEDED', RessourceId: rid, Date: DATE + 5 }));
    const events = await published(request, rid);
    expect(events.map(e => e.value.type)).toEqual(['PAYIN_NORMAL_CREATED', 'PAYIN_NORMAL_SUCCEEDED']);
    expect(new Set(events.map(e => e.value.eventId)).size).toBe(2);
  });

  for (const [label, params] of [
    ['missing RessourceId', { EventType: 'PAYIN_NORMAL_SUCCEEDED', Date: DATE }],
    ['missing EventType', { RessourceId: 'payin_1', Date: DATE }],
    ['Date not a unix timestamp', { EventType: 'PAYIN_NORMAL_SUCCEEDED', RessourceId: 'payin_1', Date: '2025-12-17' }],
    ['a resource id that cannot be stored', { EventType: 'PAYIN_NORMAL_SUCCEEDED', RessourceId: 'a\0b', Date: DATE }],
    ['lower-case EventType', { EventType: 'payin_normal_succeeded', RessourceId: 'payin_1', Date: DATE }],
  ] as const) {
    test(`rejects ${label} with 400 and publishes nothing`, async ({ request }) => {
      const res = await request.get(hookUrl(params));
      expect(res.status()).toBe(400);
      expect(validateAgainst('Error', await res.json())).toEqual([]);
      await relayed(request);
      expect(await (await request.get('/__test/published')).json()).toEqual([]);
    });
  }

  // the answer depends on the storage: only PostgreSQL can keep the event until the bus is back
  if (process.env.PERSISTENCE === 'postgres') {
    test('event bus down: 200, the event waits in the outbox and is published once the bus is back', async ({
      request,
    }) => {
      const rid = newResourceId();
      const url = hookUrl({ EventType: 'PAYIN_NORMAL_SUCCEEDED', RessourceId: rid, Date: DATE });

      await request.put('/__test/event-bus', { data: { down: true } });
      const accepted = await request.get(url);
      expect(accepted.status()).toBe(200);
      expect(validateAgainst('HookAck', await accepted.json())).toEqual([]);
      expect((await (await request.get(url)).json()).status).toBe('duplicate');
      expect(await pending(request)).toBe(1);
      expect(await publishedSoFar(request, rid)).toHaveLength(0);

      await request.put('/__test/event-bus', { data: { down: false } });
      expect(await published(request, rid)).toHaveLength(1);
    });
  } else {
    test('event bus down, nothing durable: 503 EVENT_BUS_UNAVAILABLE, the retry of Mangopay is published once', async ({
      request,
    }) => {
      const rid = newResourceId();
      const url = hookUrl({ EventType: 'PAYIN_NORMAL_SUCCEEDED', RessourceId: rid, Date: DATE });

      await request.put('/__test/event-bus', { data: { down: true } });
      const refused = await request.get(url);
      expect(refused.status()).toBe(503);
      expect(validateAgainst('Error', await refused.json())).toEqual([]);
      expect((await refused.json()).code).toBe('EVENT_BUS_UNAVAILABLE');

      await request.put('/__test/event-bus', { data: { down: false } });
      expect((await (await request.get(url)).json()).status).toBe('published');
      expect((await (await request.get(url)).json()).status).toBe('duplicate');
      expect(await published(request, rid)).toHaveLength(1);
    });
  }

  test('answers well under the 2 s Mangopay limit', async ({ request }) => {
    const started = Date.now();
    const res = await request.get(
      hookUrl({ EventType: 'PAYIN_NORMAL_SUCCEEDED', RessourceId: newResourceId(), Date: DATE }),
    );
    expect(res.status()).toBe(200);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
