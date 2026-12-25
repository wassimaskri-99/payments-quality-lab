import type { RequestContext } from '../../application/dto/request-context.js';
import { ProviderFailure } from '../../application/ports/payment-provider.js';
import type { Clock } from '../../application/ports/system.js';
import { fromApiResponseDto, fromTokenDto } from './mangopay.mapper.js';
import { callWithRetry, type ProviderAnswer, type RetryPolicy, type Waiting } from './resilient-http.js';

export interface MangopayConfig extends RetryPolicy {
  readonly baseUrl: string;
  readonly clientId: string;
  readonly apiKey: string;
}

/** What the client does with time: replaced in unit tests, which never wait. */
export interface MangopayTime extends Waiting {
  readonly clock: Clock;
}

/** One call to the Mangopay API, relative to /v2.01/{ClientId} (e.g. path "/sca/users/natural"). */
export interface MangopayRequest {
  readonly method: 'GET' | 'POST';
  readonly path: string;
  readonly body?: unknown;
  /** Sent as Idempotency-Key: the same on every retry (idempotency-key.ts). A 409 gives the original answer. */
  readonly idempotencyKey?: string;
  readonly ctx: RequestContext;
}

const TOKEN_REFRESH_MARGIN_MS = 30_000;
const CONFLICT = 409;

/**
 * Everything every Mangopay adapter needs, in one place: OAuth2 client-credentials token (cached until shortly
 * before it expires), timeout + retries (resilient-http.ts), the X-Request-Id correlation header, and the original
 * answer of a request Mangopay has already processed (409).
 * Throws only ProviderFailure. The body of the answer is unchecked: each adapter maps it with its own mapper.
 */
export class MangopayClient {
  private token: { value: string; expiresAt: number } | undefined;

  constructor(
    private readonly cfg: MangopayConfig,
    private readonly time: MangopayTime,
  ) {}

  async send(req: MangopayRequest): Promise<ProviderAnswer> {
    try {
      return await this.call(req);
    } catch (error) {
      const processed = error instanceof ProviderFailure && error.status === CONFLICT;
      if (!processed || req.idempotencyKey === undefined) throw error;
      return this.originalAnswer(req.idempotencyKey, req.ctx, error.attempts);
    }
  }

  /** Mangopay never replays: it answers 409 to a key seen in the last 24 hours, and keeps the first answer apart. */
  private async originalAnswer(key: string, ctx: RequestContext, attempts: number): Promise<ProviderAnswer> {
    const answer = await this.call({ method: 'GET', path: `/responses/${key}`, ctx }).catch((error: unknown) => {
      if (error instanceof ProviderFailure && error.kind !== 'REJECTED') throw error;
      // known enough for a 409, but not readable: the first request may still be running
      throw new ProviderFailure('UNAVAILABLE', 'Provider has no answer yet for this request', attempts);
    });
    return { body: fromApiResponseDto(answer.body, attempts), attempts };
  }

  private async call(req: MangopayRequest): Promise<ProviderAnswer> {
    const token = await this.bearer(req.ctx);
    const url = `${this.cfg.baseUrl}/v2.01/${encodeURIComponent(this.cfg.clientId)}${req.path}`;
    const body = req.body === undefined ? {} : { body: JSON.stringify(req.body) };
    const init = { method: req.method, headers: this.headers(token, req), ...body };
    return callWithRetry({ url, init }, this.cfg, this.time);
  }

  private headers(token: string, req: MangopayRequest): Record<string, string> {
    return {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'X-Request-Id': req.ctx.requestId,
      ...(req.idempotencyKey === undefined ? {} : { 'Idempotency-Key': req.idempotencyKey }),
    };
  }

  private async bearer(ctx: RequestContext): Promise<string> {
    const now = this.time.clock.now().getTime();
    if (this.token && this.token.expiresAt > now + TOKEN_REFRESH_MARGIN_MS) return this.token.value;
    const { value, lifeMs } = fromTokenDto(await this.requestToken(ctx));
    this.token = { value, expiresAt: now + lifeMs };
    return value;
  }

  private requestToken(ctx: RequestContext): Promise<ProviderAnswer> {
    const basic = Buffer.from(`${this.cfg.clientId}:${this.cfg.apiKey}`).toString('base64');
    const headers = {
      Authorization: `Basic ${basic}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'X-Request-Id': ctx.requestId,
    };
    const init = { method: 'POST', headers, body: 'grant_type=client_credentials' };
    return callWithRetry({ url: `${this.cfg.baseUrl}/v2.01/oauth/token`, init }, this.cfg, this.time);
  }
}
