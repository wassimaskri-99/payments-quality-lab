import { expect, test } from '@playwright/test';
import { loadConfig } from '@payments-api/main/config';
import { hasEventBus, noBrokerWarning } from '@payments-api/main/event-bus';

const PERSISTENCE = { PERSISTENCE: 'postgres', DB_PASSWORD: 'x' };

test.describe('The API without KAFKA_BROKERS (unit)', () => {
  for (const [what, env, relayed, warning] of [
    ['a broker', { KAFKA_BROKERS: 'broker:9092' }, true, undefined],
    ['nothing, PostgreSQL', PERSISTENCE, false, /wait in the outbox/],
    ['nothing, memory', {}, false, /go nowhere/],
    ['the test hooks, PostgreSQL', { ...PERSISTENCE, TEST_HOOKS: '1' }, true, /TEST_HOOKS.*go nowhere/],
  ] as const) {
    test(`${what}: ${relayed ? 'events can be published' : 'nothing to publish to'}, ${warning ? 'told' : 'silent'}`, () => {
      const cfg = loadConfig(env);
      expect(hasEventBus(cfg)).toBe(relayed);
      if (warning) expect(noBrokerWarning(cfg)).toMatch(warning);
      else expect(noBrokerWarning(cfg)).toBeUndefined();
    });
  }
});
