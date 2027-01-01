import { ApplicationError } from '../../application/application-error.js';

export interface QueueLimits {
  readonly running: number;
  readonly waiting: number;
  /** Told to the callers that find the queue full. */
  readonly retryAfterSeconds: number;
}

/** Runs a few works at once, first come, first served; the others wait, or are refused when too many already do. */
export class BoundedQueue {
  private running = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(private readonly limits: QueueLimits) {}

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.running < this.limits.running) this.running++;
    else await this.turn();
    try {
      return await work();
    } finally {
      const next = this.waiting.shift();
      if (next)
        next(); // takes the place of this one
      else this.running--;
    }
  }

  private turn(): Promise<void> {
    const { waiting, retryAfterSeconds } = this.limits;
    if (this.waiting.length < waiting) return new Promise(resolve => this.waiting.push(resolve));
    const message = 'Too many passwords are being checked, try again later';
    return Promise.reject(new ApplicationError('TOO_MANY_ATTEMPTS', message, { retryAfterSeconds }));
  }
}
