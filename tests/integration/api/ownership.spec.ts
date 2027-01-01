import { type APIRequestContext, type APIResponse, expect, test } from '@playwright/test';
import { validateAgainst } from '@support/contract';
import { newKey } from '@support/keys';
import { aPayment, pay, refund } from '@support/payins';
import { asAdmin, asNewUser, asNobody } from '@support/sessions';

// Who can use what (docs/adr/0014-accounts-sessions-authorisation.md): one table for every route that needs a session.
const WHO = ['nobody', 'owner', 'other user', 'admin'] as const;
type Who = (typeof WHO)[number];

const ROUTES: readonly {
  readonly route: string;
  readonly call: (request: APIRequestContext, ids: Ids, headers: Record<string, string>) => Promise<APIResponse>;
  readonly expected: Readonly<Record<Who, readonly [number, string?]>>;
}[] = [
  {
    route: 'GET /session',
    call: (request, _ids, headers) => request.get('/session', { headers }),
    expected: { nobody: [401, 'UNAUTHENTICATED'], owner: [200], 'other user': [200], admin: [200] },
  },
  {
    route: 'GET /users/{id}',
    call: (request, { payerId }, headers) => request.get(`/users/${payerId}`, { headers }),
    expected: { nobody: [401, 'UNAUTHENTICATED'], owner: [200], 'other user': [404, 'NOT_FOUND'], admin: [200] },
  },
  {
    route: 'POST /payins',
    call: (request, { payerId }, headers) => pay(request, aPayment(payerId), headers),
    expected: {
      nobody: [401, 'UNAUTHENTICATED'],
      owner: [201],
      'other user': [422, 'PAYER_NOT_FOUND'],
      admin: [422, 'PAYER_NOT_FOUND'],
    },
  },
  {
    route: 'GET /payins/{id}',
    call: (request, { payinId }, headers) => request.get(`/payins/${payinId}`, { headers }),
    expected: { nobody: [401, 'UNAUTHENTICATED'], owner: [200], 'other user': [404, 'NOT_FOUND'], admin: [200] },
  },
  {
    route: 'GET /payins',
    call: (request, _ids, headers) => request.get('/payins', { headers }),
    expected: { nobody: [401, 'UNAUTHENTICATED'], owner: [200], 'other user': [200], admin: [200] },
  },
  ...['/admin/payins', '/admin/payins/{id}', '/admin/payers', '/admin/dashboard'].map(path => ({
    route: `GET ${path}`,
    call: (request: APIRequestContext, { payinId }: Ids, headers: Record<string, string>) =>
      request.get(path.replace('{id}', payinId), { headers }),
    expected: {
      nobody: [401, 'UNAUTHENTICATED'],
      owner: [403, 'FORBIDDEN'],
      'other user': [403, 'FORBIDDEN'],
      admin: [200],
    } as const,
  })),
  {
    route: 'POST /admin/payins/{id}/refunds',
    call: (request, { payinId }, headers) => refund(request, payinId, 1, headers),
    expected: {
      nobody: [401, 'UNAUTHENTICATED'],
      owner: [403, 'FORBIDDEN'],
      'other user': [403, 'FORBIDDEN'],
      admin: [409, 'PAYIN_NOT_REFUNDABLE'], // allowed, but this pay-in waits for its result
    },
  },
];

interface Ids {
  readonly payerId: string;
  readonly payinId: string;
}

test.describe('Who can use what', () => {
  /** A payer with a pay-in, and the headers of each caller. */
  async function people(request: APIRequestContext) {
    const [owner, other, admin] = [await asNewUser(request), await asNewUser(request), await asAdmin(request)];
    const res = await pay(request, aPayment(owner.payerId), owner.headers);
    const { id: payinId } = (await res.json()) as { id: string };
    const headers: Record<Who, Record<string, string>> = {
      nobody: {},
      owner: owner.headers,
      'other user': other.headers,
      admin: admin.headers,
    };
    return { ids: { payerId: owner.payerId, payinId }, headers };
  }

  for (const { route, call, expected } of ROUTES) {
    test(
      `${route}: ${WHO.map(who => `${who} ${expected[who][0]}`).join(', ')}`,
      { tag: '@test-session' },
      async ({ request, playwright, baseURL }) => {
        const nobody = await asNobody(playwright, baseURL);
        const { ids, headers } = await people(request);
        for (const who of WHO) {
          const res = await call(who === 'nobody' ? nobody : request, ids, headers[who]);
          const [status, code] = expected[who];
          const body = (await res.json()) as { code?: string };
          expect.soft([res.status(), body.code], who).toEqual([status, code]);
          if (code) expect.soft(validateAgainst('Error', body)).toEqual([]);
        }
        await nobody.dispose();
      },
    );
  }

  test(
    'what belongs to somebody else answers like what does not exist, byte for byte',
    { tag: '@test-session' },
    async ({ request }) => {
      const { ids, headers } = await people(request);
      const as = headers['other user'];
      const seen = async (res: APIResponse) => {
        const headers = Object.entries(res.headers()).filter(([name]) => !['x-request-id', 'date'].includes(name));
        return [res.status(), headers, await res.text()];
      };
      const [payin, noPayin] = [`/payins/${ids.payinId}`, '/payins/pay_000000000000'];
      expect(await seen(await request.get(payin, { headers: as }))).toEqual(
        await seen(await request.get(noPayin, { headers: as })),
      );
      const [payer, noPayer] = [`/users/${ids.payerId}`, '/users/usr_000000000000'];
      expect(await seen(await request.get(payer, { headers: as }))).toEqual(
        await seen(await request.get(noPayer, { headers: as })),
      );
      // the refused payerId is repeated: the one that was sent, known or not
      const refused = async (payerId: string) =>
        JSON.stringify(await seen(await pay(request, aPayment(payerId), as))).replaceAll(payerId, 'ID');
      expect(await refused(ids.payerId)).toBe(await refused('usr_000000000000'));
    },
  );

  test(
    'the Idempotency-Key and the body of somebody else: 422 PAYER_NOT_FOUND, never their payment',
    { tag: '@test-session' },
    async ({ request }) => {
      const [owner, other] = [await asNewUser(request), await asNewUser(request)];
      const [payment, key] = [aPayment(owner.payerId), newKey()];
      const { id } = await (await pay(request, payment, { ...owner.headers, 'Idempotency-Key': key })).json();
      for (const { headers } of [other, await asAdmin(request)]) {
        const stolen = await pay(request, payment, { ...headers, 'Idempotency-Key': key });
        expect([stolen.status(), (await stolen.json()).code]).toEqual([422, 'PAYER_NOT_FOUND']);
        expect(await stolen.text()).not.toContain(id);
      }
      const replay = await pay(request, payment, { ...owner.headers, 'Idempotency-Key': key });
      expect([replay.status(), (await replay.json()).id]).toEqual([201, id]);
    },
  );

  test('without a session, a body that is not valid is not even read: 401', async ({ request }) => {
    const res = await request.post('/payins', { data: { amount: 'everything' } });
    expect([res.status(), (await res.json()).code]).toEqual([401, 'UNAUTHENTICATED']);
  });

  test('what Mangopay and the monitoring call stays open', async ({ request }) => {
    for (const [url, status] of [
      ['/health', 200],
      ['/ready', 200],
      ['/hooks/mangopay', 400],
    ] as const) {
      expect((await request.get(url)).status(), url).toBe(status);
    }
  });
});
