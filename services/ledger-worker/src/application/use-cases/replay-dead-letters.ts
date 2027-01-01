import type { DeadLetter, DeadLetterQueue, Position } from '../ports/dead-letters.js';
import type { EventValidator } from '../ports/ports.js';
import { checkMessage } from './check-message.js';

/** Which messages: every one, or the one at this position. */
export type ReplayTarget = 'all' | Position;

/** What an operator may see of a message: never its key nor its content, which can hold anything. */
export interface ReviewedLetter extends Position {
  /** `ready`: would be sent. `left-aside`: would only be rejected again, `why` says it. */
  readonly state: 'ready' | 'sent' | 'left-aside' | 'already-replayed';
  readonly why?: string;
  /** Why the worker put it aside. */
  readonly rejected: string;
  /** Only when the message is valid. */
  readonly eventId?: string;
  readonly type?: string;
  readonly requestId?: string;
  readonly replays: number;
}

interface Judged {
  readonly letter: DeadLetter;
  readonly reviewed: ReviewedLetter;
}

async function judgeAll(queue: DeadLetterQueue, validator: EventValidator, target: ReplayTarget): Promise<Judged[]> {
  const letters = await queue.read();
  const isWanted = ({ partition, offset }: Position) =>
    target === 'all' || (partition === target.partition && offset === target.offset);

  const judge = (letter: DeadLetter): ReviewedLetter => {
    const { partition, offset, reason: rejected, requestId, replays } = letter;
    const checked = checkMessage(letter, validator);
    const about = {
      ...{ partition, offset, rejected, replays },
      ...(checked.ok ? { eventId: checked.event.eventId, type: checked.event.type } : {}),
      ...(requestId === undefined ? {} : { requestId }),
    };
    const leftAside = (why: string): ReviewedLetter => ({ state: 'left-aside', why, ...about });
    if (letter.replayed) return { state: 'already-replayed', ...about };
    if (letter.sourceTopic !== queue.sourceTopic) return leftAside(`not rejected from ${queue.sourceTopic}`);
    if (!checked.ok) return leftAside(checked.reason);
    // valid, and refused again all the same (by the storage): sent with all the others, it would come back at each run
    if (replays > 0 && target === 'all') return leftAside('rejected again after a replay: send it with --message');
    return { state: 'ready', ...about };
  };
  return letters.filter(isWanted).map(letter => ({ letter, reviewed: judge(letter) }));
}

/** Use case: what the queue of rejected messages holds, and what a replay would do of it. Changes nothing. */
export class ReviewDeadLetters {
  constructor(
    private readonly queue: DeadLetterQueue,
    private readonly validator: EventValidator,
  ) {}

  async execute(target: ReplayTarget): Promise<readonly ReviewedLetter[]> {
    return (await judgeAll(this.queue, this.validator, target)).map(({ reviewed }) => reviewed);
  }
}

/**
 * Use case: rejected messages go back to their topic, one by one, except those that would only be rejected again.
 * Sent first, remembered after: stopped between the two, the next run sends the message once more, and the ledger ignores
 * the duplicate. `onDone` is told of each message as soon as its turn has passed.
 */
export class ReplayDeadLetters {
  constructor(
    private readonly queue: DeadLetterQueue,
    private readonly validator: EventValidator,
  ) {}

  async execute(target: ReplayTarget, onDone: (letter: ReviewedLetter) => void): Promise<void> {
    for (const { letter, reviewed } of await judgeAll(this.queue, this.validator, target)) {
      if (reviewed.state !== 'ready') {
        onDone(reviewed);
        continue;
      }
      await this.queue.republish(letter);
      await this.queue.markReplayed(letter);
      onDone({ ...reviewed, state: 'sent' });
    }
  }
}
