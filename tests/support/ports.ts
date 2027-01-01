import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

// One lane = one copy of the stack on this machine (a worktree of the parallel lot, docs/parallel/lanes.md).
// PQL_PORT_OFFSET (step 1000) moves every port of the lane; the Kafka names get a prefix, because all lanes
// share one broker. Base ports: 3300, not 3000 (docker compose API) and 3400, not 3100 (docker compose worker).
const BASE = {
  api: 3300,
  apiExtra: 3310, // an API (and a worker) that a test starts and stops itself
  worker: 3400,
  workerExtra: 3410,
  prism: 4010,
  wiremock: 4020,
  mangopay: 4030, // the mock that remembers pay-ins (mocks/mangopay), for the front-end
  front: 5173,
  postgres: 5440, // not 5432: docker compose, or a PostgreSQL installed on the machine
  postgresControl: 5441,
} as const;
const STEP = 1000;
const MAX_OFFSET = 10_000; // highest port: 5441 + 10000 = 15441

export interface Lane extends Readonly<Record<keyof typeof BASE, number>> {
  readonly offset: number;
  /** prefix of the Kafka topic and consumer group: "" for lane 0, "laneN." otherwise (KAFKA_TOPIC_PREFIX wins) */
  readonly topicPrefix: string;
}

export function laneFrom(env: Readonly<Record<string, string | undefined>>): Lane {
  const raw = env['PQL_PORT_OFFSET'] ?? '0';
  const offset = Number(raw);
  if (!Number.isInteger(offset) || offset < 0 || offset > MAX_OFFSET || offset % STEP !== 0) {
    throw new Error(`PQL_PORT_OFFSET must be a multiple of ${STEP} between 0 and ${MAX_OFFSET}, got "${raw}"`);
  }
  const n = offset / STEP;
  return {
    offset,
    api: BASE.api + offset,
    apiExtra: BASE.apiExtra + offset,
    worker: BASE.worker + offset,
    workerExtra: BASE.workerExtra + offset,
    prism: BASE.prism + offset,
    wiremock: BASE.wiremock + offset,
    mangopay: BASE.mangopay + offset,
    front: BASE.front + offset,
    postgres: BASE.postgres + offset,
    postgresControl: BASE.postgresControl + offset,
    topicPrefix: env['KAFKA_TOPIC_PREFIX'] ?? (n === 0 ? '' : `lane${n}.`),
  };
}

/** The lane of this test run. */
export const LANE = laneFrom(process.env);
/** Topic payments-api publishes to and ledger-worker reads in this lane. */
export const TOPIC = `${LANE.topicPrefix}payments.events`;

/** A port that nobody uses now, for a listener that a test opens and closes itself. */
export async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, 'close');
  return port;
}
