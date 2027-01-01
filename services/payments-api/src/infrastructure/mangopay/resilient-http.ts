import { ProviderFailure } from '../../application/ports/payment-provider.js';
import type { Clock } from '../../application/ports/system.js';
import { retryAfterMs } from './retry-after.js';

// HTTP calls to the provider with timeout + retry + exponential backoff, or the wait asked by a 429 (Retry-After).
// Retried: network errors, timeouts, 429, 5xx, and a 2xx that cannot be read (the provider may have done the work: the
// retry carries the same Idempotency-Key, docs/adr/0012). Not retried: other 4xx (the request itself is wrong).
export interface RetryPolicy {
  readonly timeoutMs: number;
  readonly maxAttempts: number;
  readonly backoffMs: number;
  /** Longest wait accepted from the Retry-After of a 429; 0 = always our own backoff. */
  readonly retryAfterMaxMs: number;
}

/** How one attempt ended. Retryable = no usable answer (timeout, 5xx, 429...), whether it is tried again or not. */
export type AttemptOutcome = 'success' | 'retryable_failure' | 'final_failure';

export interface HttpCall {
  readonly url: string;
  readonly init: RequestInit;
  readonly onAttempt: (outcome: AttemptOutcome) => void;
}

/** What a call does with time: replaced in unit tests, which never wait. */
export interface CallTime {
  readonly clock: Clock;
  readonly sleep: (ms: number) => Promise<void>;
}

/** The JSON body of a success, unchecked, and the number of calls it took. */
export interface ProviderAnswer {
  readonly body: unknown;
  readonly attempts: number;
}

interface FailedAttempt {
  readonly ok: false;
  readonly failure: ProviderFailure;
  /** As received with a 429. */
  readonly retryAfter?: string | null;
}
type Attempt = { readonly ok: true; readonly body: unknown } | FailedAttempt;

const TOO_MANY_REQUESTS = 429;
const isRetryable = (status: number) => status === TOO_MANY_REQUESTS || status >= 500;

export async function callWithRetry(call: HttpCall, policy: RetryPolicy, time: CallTime): Promise<ProviderAnswer> {
  let last: ProviderFailure | undefined;
  for (let attempt = 1; attempt <= policy.maxAttempts; attempt++) {
    const result = await attemptOnce(call, policy.timeoutMs, attempt);
    call.onAttempt(outcomeOf(result));
    if (result.ok) return { body: result.body, attempts: attempt };
    if (result.failure.kind === 'REJECTED') throw result.failure;
    last = result.failure;
    if (attempt < policy.maxAttempts) await time.sleep(waitAfter(result, policy, time.clock));
  }
  throw last ?? new ProviderFailure('UNAVAILABLE', 'No attempt was made', 0);
}

function outcomeOf(attempt: Attempt): AttemptOutcome {
  if (attempt.ok) return 'success';
  return attempt.failure.kind === 'REJECTED' ? 'final_failure' : 'retryable_failure';
}

const backoffAfter = (attempt: number, { backoffMs }: RetryPolicy): number => backoffMs * 2 ** (attempt - 1);

/** What the provider asks for, cut to the longest wait accepted; our own backoff when it asks for nothing usable. */
function waitAfter({ failure, retryAfter }: FailedAttempt, policy: RetryPolicy, clock: Clock): number {
  const asked = retryAfterMs(retryAfter ?? null, clock.now()) ?? 0;
  return Math.min(asked, policy.retryAfterMaxMs) || backoffAfter(failure.attempts, policy);
}

/** Upper bound of callWithRetry: every attempt as slow as the timeout, then the longest wait. */
export function longestCallMs(policy: RetryPolicy): number {
  let total = policy.maxAttempts * policy.timeoutMs;
  for (let attempt = 1; attempt < policy.maxAttempts; attempt++) {
    total += Math.max(backoffAfter(attempt, policy), policy.retryAfterMaxMs);
  }
  return total;
}

async function attemptOnce({ url, init }: HttpCall, timeoutMs: number, attempt: number): Promise<Attempt> {
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    // inside the try: the body can be late, cut or unreadable even after a 200
    if (res.ok) return { ok: true, body: await res.json() };
    await res.body?.cancel();
    const retryAfter = res.status === TOO_MANY_REQUESTS ? res.headers.get('retry-after') : null;
    return { ok: false, failure: failureOfStatus(res.status, attempt), retryAfter };
  } catch (e) {
    return { ok: false, failure: failureOfNoAnswer(e, timeoutMs, attempt) };
  }
}

function failureOfStatus(status: number, attempt: number): ProviderFailure {
  return isRetryable(status)
    ? new ProviderFailure('UNAVAILABLE', `Provider answered ${status}`, attempt, status)
    : new ProviderFailure('REJECTED', `Provider rejected the request (${status})`, attempt, status);
}

/** Never repeats the message of the error: that of a JSON error quotes the body, so personal data. */
function failureOfNoAnswer(error: unknown, timeoutMs: number, attempt: number): ProviderFailure {
  if (error instanceof Error && error.name === 'TimeoutError') {
    return new ProviderFailure('TIMEOUT', `Provider timed out after ${timeoutMs} ms`, attempt);
  }
  const message = error instanceof SyntaxError ? 'Provider answer is not valid JSON' : 'Provider unreachable';
  return new ProviderFailure('UNAVAILABLE', message, attempt);
}
