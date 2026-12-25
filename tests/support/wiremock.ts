// Small client for the WireMock admin API. WireMock sits between payments-api and the Prism mock:
// by default it proxies everything to Prism; a test adds stubs (priority 1) to inject faults.
import { LANE } from './ports';

export const WIREMOCK = process.env.WIREMOCK_URL ?? `http://127.0.0.1:${LANE.wiremock}`;
export const PRISM = process.env.PRISM_URL ?? `http://127.0.0.1:${LANE.prism}`;
export const USERS_PATH = '/v2.01/[^/]+/sca/users/natural';
export const PAYINS_PATH = '/v2.01/[^/]+/payins/card/web';
const TOKEN_PATH = '/v2.01/oauth/token';
const RESPONSES_PATH = '/v2.01/[^/]+/responses/[^/]+';

async function admin(path: string, init?: RequestInit) {
  const res = await fetch(`${WIREMOCK}/__admin${path}`, init);
  if (!res.ok) throw new Error(`WireMock admin ${path} -> ${res.status}: ${await res.text()}`);
  const text = await res.text();
  return text ? JSON.parse(text) : undefined;
}

export async function resetWireMock() {
  await admin('/mappings/reset', { method: 'POST' });
  await admin('/requests', { method: 'DELETE' });
  await admin('/scenarios/reset', { method: 'POST' });
  // mappings/reset also drops the --proxy-all route: put the default "pass through to Prism" back
  await stub({ priority: 10, request: { urlPattern: '.*' }, response: { proxyBaseUrl: PRISM } });
}

export async function stub(mapping: object) {
  await admin('/mappings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(mapping),
  });
}

interface ProviderCall {
  readonly body: string;
  readonly url: string;
  readonly headers: Record<string, string>;
}

/** Requests that reached the Mangopay "create natural user" endpoint, oldest first. */
export const userCalls = () => callsTo('POST', USERS_PATH);

/** Requests that asked Mangopay for a new token. */
export const tokenCalls = () => callsTo('POST', TOKEN_PATH);

/** Requests that asked Mangopay for a card pay-in, oldest first. */
export const payinCalls = () => callsTo('POST', PAYINS_PATH);

export const payinPath = (providerPayinId: string) => `/v2.01/[^/]+/payins/${providerPayinId}`;

/** Requests that asked Mangopay for the state of this pay-in. */
export const payinReads = (providerPayinId: string) => callsTo('GET', payinPath(providerPayinId));

export const refundsPath = (providerPayinId: string) => `${payinPath(providerPayinId)}/refunds`;

/** Requests that asked Mangopay for a refund of this pay-in, oldest first. */
export const refundCalls = (providerPayinId: string) => callsTo('POST', refundsPath(providerPayinId));

/** Requests that asked Mangopay for the state of this refund. */
export const refundReads = (providerRefundId: string) => callsTo('GET', `/v2.01/[^/]+/refunds/${providerRefundId}`);

/** Mangopay now says this of the pay-in (GET /payins/{id}). */
export const payinIs = (
  { providerPayinId, amount }: { providerPayinId: string; amount: { value: number; currency: string } },
  state: { Status: string; ResultCode?: string },
  fixedDelayMilliseconds = 0,
) =>
  stub({
    priority: 1,
    request: { method: 'GET', urlPathPattern: payinPath(providerPayinId) },
    response: {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
      jsonBody: { Id: providerPayinId, DebitedFunds: { Currency: amount.currency, Amount: amount.value }, ...state },
      fixedDelayMilliseconds,
    },
  });

/** Mangopay now says this of the refund (GET /refunds/{id}). */
export const refundIs = (
  refund: { providerRefundId: string; amount: { value: number; currency: string } },
  { providerPayinId }: { providerPayinId: string },
  state: { Status: string; ResultCode?: string; Tag?: string },
) =>
  stub({
    priority: 1,
    request: { method: 'GET', urlPathPattern: `/v2.01/[^/]+/refunds/${refund.providerRefundId}` },
    response: {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
      jsonBody: {
        Id: refund.providerRefundId,
        InitialTransactionId: providerPayinId,
        DebitedFunds: { Currency: refund.amount.currency, Amount: refund.amount.value },
        ...state,
      },
    },
  });

/** Requests that asked Mangopay for the original answer of an Idempotency-Key, oldest first. */
export const lookupCalls = () => callsTo('GET', RESPONSES_PATH);

async function callsTo(method: string, urlPathPattern: string): Promise<ProviderCall[]> {
  const body = (await admin('/requests/find', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method, urlPathPattern }),
  })) as { requests: (ProviderCall & { loggedDate: number })[] };
  return body.requests.sort((a, b) => a.loggedDate - b.loggedDate);
}

const onUsers = (extra: object = {}) => ({ method: 'POST', urlPathPattern: USERS_PATH, ...extra });

