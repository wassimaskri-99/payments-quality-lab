import type { Producer } from 'kafkajs';
import type { DeadLetterPublisher, IncomingMessage } from '../../application/ports/ports.js';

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
            error: reason,
            'original-topic': this.sourceTopic,
            'original-partition': String(message.partition),
            'original-offset': message.offset,
            ...(message.requestId === undefined ? {} : { 'x-request-id': message.requestId }),
          },
        },
      ],
    });
  }
}
