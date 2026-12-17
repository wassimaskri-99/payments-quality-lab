import { createHash } from 'node:crypto';
import { EventPublisher, TOPIC } from './publisher.js';

// Mangopay webhook: HTTP GET with ?EventType=...&RessourceId=...&Date=<unix seconds>
// (RessourceId is spelled that way by Mangopay). It must answer 200 within 2 s, otherwise
// Mangopay retries later -> the same notification can arrive several times -> we deduplicate.
export interface HookQuery {
  EventType: string;
  RessourceId: string;
  Date: string;
}

export const hookQuerySchema = {
  type: 'object',
  required: ['EventType', 'RessourceId', 'Date'],
  properties: {
    EventType: { type: 'string', pattern: '^[A-Z][A-Z0-9_]{2,63}$' },
    RessourceId: { type: 'string', minLength: 1, maxLength: 128 },
    Date: { type: 'string', pattern: '^[0-9]{9,11}$' },
  },
} as const;

export const eventIdOf = (q: HookQuery) =>
  'evt_' + createHash('sha256').update(`${q.EventType}|${q.RessourceId}|${q.Date}`).digest('hex').slice(0, 24);

export type HookOutcome = 'published' | 'duplicate';

export class WebhookHandler {
  // eventIds already published (a real service would keep this in Redis / a DB table with a TTL)
  private readonly seen = new Set<string>();
  private readonly inFlight = new Map<string, Promise<HookOutcome>>();

  constructor(private readonly publisher: EventPublisher) {}

  handle(q: HookQuery): Promise<HookOutcome> {
    const eventId = eventIdOf(q);
    if (this.seen.has(eventId)) return Promise.resolve('duplicate');
    const running = this.inFlight.get(eventId);
    if (running) return running.then(() => 'duplicate' as const);

    const work = this.publisher
      .publish({
        topic: TOPIC,
        key: q.RessourceId, // same resource -> same partition -> events stay in order
        value: {
          eventId,
          type: q.EventType,
          resourceId: q.RessourceId,
          occurredAt: new Date(Number(q.Date) * 1000).toISOString(),
          receivedAt: new Date().toISOString(),
          source: 'mangopay-webhook',
        },
      })
      .then(() => {
        this.seen.add(eventId); // only after a successful publish: a failed one must be retried
        return 'published' as const;
      })
      .finally(() => this.inFlight.delete(eventId));
    this.inFlight.set(eventId, work);
    return work;
  }
}
