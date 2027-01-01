import { isIP } from 'node:net';
import type { LimitName } from '../interface/http/rate-limits.js';
import { type Env, int } from './env.js';

/** How the API is reached, and how much (docs/adr/0016-rate-limits-and-headers.md). */
export interface HttpConfig {
  /** The only ones whose X-Forwarded-For is believed; empty = the address of the connection. */
  readonly trustedProxies: readonly string[];
  /** The proxy in front only serves HTTPS. */
  readonly behindHttps: boolean;
  /** Of one caller, on this instance. */
  readonly limitsPerMinute: Readonly<Record<LimitName, number>>;
}

/** Never off: an environment that needs more, like one under test, says how much. */
const limitPerMinute = (env: Env, name: string, fallback: number): number =>
  int(env, `RATE_LIMIT_${name}_PER_MINUTE`, fallback, 1, 1_000_000);

/** One wrong entry stops the start: dropped in silence, every caller would share the address of the proxy. */
function trustedProxies(env: Env): readonly string[] {
  const list = env['TRUSTED_PROXIES'];
  if (!list) return [];
  return list.split(',').map(item => {
    const entry = item.trim();
    if (isNetwork(entry)) return entry;
    throw new Error(`TRUSTED_PROXIES must be comma-separated addresses or networks like 10.0.0.0/8, got "${entry}"`);
  });
}

/** An IP address, or a network in CIDR. Not the whole world (/0): anybody could then choose its own address. */
function isNetwork(entry: string): boolean {
  const [, address = '', bits] = /^([^/]+)(?:\/(\d{1,3}))?$/.exec(entry) ?? [];
  const longest = { 4: 32, 6: 128 }[isIP(address)];
  if (longest === undefined) return false;
  return bits === undefined || (Number(bits) >= 1 && Number(bits) <= longest);
}

export function httpConfig(env: Env): HttpConfig {
  const proxies = trustedProxies(env);
  const behindHttps = int(env, 'BEHIND_HTTPS', 0, 0, 1) === 1;
  if (behindHttps && proxies.length === 0) {
    throw new Error('BEHIND_HTTPS=1 needs TRUSTED_PROXIES: without it, every caller has the address of the proxy');
  }
  return {
    trustedProxies: proxies,
    behindHttps,
    limitsPerMinute: {
      creations: limitPerMinute(env, 'CREATIONS', 30),
      passwords: limitPerMinute(env, 'PASSWORDS', 20),
      webhook: limitPerMinute(env, 'WEBHOOK', 600),
    },
  };
}