/** A 200 whose body is sent as it is, even when it is not JSON. */
const jsonText = (body: string) => ({ status: 200, headers: { 'Content-Type': 'application/json' }, body });

interface OriginalAnswer {
  readonly StatusCode: string;
  readonly Resource: object;
}

export const faults = {
  /** Every call to create a user (or to another path) fails with this status. */
  always: (status: number, urlPathPattern = USERS_PATH) =>
    stub({ priority: 1, request: { method: 'POST', urlPathPattern }, response: { status } }),

  /** Every call to create a user (or another call) answers 200 with this text, JSON or not. */
  alwaysAnswers: (body: string, urlPathPattern = USERS_PATH, method: 'GET' | 'POST' = 'POST') =>
    stub({ priority: 1, request: { method, urlPathPattern }, response: jsonText(body) }),

  /** The headers of a 200 arrive at once, the end of its body only after `ms`. */
  stalledBody: (ms: number, method: 'GET' | 'POST', urlPathPattern: string) =>
    stub({
      priority: 1,
      request: { method, urlPathPattern },
      response: {
        ...jsonText('{"Id":"never_read_to_the_end"}'),
        chunkedDribbleDelay: { numberOfChunks: 4, totalDuration: ms },
      },
    }),

  /** The first `n` calls fail with `status`, then calls go through to Prism. */
  failThenRecover: async (n: number, status = 503, headers: Record<string, string> = {}) => {
    for (let i = 0; i < n; i++) {
      await stub({
        priority: 1,
        scenarioName: 'flaky-provider',
        requiredScenarioState: i === 0 ? 'Started' : `failed-${i}`,
        newScenarioState: `failed-${i + 1}`,
        request: onUsers(),
        response: { status, headers },
      });
    }
    await stub({
      priority: 1,
      scenarioName: 'flaky-provider',
      requiredScenarioState: `failed-${n}`,
      request: onUsers(),
      response: { proxyBaseUrl: PRISM },
    });
  },

  /** Mangopay refuses every token except the next one it gives. */
  tokenRevoked: async (newToken: string) => {
    const Authorization = { equalTo: `Bearer ${newToken}` };
    await stub({ priority: 2, request: onUsers(), response: { status: 401 } });
    await stub({ priority: 1, request: onUsers({ headers: { Authorization } }), response: { proxyBaseUrl: PRISM } });
    await stub({
      priority: 1,
      request: { method: 'POST', urlPathPattern: TOKEN_PATH },
      response: jsonText(JSON.stringify({ access_token: newToken, token_type: 'Bearer', expires_in: 3600 })),
    });
  },

  /** Every call answers after `ms` milliseconds (longer than the API timeout = a timeout). */
  slow: (ms: number) =>
    stub({ priority: 1, request: onUsers(), response: { proxyBaseUrl: PRISM, fixedDelayMilliseconds: ms } }),

  /** Mangopay creates the resource and answers after `ms`; the same key then gets 409, and its answer can be looked up. */
  processedOnce: (ms: number, original: OriginalAnswer, urlPathPattern = USERS_PATH) =>
    faults.processedButAnswered(
      { ...jsonText(JSON.stringify(original.Resource)), fixedDelayMilliseconds: ms },
      original,
      urlPathPattern,
    ),

  /** Mangopay creates the user, but its 200 cannot be read; then the same as `processedOnce`. */
  processedUnreadable: (original: OriginalAnswer) => faults.processedButAnswered(jsonText('{"Id":"user_m_'), original),

  processedButAnswered: async (firstAnswer: object, original: OriginalAnswer, urlPathPattern = USERS_PATH) => {
    const step = (state: string, response: object) =>
      stub({
        priority: 1,
        scenarioName: 'processed-once',
        requiredScenarioState: state,
        newScenarioState: 'processed',
        request: { method: 'POST', urlPathPattern },
        response,
      });
    await step('Started', firstAnswer);
    await step('processed', { status: 409 });
    await faults.keyAlreadyUsedBy(original);
  },

  /** What the lookup of any Idempotency-Key answers. */
  keyAlreadyUsedBy: (original: OriginalAnswer) =>
    stub({
      priority: 1,
      request: { method: 'GET', urlPathPattern: RESPONSES_PATH },
      response: { status: 200, headers: { 'Content-Type': 'application/json' }, jsonBody: original },
    }),

  /** The lookup of any Idempotency-Key answers that the key is unknown. */
  lookupUnknown: () =>
    stub({ priority: 1, request: { method: 'GET', urlPathPattern: RESPONSES_PATH }, response: { status: 400 } }),

  /** The connection is dropped without any HTTP answer. */
  connectionReset: () => stub({ priority: 1, request: onUsers(), response: { fault: 'CONNECTION_RESET_BY_PEER' } }),
};
