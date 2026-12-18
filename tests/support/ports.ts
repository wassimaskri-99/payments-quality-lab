// One lane = one copy of the stack on this machine (a worktree of the parallel lot, docs/parallel/lanes.md).
// PQL_PORT_OFFSET (step 1000) moves every port of the lane; the Kafka names get a prefix, because all lanes
// share one broker. Base ports: 3300, not 3000 (docker compose API) and 3400, not 3100 (docker compose worker).
const BASE = { api: 3300, worker: 3400, prism: 4010, wiremock: 4020, front: 5173 } as const;
const STEP = 1000;
const MAX_OFFSET = 10_000; // highest port: 5173 + 10000 = 15173

export interface Lane {
  readonly offset: number;
  readonly api: number;
  readonly worker: number;
  readonly prism: number;
  readonly wiremock: number;
  readonly front: number;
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
    worker: BASE.worker + offset,
    prism: BASE.prism + offset,
    wiremock: BASE.wiremock + offset,
    front: BASE.front + offset,
    topicPrefix: env['KAFKA_TOPIC_PREFIX'] ?? (n === 0 ? '' : `lane${n}.`),
  };
}

/** The lane of this test run. */
export const LANE = laneFrom(process.env);
/** Topic payments-api publishes to and ledger-worker reads in this lane. */
export const TOPIC = `${LANE.topicPrefix}payments.events`;
