import type { AppConfig } from './config.js';

type BusConfig = Pick<AppConfig, 'kafka' | 'database' | 'testHooks'>;

/**
 * false = nothing to publish to: the relay does not run, and the events stay pending in the outbox until a broker is given
 * (docs/adr/0008-webhook-outbox.md). With the test hooks, the bus in memory plays Kafka: the tests read what it was given.
 */
export const hasEventBus = ({ kafka, testHooks }: BusConfig): boolean => kafka !== undefined || testHooks;

/** What to tell at start-up; undefined with a broker. */
export function noBrokerWarning(cfg: BusConfig): string | undefined {
  if (cfg.kafka) return undefined;
  if (cfg.database && !hasEventBus(cfg)) {
    return 'no KAFKA_BROKERS: the events wait in the outbox, nothing reaches the ledger until it is set, development only';
  }
  const why = cfg.testHooks ? 'no KAFKA_BROKERS, and TEST_HOOKS=1' : 'no KAFKA_BROKERS';
  return `${why}: webhook events are accepted but go nowhere, development only`;
}
