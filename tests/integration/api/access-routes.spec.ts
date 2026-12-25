import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import yaml from 'js-yaml';
import { type APIRequestContext, type APIResponse, expect, test } from '@playwright/test';
import { validateAgainst } from '@support/contract';
import { newKey } from '@support/keys';
import { newPayin } from '@support/payins';
import { asAdmin, asNewUser, asNobody } from '@support/sessions';

// The routes come from the contract, not from a list written here: an operation served tomorrow is attacked without anybody
// thinking of it (docs/adr/0014-accounts-sessions-authorisation.md).
interface Operation {
  readonly security?: readonly object[];
  readonly 'x-planned-in'?: string;
}
const METHODS = ['get', 'post', 'put', 'delete'] as const;
const { paths } = yaml.load(readFileSync('contracts/payments-api.yaml', 'utf8')) as {
  readonly paths: Readonly<Record<string, Readonly<Record<string, Operation>>>>;
};
const SERVED = Object.entries(paths).flatMap(([path, item]) =>
  METHODS.flatMap(method => {
    const operation = item[method];
    if (!operation || operation['x-planned-in']) return [];
    return [{ method, path, name: `${method.toUpperCase()} ${path}`, secured: operation.security !== undefined }];
  }),
);
type Served = (typeof SERVED)[number];
const SECURED = SERVED.filter(({ secured }) => secured);
const ADMIN = SECURED.filter(({ path }) => path.startsWith('/admin/'));
const WRITES = SERVED.filter(({ method }) => method !== 'get');

interface Ids {
  readonly payerId: string;
  readonly payinId: string;
}
const UNKNOWN: Ids = { payerId: 'usr_000000000000', payinId: 'pay_000000000000' };
const address = (path: string, { payerId, payinId }: Ids) =>
  path.replace('{id}', path.startsWith('/users/') ? payerId : payinId);

const call = (
  request: APIRequestContext,
  { method, path }: Pick<Served, 'path'> & { readonly method: string },
  ids: Ids,
  headers: Record<string, string>,
) =>
  request.fetch(address(path, ids), {
    method,
    headers: { ...(method === 'post' ? { 'Idempotency-Key': newKey() } : {}), ...headers },
    ...(method === 'post' ? { data: {} } : {}),
  });
const codeOf = async (res: APIResponse) => {
  const body = (await res.json()) as { readonly code?: string };
  expect.soft(validateAgainst('Error', body)).toEqual([]);
  return [res.status(), body.code];
};
const idsOf = ({ payin, owner }: Awaited<ReturnType<typeof newPayin>>): Ids => ({
  payerId: owner.payerId,
  payinId: payin.id,
});

test.describe('Every operation of the contract, attacked', () => {
  test('the contract has routes of each kind (or the tests below would prove nothing)', () => {
    expect(SECURED.length).toBeGreaterThanOrEqual(8);
    expect(ADMIN.length).toBeGreaterThanOrEqual(3);
    expect(WRITES.length).toBeGreaterThanOrEqual(5);
  });

  for (const operation of SECURED) {
    test(
      `${operation.name}: 401 without a session, with a guessed one and with one that was closed`,
      { tag: '@test-session' },
      async ({ request, playwright, baseURL }) => {
        const ids = idsOf(await newPayin(request));
        const closed = await asAdmin(request); // the one that could do the most
        expect((await request.delete('/session', { headers: closed.headers })).status()).toBe(204);
        const guessed = `session=${randomBytes(32).toString('base64url')}`;
        const nobody = await asNobody(playwright, baseURL);
        const callers: readonly Record<string, string>[] = [{}, { Cookie: guessed }, closed.headers];
        for (const headers of callers) {
          expect.soft(await codeOf(await call(nobody, operation, ids, headers))).toEqual([401, 'UNAUTHENTICATED']);
        }
        await nobody.dispose();
      },
    );
  }

  for (const operation of ADMIN) {
    test(`${operation.name}: 403 for a user, for its own payment too, known or not`, async ({ request }) => {
      const mine = await newPayin(request);
      for (const ids of [idsOf(mine), UNKNOWN]) {
        const res = await call(request, operation, ids, mine.owner.headers);
        expect.soft(await codeOf(res)).toEqual([403, 'FORBIDDEN']);
      }
    });
  }

  for (const operation of WRITES) {
    test(
      `${operation.name}: 403 when the page of another site sends it with the cookie of its visitor`,
      { tag: '@test-session' },
      async ({ request }) => {
        const mine = await newPayin(request);
        const admin = await asAdmin(request);
        for (const site of ['cross-site', 'same-site', 'Same-Origin', 'same-origin, cross-site']) {
          for (const { headers } of [mine.owner, admin]) {
            const res = await call(request, operation, idsOf(mine), { ...headers, 'Sec-Fetch-Site': site });
            expect.soft(await codeOf(res), site).toEqual([403, 'FORBIDDEN']);
          }
        }
        expect((await request.get('/session', { headers: mine.owner.headers })).status()).toBe(200); // not signed out
      },
    );
  }

  for (const { path, name } of SECURED.filter(
    o => o.method === 'get' && o.path.includes('{id}') && !ADMIN.includes(o),
  )) {
    test(`${name}: HEAD says nothing more about somebody else than about nobody`, async ({ request }) => {
      const [theirs, me] = [idsOf(await newPayin(request)), await asNewUser(request)];
      const seen = async (ids: Ids) => {
        const res = await call(request, { method: 'head', path }, ids, me.headers);
        const headers = Object.entries(res.headers()).filter(([header]) => !['x-request-id', 'date'].includes(header));
        return [res.status(), headers];
      };
      const answer = await seen(theirs);
      expect(answer[0]).toBe(404);
      expect(answer).toEqual(await seen(UNKNOWN));
    });
  }
});
