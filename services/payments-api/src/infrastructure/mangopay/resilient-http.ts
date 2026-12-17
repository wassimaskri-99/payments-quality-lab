import { ProviderFailure, type ProviderFailureKind } from '../../application/ports/payment-provider.js';

// HTTP calls to the provider with timeout + retry + exponential backoff.
// Retried: network errors, timeouts, 429, 5xx. Not retried: other 4xx (the request itself is wrong).
export interface RetryPolicy {
  readonly timeoutMs: number;
  readonly maxAttempts: number;
  readonly backoffMs: number;
}

type Attempt = { ok: true; body: unknown } | { ok: false; failure: ProviderFailure };

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const isRetryable = (status: number) => status === 429 || status >= 500;

export async function callWithRetry(url: string, init: RequestInit, policy: RetryPolicy): Promise<unknown> {
  let last: ProviderFailure | undefined;
  for (let attempt = 1; attempt <= policy.maxAttempts; attempt++) {
    if (attempt > 1) await sleep(policy.backoffMs * 2 ** (attempt - 2));
    const result = await attemptOnce(url, init, policy.timeoutMs, attempt);
    if (result.ok) return result.body;
    if (result.failure.kind === 'REJECTED') throw result.failure;
    last = result.failure;
  }
  throw last ?? new ProviderFailure('UNAVAILABLE', 'No attempt was made', 0);
}

async function attemptOnce(url: string, init: RequestInit, timeoutMs: number, attempt: number): Promise<Attempt> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    const timedOut = e instanceof Error && e.name === 'TimeoutError';
    const kind: ProviderFailureKind = timedOut ? 'TIMEOUT' : 'UNAVAILABLE';
    const message = timedOut ? `Provider timed out after ${timeoutMs} ms` : 'Provider unreachable';
    return { ok: false, failure: new ProviderFailure(kind, message, attempt) };
  }
  if (res.ok) return { ok: true, body: await res.json() };
  await res.body?.cancel();
  if (isRetryable(res.status)) {
    return {
      ok: false,
      failure: new ProviderFailure('UNAVAILABLE', `Provider answered ${res.status}`, attempt, res.status),
    };
  }
  const message = `Provider rejected the request (${res.status})`;
  return { ok: false, failure: new ProviderFailure('REJECTED', message, attempt, res.status) };
}
