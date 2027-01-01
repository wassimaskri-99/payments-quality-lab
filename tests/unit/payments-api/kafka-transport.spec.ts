import { test, expect } from '@playwright/test';
import { KafkaTransport, type ProducerClient } from '@payments-api/infrastructure/messaging/publishers';

const record = (key: string) => ({ topic: 'payments.events', key, value: {}, headers: {} }) as never;

/** Connected producers: the sends of the first one end only when the test says so, the next ones answer at once. */
function setup() {
  const producers: { keys: string[]; answer: (() => void)[]; disconnected: number }[] = [];
  const newProducer = (): ProducerClient => {
    const hangs = producers.length === 0;
    const state = { keys: [] as string[], answer: [] as (() => void)[], disconnected: 0 };
    producers.push(state);
    return {
      connect: () => Promise.resolve(),
      send: ({ messages }) => {
        state.keys.push(String(messages[0]!.key));
        if (!hangs) return Promise.resolve([]);
        return new Promise(resolve => state.answer.push(() => resolve([])));
      },
      disconnect: () => Promise.resolve(void state.disconnected++),
    };
  };
  const settings = { brokers: ['127.0.0.1:1'], topic: 'payments.events', publishTimeoutMs: 50 };
  return { producers, transport: new KafkaTransport(settings, newProducer) };
}

test.describe('KafkaTransport, connected, when Kafka stops answering (unit)', () => {
  test('sends that were waiting are refused and never leave later; the producer is closed once', async () => {
    const { producers, transport } = setup();
    const outcomes = await Promise.allSettled(['a', 'b', 'c', 'd'].map(key => transport.send(record(key))));
    expect(outcomes.map(o => o.status)).toEqual(Array(4).fill('rejected'));
    const [hung] = producers;
    expect(hung!.disconnected).toBe(0); // its request is still running

    hung!.answer[0]!(); // Kafka answers at last
    await transport.close();
    expect(hung!.keys).toEqual(['a']);
    expect(hung!.disconnected).toBe(1);
  });

  test('the next send uses a new producer, without waiting for the one that hangs', async () => {
    const { producers, transport } = setup();
    await expect(transport.send(record('a'))).rejects.toThrow();
    await transport.send(record('b'));
    expect(producers.map(p => p.keys)).toEqual([['a'], ['b']]);
    expect(producers[0]!.disconnected).toBe(0);
    producers[0]!.answer[0]!();
    await transport.close();
    expect(producers.map(p => p.disconnected)).toEqual([1, 1]);
  });
});
