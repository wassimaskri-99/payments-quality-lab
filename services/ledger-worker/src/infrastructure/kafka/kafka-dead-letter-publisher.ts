import type { Producer } from 'kafkajs';
import type { DeadLetterPublisher, IncomingMessage } from '../../application/ports/ports.js';
import { HEADERS } from './dead-letter-headers.js';

/** Writes the original message to <topic>.dlq, with the reason and its origin in headers. */
export class KafkaDeadLetterPublisher implements DeadLetterPublisher {
  constructor(
    private readonly producer: Producer,
    private readonly sourceTopic: string,
  ) {}

  async send(message: IncomingMessage, reason: string): Promise<void> {
    await this.producer.send({
      topic: `${this.sourceTopic}.dlq`,
      messages: [
        {
          key: message.key ?? null,
          value: message.value ?? null,
          headers: {
            [HEADERS.error]: reason,
            [HEADERS.sourceTopic]: this.sourceTopic,
            [HEADERS.sourcePartition]: String(message.partition),
            [HEADERS.sourceOffset]: message.offset,
            ...(message.requestId === undefined ? {} : { [HEADERS.requestId]: message.requestId }),
            ...(message.replays ? { [HEADERS.replays]: String(message.replays) } : {}),
          },
        },
      ],
    });
  }
}
