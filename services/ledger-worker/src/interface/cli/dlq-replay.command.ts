import { parseArgs } from 'node:util';
import type {
  ReplayDeadLetters,
  ReplayTarget,
  ReviewDeadLetters,
  ReviewedLetter,
} from '../../application/use-cases/replay-dead-letters.js';

export const USAGE = `Usage: npm run dlq:replay -- [options]
  (none)                            lists the rejected messages, sends nothing
  --message <partition>:<offset>    only this one
  --send --message <p>:<o>          sends this one to its topic again
  --send --all                      sends every one that is not left aside`;

/** For scripts. 1 = could not finish (Kafka): run it again. */
export const EXIT = { done: 0, failed: 1, usage: 2, needsSomeone: 3 } as const;

export interface DlqReplayDeps {
  readonly review: Pick<ReviewDeadLetters, 'execute'>;
  readonly replay: Pick<ReplayDeadLetters, 'execute'>;
  /** One JSON line for each message. */
  readonly print: (line: string) => void;
  /** What a person reads: apart, so that the lines stay readable by a program. */
  readonly note: (text: string) => void;
}

interface Order {
  readonly action: 'list' | 'send';
  readonly target: ReplayTarget;
}

function targetOf(message: string | undefined): ReplayTarget {
  if (message === undefined) return 'all';
  const [, partition, offset] = /^(\d{1,9}):(\d{1,19})$/.exec(message) ?? [];
  if (partition === undefined || offset === undefined) {
    throw new Error(`--message must be <partition>:<offset>, got "${message}"`);
  }
  return { partition: Number(partition), offset };
}

function orderOf(args: readonly string[]): Order {
  const { values } = parseArgs({
    args: [...args],
    options: { send: { type: 'boolean' }, all: { type: 'boolean' }, message: { type: 'string' } },
  });
  if (values.all && values.message !== undefined) throw new Error('--all or --message, not both');
  if (values.send && !values.all && values.message === undefined) throw new Error('--send needs --message or --all');
  return { action: values.send ? 'send' : 'list', target: targetOf(values.message) };
}

function summaryOf(letters: readonly ReviewedLetter[], { action, target }: Order): string {
  if (letters.length === 0) {
    return target === 'all' ? 'no message' : `no message at ${target.partition}:${target.offset}`;
  }
  const count = (state: ReviewedLetter['state']) => letters.filter(letter => letter.state === state).length;
  const rest = `${count('left-aside')} left aside, ${count('already-replayed')} already replayed`;
  return action === 'send' ? `${count('sent')} sent, ${rest}` : `${count('ready')} ready, ${rest}: nothing sent`;
}

function exitCodeOf(letters: readonly ReviewedLetter[], { action, target }: Order): number {
  const missing = target !== 'all' && letters.length === 0;
  const leftAside = action === 'send' && letters.some(({ state }) => state === 'left-aside');
  return missing || leftAside ? EXIT.needsSomeone : EXIT.done;
}

/** Command line of the operator: lists the rejected messages, or sends them again. Returns the exit code. */
export async function runDlqReplay(args: readonly string[], deps: DlqReplayDeps): Promise<number> {
  let order: Order;
  try {
    order = orderOf(args);
  } catch (error) {
    deps.note(`${error instanceof Error ? error.message : 'unreadable options'}\n${USAGE}`);
    return EXIT.usage;
  }
  const { action, target } = order;
  const letters: ReviewedLetter[] = [];
  const show = (letter: ReviewedLetter): void => {
    letters.push(letter);
    // with every message asked for, those of the past runs are only counted
    if (letter.state !== 'already-replayed' || target !== 'all') deps.print(JSON.stringify(letter));
  };
  if (action === 'send') await deps.replay.execute(target, show);
  else (await deps.review.execute(target)).forEach(show);
  deps.note(summaryOf(letters, order));
  return exitCodeOf(letters, order);
}
