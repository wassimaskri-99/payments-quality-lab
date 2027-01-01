// What the mock remembers, kept in a file: on an environment that is stopped every night, a payment of yesterday can
// still be read and refunded. Without a file, everything is forgotten at the stop, as before.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

/** Of each kind, the newest ones: anybody can create a payment on a public demonstration. */
const MAX_REMEMBERED = 2000;

type Memory = Readonly<Record<string, Map<string, unknown>>>;

/** Fills `memory` with what an earlier run kept. */
export function readState(file: string | undefined, memory: Memory): void {
  if (!file || !existsSync(file)) return;
  const kept = JSON.parse(readFileSync(file, 'utf8')) as Record<string, [string, unknown][]>;
  for (const [kind, map] of Object.entries(memory)) for (const [id, value] of kept[kind] ?? []) map.set(id, value);
}

/** Forgets the oldest, then keeps the rest. Written beside and renamed: a stop in the middle leaves the previous file. */
export function keepState(file: string | undefined, memory: Memory): void {
  for (const map of Object.values(memory)) {
    for (const id of [...map.keys()].slice(0, Math.max(0, map.size - MAX_REMEMBERED))) map.delete(id);
  }
  if (!file) return;
  const entries = Object.entries(memory).map(([kind, map]) => [kind, [...map]]);
  writeFileSync(`${file}.new`, JSON.stringify(Object.fromEntries(entries)));
  renameSync(`${file}.new`, file);
}
