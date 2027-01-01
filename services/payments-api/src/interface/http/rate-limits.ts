import { isIP } from 'node:net';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ApplicationError } from '../../application/application-error.js';
import type { MetricLabels, Metrics } from '../../application/ports/metrics.js';
import type { Clock } from '../../application/ports/system.js';
import { RateLimiter } from './rate-limiter.js';

/**
 * What is limited, each with its own count: what makes Mangopay work, what compares or hashes a password, the webhook.
 * A route asks for one with `config.limit`.
 */
export type LimitName = MetricLabels['rate_limited_total']['limit'];

declare module 'fastify' {
  interface FastifyContextConfig {
    limit?: LimitName;
  }
}

export interface RateLimits {
  /** Calls a minute of one caller to this instance. */
  readonly perMinute: Readonly<Record<LimitName, number>>;
  readonly clock: Clock;
  readonly metrics: Pick<Metrics, 'increment'>;
}

/** About 2 MB for the three limits: an attacker who changes address takes no more. */
const MAX_CALLERS = 10_000;

/**
 * Refuses a caller that asks too much, before its body is read and before anything else is done: the same request can be sent
 * again, with the same key. Call it after registerAccess: a session is known then, and who has none is already refused.
 */
export function registerRateLimits(app: FastifyInstance, { perMinute, clock, metrics }: RateLimits): void {
  const limiter = (name: LimitName) => new RateLimiter({ perMinute: perMinute[name], maxCallers: MAX_CALLERS, clock });
  const limiters: Readonly<Record<LimitName, RateLimiter>> = {
    creations: limiter('creations'),
    passwords: limiter('passwords'),
    webhook: limiter('webhook'),
  };
  app.addHook('onRequest', async req => {
    const { limit } = req.routeOptions.config;
    if (!limit) return;
    const retryAfterSeconds = limiters[limit].take(callerOf(req));
    if (retryAfterSeconds === undefined) return;
    metrics.increment('rate_limited_total', { limit });
    req.log.warn({ limit }, 'too many requests, refused');
    throw new ApplicationError('TOO_MANY_ATTEMPTS', 'Too many requests, wait before trying again', {
      retryAfterSeconds,
    });
  });
}

/** The person when the route asks for a session, otherwise the address. */
const callerOf = ({ activeSession, ip }: FastifyRequest): string => activeSession?.actor.accountId ?? callerAddress(ip);

const MAPPED_IPV4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i;

/** The address to count. IPv6: its network /64, because one customer has all of it. */
export function callerAddress(ip: string): string {
  const address = MAPPED_IPV4.exec(ip)?.[1] ?? ip;
  const family = isIP(address);
  if (family === 6) return networkOf(address);
  return family === 4 ? address : 'unknown'; // written by a trusted proxy, and still not an address
}

/** The first four groups of an IPv6 address, `::` and zeros written out. */
function networkOf(address: string): string {
  const [head = [], tail = []] = address.split('::').map(side => side.split(':').filter(Boolean));
  const zeros = Array<string>(Math.max(0, 8 - head.length - tail.length)).fill('0');
  const groups = [...head, ...zeros, ...tail].slice(0, 4);
  return groups.map(group => parseInt(group, 16).toString(16)).join(':');
}
