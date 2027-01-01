import { test, expect } from '@playwright/test';
import { laneFrom } from '@support/ports';

// Two lanes (worktrees) run the suite at the same time on one machine: every port and Kafka name must differ.
test.describe('lane ports (unit)', () => {
  test('offset 0 keeps the usual ports and no topic prefix', () => {
    expect(laneFrom({})).toEqual({
      offset: 0,
      api: 3300,
      apiExtra: 3310,
      worker: 3400,
      workerExtra: 3410,
      prism: 4010,
      wiremock: 4020,
      mangopay: 4030,
      front: 5173,
      postgres: 5440,
      postgresControl: 5441,
      topicPrefix: '',
    });
  });

  test('offset 1000 moves every port by 1000 and prefixes the Kafka names', () => {
    expect(laneFrom({ PQL_PORT_OFFSET: '1000' })).toEqual({
      offset: 1000,
      api: 4300,
      apiExtra: 4310,
      worker: 4400,
      workerExtra: 4410,
      prism: 5010,
      wiremock: 5020,
      mangopay: 5030,
      front: 6173,
      postgres: 6440,
      postgresControl: 6441,
      topicPrefix: 'lane1.',
    });
  });

  test('an explicit KAFKA_TOPIC_PREFIX wins', () => {
    expect(laneFrom({ PQL_PORT_OFFSET: '2000', KAFKA_TOPIC_PREFIX: 'ci.' }).topicPrefix).toBe('ci.');
  });

  test('lanes 0 to 10 never share a port', () => {
    const ports = Array.from({ length: 11 }, (_, n) => laneFrom({ PQL_PORT_OFFSET: String(n * 1000) })).flatMap(l => [
      l.api,
      l.apiExtra,
      l.worker,
      l.workerExtra,
      l.prism,
      l.wiremock,
      l.mangopay,
      l.front,
      l.postgres,
      l.postgresControl,
    ]);
    expect(new Set(ports).size).toBe(ports.length);
    expect(Math.max(...ports)).toBe(15441);
  });

  for (const offset of ['500', '-1000', '11000', 'abc', '1000.5']) {
    test(`refuses PQL_PORT_OFFSET=${offset}`, () => {
      expect(() => laneFrom({ PQL_PORT_OFFSET: offset })).toThrow(/PQL_PORT_OFFSET/);
    });
  }
});
