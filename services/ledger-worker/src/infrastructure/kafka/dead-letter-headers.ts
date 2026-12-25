import type { IHeaders } from 'kafkajs';

/** Headers of the messages of <topic>.dlq, written by the worker and read by the replay. */
export const HEADERS = {
  error: 'error',
  sourceTopic: 'original-topic',
  sourcePartition: 'original-partition',
  sourceOffset: 'original-offset',
  requestId: 'x-request-id',
  /** On a replayed message, kept by the worker when it rejects it again: how many times it was replayed. */
  replays: 'replays',
  /** On a message without key nor value: the one at this offset of the same partition was replayed. */
  replayedOffset: 'replayed-offset',
} as const;

export const headerOf = (headers: IHeaders | undefined, name: string): string | undefined =>
  headers?.[name]?.toString();

/** 0 when the message was never replayed, or says something unreadable. */
export function replaysIn(headers: IHeaders | undefined): number {
  const replays = Number(headerOf(headers, HEADERS.replays));
  return Number.isSafeInteger(replays) && replays > 0 ? replays : 0;
}
