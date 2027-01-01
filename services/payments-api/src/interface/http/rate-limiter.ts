import type { Clock } from '../../application/ports/system.js';

const MINUTE_MS = 60_000;

export interface RateLimiterOptions {
  readonly perMinute: number;
  /** Callers remembered at the same time: beyond, the one silent for the longest is forgotten. */
  readonly maxCallers: number;
  readonly clock: Clock;
}

/** In units of 1/MINUTE_MS of a call, given back at the pace of `perMinute` for each millisecond: integers only. */
interface Spent {
  readonly units: number;
  readonly at: number;
}

/**
 * At most `perMinute` calls at once, given back one by one and not all together at the end of a minute: a caller above its limit
 * is refused now and then, never for a long time in a row (docs/adr/0016-rate-limits-and-headers.md).
 */
export class RateLimiter {
  /** The caller accepted last is at the end. */
  private readonly callers = new Map<string, Spent>();

  constructor(private readonly options: RateLimiterOptions) {}

  get size(): number {
    return this.callers.size;
  }

  /** Counts one call. undefined = accepted; otherwise the seconds to wait, and the call costs nothing. */
  take(caller: string): number | undefined {
    const { perMinute, clock } = this.options;
    const now = clock.now().getTime();
    const units = this.spentBy(caller, now) + MINUTE_MS;
    const tooMany = units - perMinute * MINUTE_MS;
    if (tooMany > 0) return Math.ceil(tooMany / perMinute / 1000);
    this.callers.delete(caller);
    this.forgetSome(now);
    this.callers.set(caller, { units, at: now });
    return undefined;
  }

  private spentBy(caller: string, now: number): number {
    const spent = this.callers.get(caller);
    if (!spent) return 0;
    return Math.max(0, spent.units - this.elapsed(spent, now) * this.options.perMinute);
  }

  /** A clock can be set back: counted as time too, or a caller would stay blocked until it has caught up. */
  private readonly elapsed = ({ at }: Spent, now: number): number => Math.abs(now - at);

  /** Those who have everything back, then the oldest one if there is still no room. */
  private forgetSome(now: number): void {
    for (const [caller, spent] of this.callers) {
      if (this.elapsed(spent, now) < MINUTE_MS && this.callers.size < this.options.maxCallers) return;
      this.callers.delete(caller);
    }
  }
}
