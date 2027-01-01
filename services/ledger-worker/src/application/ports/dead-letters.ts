export interface Position {
  readonly partition: number;
  readonly offset: string;
}

/** A message that the worker has put aside. */
export interface DeadLetter extends Position {
  readonly key: string | undefined;
  readonly value: string | undefined;
  /** Why the worker refused it. */
  readonly reason: string;
  /** The topic it was read from; undefined when the message does not say it. */
  readonly sourceTopic: string | undefined;
  readonly requestId: string | undefined;
  /** How many times this message had already been replayed when it was refused. */
  readonly replays: number;
  /** Replayed since then: markReplayed was called for this position. */
  readonly replayed: boolean;
}

/** The queue of rejected messages, for the operator who sends them again. Nothing is ever removed from it. */
export interface DeadLetterQueue {
  /** The topic whose rejected messages are kept here. */
  readonly sourceTopic: string;
  /** Everything the queue has when the reading starts. Rejects rather than give a part of it. */
  read(): Promise<readonly DeadLetter[]>;
  /** Writes the message on its topic again: same key, same value, same request id. Resolves once it is stored. */
  republish(letter: DeadLetter): Promise<void>;
  /** Remembers that this message was replayed, as long as the queue keeps the message itself. */
  markReplayed(letter: DeadLetter): Promise<void>;
}
