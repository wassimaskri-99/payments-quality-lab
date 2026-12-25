import type { WebhookDedupStore } from '../../../application/ports/webhook-dedup-store.js';
import { type PaymentEvent, RESULT_TYPES } from '../../../domain/payment-event/payment-event.js';
import type { SqlSession } from './sql-session.js';

// A simultaneous duplicate waits here until the first transaction ends: committed = duplicate, rolled back = first.
const REMEMBER = `
  INSERT INTO app.webhook_receipts (event_key, event_type, resource_id, received_at) VALUES ($1, $2, $3, $4)
  ON CONFLICT (event_key) DO NOTHING`;
const RESULT_OF = 'SELECT 1 FROM app.webhook_receipts WHERE resource_id = $1 AND event_type = ANY($2) LIMIT 1';

export class PostgresWebhookDedupStore implements WebhookDedupStore {
  constructor(private readonly db: SqlSession) {}

  async firstReceipt(event: PaymentEvent): Promise<boolean> {
    const values = [event.eventId, event.type, event.resourceId, event.receivedAt];
    return (await this.db.execute(REMEMBER, values)) === 1;
  }

  async hasResultOf(providerPayinId: string): Promise<boolean> {
    return (await this.db.query(RESULT_OF, [providerPayinId, RESULT_TYPES])).length > 0;
  }
}
