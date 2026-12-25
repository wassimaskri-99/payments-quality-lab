import { ProviderFailure } from '../../application/ports/payment-provider.js';

// HTTP calls to the provider with timeout + retry + exponential backoff.
// Retried: network errors, timeouts, 429, 5xx, and a 2xx that cannot be read (the provider may have done the work: the
// retry carries the same Idempotency-Key, docs/adr/0012). Not retried: other 4xx (the request itself is wrong).
export interface RetryPolicy {
  readonly timeoutMs: number;
  readonly maxAttempts: number;
  readonly backoffMs: number;
}

export interface HttpCall {
  readonly url: string;
  readonly init: RequestInit;
}

export interface Waiting {
  readonly sleep: (ms: number) => Promise<void>;
}

/** The JSON body of a success, unchecked, and the number of calls it took. */
export interface ProviderAnswer {
  readonly body: unknown;
  readonly attempts: number;
}

type Attempt = { ok: true; body: unknown } | { ok: false; failure: ProviderFailure };

const isRetryable = (status: number) => status === 429 || status >= 500;

export async function callWithRetry(call: HttpCall, policy: RetryPolicy, { sleep }: Waiting): Promise<ProviderAnswer> {
  let last: ProviderFailure | undefined;
  for (let attempt = 1; attempt <= policy.maxAttempts; attempt++) {
    if (attempt > 1) await sleep(policy.backoffMs * 2 ** (attempt - 2));
    const result = await attemptOnce(call, policy.timeoutMs, attempt);
    if (result.ok) return { body: result.body, attempts: attempt };
    if (result.failure.kind === 'REJECTED') throw result.failure;
    last = result.failure;
  }
  throw last ?? new ProviderFailure('UNAVAILABLE', 'No attempt was made', 0);
}

async function attemptOnce({ url, init }: HttpCall, timeoutMs: number, attempt: number): Promise<Attempt> {
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    // inside the try: the body can be late, cut or unreadable even after a 200
    if (res.ok) return { ok: true, body: await res.json() };
    await res.body?.cancel();
    return { ok: false, failure: failureOfStatus(res.status, attempt) };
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
