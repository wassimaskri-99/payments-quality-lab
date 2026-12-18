// Small client for the WireMock admin API. WireMock sits between payments-api and the Prism mock:
// by default it proxies everything to Prism; a test adds stubs (priority 1) to inject faults.
import { LANE } from './ports';

export const WIREMOCK = process.env.WIREMOCK_URL ?? `http://127.0.0.1:${LANE.wiremock}`;
export const PRISM = process.env.PRISM_URL ?? `http://127.0.0.1:${LANE.prism}`;
export const USERS_PATH = '/v2.01/[^/]+/users/natural';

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

/** Requests that reached the Mangopay "create natural user" endpoint, oldest first. */
export async function userCalls(): Promise<{ headers: Record<string, string> }[]> {
  const body = (await admin('/requests/find', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method: 'POST', urlPathPattern: USERS_PATH }),
  })) as { requests: { headers: Record<string, string>; loggedDate: number }[] };
  return body.requests.sort((a, b) => a.loggedDate - b.loggedDate);
}

const onUsers = (extra: object = {}) => ({ method: 'POST', urlPathPattern: USERS_PATH, ...extra });

export const faults = {
  /** Every call to create a user fails with this status. */
  always: (status: number) => stub({ priority: 1, request: onUsers(), response: { status } }),

  /** The first `n` calls fail with `status`, then calls go through to Prism. */
  failThenRecover: async (n: number, status = 503) => {
    for (let i = 0; i < n; i++) {
      await stub({
        priority: 1,
        scenarioName: 'flaky-provider',
        requiredScenarioState: i === 0 ? 'Started' : `failed-${i}`,
        newScenarioState: `failed-${i + 1}`,
        request: onUsers(),
        response: { status },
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

  /** Every call answers after `ms` milliseconds (longer than the API timeout = a timeout). */
  slow: (ms: number) =>
    stub({ priority: 1, request: onUsers(), response: { proxyBaseUrl: PRISM, fixedDelayMilliseconds: ms } }),

  /** The connection is dropped without any HTTP answer. */
  connectionReset: () => stub({ priority: 1, request: onUsers(), response: { fault: 'CONNECTION_RESET_BY_PEER' } }),
};
