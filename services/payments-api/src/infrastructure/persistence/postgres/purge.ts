import type { SqlSession } from './sql-session.js';

// by batches: after a long stop, one big DELETE could hit the statement timeout at every attempt
const BATCH = 1000;

/** Runs `deleteBatch` (parameters: the date limit, the batch size) until nothing is left; returns the total. */
export async function purgeByBatches(db: SqlSession, deleteBatch: string, before: Date): Promise<number> {
  let total = 0;
  for (let deleted = BATCH; deleted === BATCH; total += deleted) {
    deleted = await db.execute(deleteBatch, [before, BATCH]);
  }
  return total;
}
