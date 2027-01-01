import { ReplayDeadLetters, ReviewDeadLetters } from '../application/use-cases/replay-dead-letters.js';
import { KafkaDeadLetterQueue } from '../infrastructure/kafka/kafka-dead-letter-queue.js';
import { EXIT, runDlqReplay } from '../interface/cli/dlq-replay.command.js';
import { type KafkaConfig, loadKafkaConfig } from './config.js';
import { createEventValidator } from './event-validator.js';

// Command of an operator (npm run dlq:replay): the messages of <topic>.dlq, listed or sent again (docs/flows.md, flow 9).
const messageOf = (error: unknown) => (error instanceof Error ? error.message : 'unknown error');

async function run(kafka: KafkaConfig): Promise<number> {
  const queue = new KafkaDeadLetterQueue(kafka);
  const validator = createEventValidator();
  try {
    return await runDlqReplay(process.argv.slice(2), {
      review: new ReviewDeadLetters(queue, validator),
      replay: new ReplayDeadLetters(queue, validator),
      print: line => console.log(line),
      note: text => console.error(text),
    });
  } catch (error) {
    console.error(`dlq-replay stopped before the end, run it again: ${messageOf(error)}`);
    return EXIT.failed;
  } finally {
    await queue.close().catch(() => undefined); // the messages are acknowledged or not already: nothing is left to save
  }
}

let kafka: KafkaConfig;
try {
  kafka = loadKafkaConfig();
} catch (error) {
  console.error(messageOf(error));
  process.exit(EXIT.usage);
}
void run(kafka).then(code => process.exit(code));
