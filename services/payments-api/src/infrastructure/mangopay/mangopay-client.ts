import type { RequestContext } from '../../application/dto/request-context.js';
import type { Metrics, ProviderOperation } from '../../application/ports/metrics.js';
import { ProviderFailure } from '../../application/ports/payment-provider.js';
import { fromApiResponseDto, fromTokenDto } from './mangopay.mapper.js';
import {
  type AttemptOutcome,
  type CallTime,
  callWithRetry,
  type ProviderAnswer,
  type RetryPolicy,
} from './resilient-http.js';

export interface MangopayConfig extends RetryPolicy {
  readonly baseUrl: string;
  readonly clientId: string;
  readonly apiKey: string;
}

/** One call to the Mangopay API, relative to /v2.01/{ClientId} (e.g. path "/sca/users/natural"). */
export interface MangopayRequest {
  /** What it is for, in the metrics. */
  readonly operation: ProviderOperation;
  readonly method: 'GET' | 'POST';
  readonly path: string;
  readonly body?: unknown;
  /** Sent as Idempotency-Key: the same on every retry (idempotency-key.ts). A 409 gives the original answer. */
  readonly idempotencyKey?: string;
  readonly ctx: RequestContext;
}

export interface MangopayClientDeps extends CallTime {
  readonly metrics: Metrics;
}

const TOKEN_REFRESH_MARGIN_MS = 30_000;
const UNAUTHORIZED = 401;
const CONFLICT = 409;

const hasStatus = (error: unknown, status: number): error is ProviderFailure =>
  error instanceof ProviderFailure && error.status === status;

/**
 * A token request refused says nothing of the call, which was not sent: an earlier try with the same key may have done the work,
 * so never REJECTED (docs/adr/0012). Its status is in the message only: as a status it would be taken for that of the call.
 */
function asNoToken(error: unknown): never {
  if (!(error instanceof ProviderFailure) || error.kind !== 'REJECTED') throw error;
  throw new ProviderFailure('UNAVAILABLE', `Provider gave no token (${error.status})`, error.attempts);
}

/**
 * Everything every Mangopay adapter needs, in one place: OAuth2 client-credentials token (cached until shortly
 * before it expires, renewed once when Mangopay refuses it), timeout + retries (resilient-http.ts), the X-Request-Id
 * correlation header, and the original answer of a request Mangopay has already processed (409).
 * Throws only ProviderFailure; REJECTED = the call itself was refused, never the token request.
 * The body of the answer is unchecked: each adapter maps it with its own mapper.
 */
export class MangopayClient {
  private token: { value: string; expiresAt: number } | undefined;
  /** The token request in progress, shared by the calls that need a token meanwhile. */
  private tokenInProgress: Promise<string> | undefined;

  constructor(
    private readonly cfg: MangopayConfig,
    private readonly deps: MangopayClientDeps,
  ) {}

  async send(req: MangopayRequest): Promise<ProviderAnswer> {
    try {
      return await this.callRenewingToken(req);
    } catch (error) {
      if (!hasStatus(error, CONFLICT) || req.idempotencyKey === undefined) throw error;
      return this.originalAnswer(req, req.idempotencyKey, error.attempts);
    }
  }

  /** A 401 = token revoked or expired early, so nothing was done: one new token, one replay. The next 401 is final. */
  private async callRenewingToken(req: MangopayRequest): Promise<ProviderAnswer> {
    const token = await this.bearer(req.ctx);
    try {
      return await this.call(req, token);
    } catch (error) {
      if (!hasStatus(error, UNAUTHORIZED)) throw error;
      this.forget(token);
      return this.replay(req, error.attempts);
    }
  }

  private async replay(req: MangopayRequest, callsBefore: number): Promise<ProviderAnswer> {
    try {
      const { body, attempts } = await this.call(req, await this.bearer(req.ctx));
      return { body, attempts: callsBefore + attempts };
    } catch (error) {
      if (!(error instanceof ProviderFailure)) throw error;
      throw new ProviderFailure(error.kind, error.message, callsBefore + error.attempts, error.status);
    }
  }

  /** Mangopay never replays: it answers 409 to a key seen in the last 24 hours, and keeps the first answer apart. */
  private async originalAnswer(req: MangopayRequest, key: string, attempts: number): Promise<ProviderAnswer> {
    const { operation, ctx } = req;
    const lookup: MangopayRequest = { operation, method: 'GET', path: `/responses/${key}`, ctx };
    const lookedUp = this.bearer(ctx).then(token => this.call(lookup, token));
    const answer = await lookedUp.catch((error: unknown) => {
      if (error instanceof ProviderFailure && error.kind !== 'REJECTED') throw error;
      // known enough for a 409, but not readable: the first request may still be running. Also when the token has just
      // been refused: the client sends the same key again, and that request renews it
      throw new ProviderFailure('UNAVAILABLE', 'Provider has no answer yet for this request', attempts);
    });
    return { body: fromApiResponseDto(answer.body, attempts), attempts };
  }

  private call(req: MangopayRequest, token: string): Promise<ProviderAnswer> {
    const url = `${this.cfg.baseUrl}/v2.01/${encodeURIComponent(this.cfg.clientId)}${req.path}`;
    const body = req.body === undefined ? {} : { body: JSON.stringify(req.body) };
    const init = { method: req.method, headers: this.headers(token, req), ...body };
    return callWithRetry({ url, init, onAttempt: this.counting(req.operation) }, this.cfg, this.deps);
  }

  private counting(operation: ProviderOperation) {
    return (outcome: AttemptOutcome) => this.deps.metrics.increment('provider_attempts_total', { operation, outcome });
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
    const now = this.deps.clock.now().getTime();
    if (this.token && this.token.expiresAt > now + TOKEN_REFRESH_MARGIN_MS) return this.token.value;
    // forgotten once ended, also when it failed: the next call asks again
    this.tokenInProgress ??= this.newToken(ctx).finally(() => (this.tokenInProgress = undefined));
    return this.tokenInProgress;
  }

  private async newToken(ctx: RequestContext): Promise<string> {
    const now = this.deps.clock.now().getTime();
    const { value, lifeMs } = fromTokenDto(await this.requestToken(ctx));
    this.token = { value, expiresAt: now + lifeMs };
    return value;
  }

  /** Unless another request has already replaced it. */
  private forget(refused: string): void {
    if (this.token?.value === refused) this.token = undefined;
  }

  private requestToken(ctx: RequestContext): Promise<ProviderAnswer> {
    const basic = Buffer.from(`${this.cfg.clientId}:${this.cfg.apiKey}`).toString('base64');
    const headers = {
      Authorization: `Basic ${basic}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'X-Request-Id': ctx.requestId,
    };
    const init = { method: 'POST', headers, body: 'grant_type=client_credentials' };
    const url = `${this.cfg.baseUrl}/v2.01/oauth/token`;
    return callWithRetry({ url, init, onAttempt: this.counting('token') }, this.cfg, this.deps).catch(asNoToken);
  }
}
