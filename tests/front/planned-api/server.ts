// Stands in front of payments-api for the browser tests and answers what it does not serve yet (contract 0.6.0):
// accounts, session, lists, refunds, dashboard. Payers and pay-ins are still those of the real API, which stays the one
// to call Mangopay. Its own answers are checked against the contract. To delete once PQL-21 to 28 are merged
// (apps/checkout-web/README.md, "À brancher").
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { CreateAccountInput, Credentials, Money, Payin, Refund, User } from '@checkout-client/client';
import { validateAgainst } from '../../support/contract';
import { isPasswordOf } from '../admin-account';
import { dashboardOf } from './dashboard';
import {
  type Account,
  type KeptRefund,
  accounts,
  attempts,
  leftOf,
  newId,
  pageOf,
  payins,
  refunds,
  sessions,
  withRefunds,
} from './state';

const PORT = Number(process.env['PORT']);
const API = process.env['PAYMENTS_API_URL'] ?? '';
const MANGOPAY = process.env['MANGOPAY_BASE_URL'] ?? '';
const MANGOPAY_TIMEOUT_MS = 800;
const MAX_ATTEMPTS = 10;
const WINDOW_MS = 15 * 60_000;
const SESSION_MS = 8 * 3600_000;

for (const entry of (process.env['ADMIN_ACCOUNTS'] ?? '').split(',').filter(Boolean)) {
  const [email = '', hash = ''] = entry.split('=');
  accounts.push({ id: newId('acc'), role: 'admin', email, hasPassword: password => isPasswordOf(hash, password) });
}

interface Call {
  readonly method: string;
  readonly path: string;
  readonly query: URLSearchParams;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly account: Account | undefined;
}
interface Answer {
  readonly status: number;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
}
type SignedIn = Call & { readonly account: Account };

const error = (status: number, code: string, headers?: Record<string, string>): Answer => ({
  status,
  body: { code, message: `planned API: ${code}` },
  ...(headers && { headers }),
});
const NOT_FOUND = error(404, 'NOT_FOUND');
const INVALID = error(400, 'VALIDATION_ERROR');

/** An answer of ours: it must be the one the contract promises. */
function ok(schema: string, body: unknown, status = 200, headers: Record<string, string> = {}): Answer {
  const problems = validateAgainst(schema, body);
  if (problems.length > 0) throw new Error(`${schema}: ${problems.join(', ')}`);
  return { status, body, headers };
}

/** The real API answers, maybe with an error: its status, its headers and its body are given as they are. */
async function forward({ method, path, headers, body }: Call, sent = body, to = path): Promise<Answer> {
  const kept = ['content-type', 'idempotency-key', 'x-request-id'].filter(name => headers[name] !== undefined);
  const res = await fetch(`${API}${to}`, {
    method,
    headers: Object.fromEntries(kept.map(name => [name, headers[name] ?? ''])),
    ...(sent && { body: sent }),
  });
  const text = await res.text();
  const passed = ['x-request-id', 'retry-after', 'idempotent-replayed'].flatMap(name => {
    const value = res.headers.get(name);
    return value === null ? [] : [[name, value] as const];
  });
  return { status: res.status, body: JSON.parse(text) as unknown, headers: Object.fromEntries(passed) };
}

async function readPayin(id: string): Promise<Payin | undefined> {
  const res = await fetch(`${API}/payins/${encodeURIComponent(id)}`);
  return res.ok ? withRefunds((await res.json()) as Payin) : undefined;
}
const parsed = <T>(schema: string, { body }: Call): T | undefined => {
  const value = JSON.parse(body) as T;
  return validateAgainst(schema, value).length === 0 ? value : undefined;
};

async function createAccount(call: Call): Promise<Answer> {
  const input = parsed<CreateAccountInput>('CreateAccountRequest', call);
  const key = call.headers['idempotency-key'];
  if (!input || !key) return INVALID;
  const { password, ...details } = input;
  const email = details.email.toLowerCase();
  const known = accounts.find(account => account.key === key);
  if (known?.payer) {
    const same = known.email === email && known.hasPassword(password);
    return same
      ? ok('User', known.payer, 201, { 'Idempotent-Replayed': 'true' })
      : error(422, 'IDEMPOTENCY_KEY_REUSED');
  }
  if (accounts.some(account => account.email === email)) return error(409, 'EMAIL_ALREADY_USED');
  const answer = await forward(call, JSON.stringify(details), '/users');
  if (answer.status !== 201 || accounts.some(account => account.key === key)) return answer;
  const hasPassword = (typed: string) => typed === password;
  accounts.push({ id: newId('acc'), role: 'user', email, hasPassword, payer: answer.body as User, key });
  return answer;
}

const cookie = (token: string, rest = '') => ({
  'Set-Cookie': `session=${token}; HttpOnly; Path=/; SameSite=Lax${rest}`,
});
const sessionOf = ({ id, role, email, payer }: Account) => ({
  accountId: id,
  role,
  email,
  ...(payer && { payerId: payer.id }),
  expiresAt: new Date(Date.now() + SESSION_MS).toISOString(),
});

function signIn(call: Call): Answer {
  const input = parsed<Credentials>('CreateSessionRequest', call);
  if (!input) return INVALID;
  const email = input.email.toLowerCase();
  const recent = attempts.get(email);
  const tries = recent && Date.now() - recent.since < WINDOW_MS ? recent : { count: 0, since: Date.now() };
  attempts.set(email, { ...tries, count: tries.count + 1 });
  if (tries.count >= MAX_ATTEMPTS) {
    const seconds = Math.ceil((tries.since + WINDOW_MS - Date.now()) / 1000);
    return error(429, 'TOO_MANY_ATTEMPTS', { 'Retry-After': String(seconds) });
  }
  const account = accounts.find(known => known.email === email);
  if (!account?.hasPassword(input.password)) return error(401, 'INVALID_CREDENTIALS');
  attempts.delete(email);
  const token = randomBytes(32).toString('base64url');
  sessions.set(token, account);
  return ok('Session', sessionOf(account), 200, cookie(token));
}

const tokenOf = ({ cookie: sent = '' }: Readonly<Record<string, string>>) =>
  /(?:^|; )session=([^;]+)/.exec(sent)?.[1] ?? '';

function signOut({ headers }: Call): Answer {
  sessions.delete(tokenOf(headers));
  return { status: 204, headers: cookie('', '; Max-Age=0') };
}

async function createPayin(call: SignedIn): Promise<Answer> {
  const { payer } = call.account;
  const { payerId } = JSON.parse(call.body) as { payerId?: string };
  if (!payer || payerId !== payer.id) return error(422, 'PAYER_NOT_FOUND');
  const answer = await forward(call);
  const { id } = answer.body as Payin;
  if (answer.status === 201 && !payins.some(known => known.id === id)) payins.push({ id, payer });
  return answer;
}

async function getPayin(call: SignedIn): Promise<Answer> {
  const answer = await forward(call);
  if (answer.status !== 200) return answer;
  const payin = answer.body as Payin;
  const { role, payer } = call.account;
  return role === 'admin' || payin.payerId === payer?.id ? { ...answer, body: withRefunds(payin) } : NOT_FOUND;
}

/** The newest first, as they are now at the real API. */
async function allPayins(isWanted: (payer: User) => boolean = () => true) {
  const wanted = payins.filter(({ payer }) => isWanted(payer)).reverse();
  const read = await Promise.all(wanted.map(async ({ id, payer }) => ({ payin: await readPayin(id), payer })));
  return read.flatMap(({ payin, payer }) => (payin ? [{ payin, payer }] : []));
}

async function listPayins({ query, account }: SignedIn): Promise<Answer> {
  const mine = (await allPayins(({ id }) => id === account.payer?.id)).map(({ payin }) => payin);
  return ok(
    'PayinPage',
    pageOf(mine, ({ id }) => id, query),
  );
}

type Row = Awaited<ReturnType<typeof allPayins>>[number];
const FILTERS: Readonly<Record<string, (row: Row, value: string) => boolean>> = {
  id: ({ payin }, value) => [payin.id, (payin as Payin & { providerPayinId: string }).providerPayinId].includes(value),
  payerId: ({ payer }, value) => payer.id === value,
  status: ({ payin }, value) => payin.status === value,
  refundStatus: ({ payin }, value) => refunds.some(r => r.payinId === payin.id && r.status === value),
  currency: ({ payin }, value) => payin.amount.currency === value,
  minAmount: ({ payin }, value) => payin.amount.value >= Number(value),
  maxAmount: ({ payin }, value) => payin.amount.value <= Number(value),
  createdFrom: ({ payin }, value) => payin.createdAt >= value,
  createdTo: ({ payin }, value) => payin.createdAt < value,
  limit: () => true,
  cursor: () => true,
};

async function adminListPayins({ query }: Call): Promise<Answer> {
  const filters = [...query];
  if (filters.some(([name, value]) => !FILTERS[name] || value === '')) return INVALID;
  const rows = (await allPayins()).filter(row => filters.every(([name, value]) => FILTERS[name]?.(row, value)));
  return ok(
    'AdminPayinPage',
    pageOf(rows, ({ payin }) => payin.id, query),
  );
}

function withoutKey(kept: KeptRefund): Refund {
  const refund: Partial<typeof kept> = { ...kept };
  delete refund.key;
  return refund as Refund;
}

async function adminReadPayin(id: string): Promise<Answer> {
  const row = (await allPayins()).find(({ payin }) => payin.id === id);
  if (!row) return NOT_FOUND;
  return ok('AdminPayin', { ...row, refunds: refunds.filter(({ payinId }) => payinId === id).map(withoutKey) });
}

/**
 * Mangopay is asked through WireMock, so that a test makes a refund slow, refused or without a result with the stubs it
 * will still use on the real API. 404: the mock of Mangopay does not know refunds yet, the money is given back.
 */
async function askMangopay(payin: Payin, { value, currency }: Money, author: string): Promise<Refund['status']> {
  const { providerPayinId } = payin as Payin & { providerPayinId: string };
  const funds = (Amount: number) => ({ Currency: currency, Amount });
  const res = await fetch(`${MANGOPAY}/v2.01/mock-client/payins/${providerPayinId}/refunds`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ AuthorId: author, DebitedFunds: funds(value), Fees: funds(0) }),
    signal: AbortSignal.timeout(MANGOPAY_TIMEOUT_MS),
  }).catch(() => undefined);
  if (!res || res.status >= 500) return 'CREATED';
  if (res.status === 404) return 'SUCCEEDED';
  return res.ok ? ((await res.json()) as { Status: Refund['status'] }).Status : 'FAILED';
}

async function createRefund(call: SignedIn, payinId: string): Promise<Answer> {
  const amount = parsed<{ amount: Money }>('CreateRefundRequest', call)?.amount;
  const key = call.headers['idempotency-key'];
  if (!amount || !key) return INVALID;
  const row = (await allPayins()).find(({ payin }) => payin.id === payinId);
  if (!row) return NOT_FOUND;
  const known = refunds.find(refund => refund.key === key);
  if (known) return replayed(known, payinId, amount);
  if (row.payin.status !== 'SUCCEEDED') return error(409, 'PAYIN_NOT_REFUNDABLE');
  const fits = amount.currency === row.payin.amount.currency && amount.value <= leftOf(row.payin);
  return fits ? recordRefund(call.account, row, amount, key) : error(422, 'REFUND_EXCEEDS_PAYIN');
}

function replayed(known: KeptRefund, payinId: string, { value }: Money): Answer {
  const same = known.payinId === payinId && known.amount.value === value;
  if (!same) return error(422, 'IDEMPOTENCY_KEY_REUSED');
  return ok('Refund', withoutKey(known), 201, { 'Idempotent-Replayed': 'true' });
}

async function recordRefund(admin: Account, { payin, payer }: Row, amount: Money, key: string): Promise<Answer> {
  const now = new Date().toISOString();
  const requestedBy = { accountId: admin.id, email: admin.email };
  const dates = { createdAt: now, updatedAt: now };
  const refund: KeptRefund = {
    id: newId('ref'),
    payinId: payin.id,
    amount,
    status: 'CREATED',
    requestedBy,
    ...dates,
    key,
  };
  refunds.push(refund);
  refund.status = await askMangopay(payin, amount, payer.providerUserId);
  return ok('Refund', withoutKey(refund), 201);
}

function adminListPayers({ query }: Call): Answer {
  const wanted = query.get('id');
  const all = accounts.flatMap(({ payer }) => (payer ? [payer] : [])).reverse();
  const found = all.filter(({ id }) => wanted === null || id === wanted);
  return ok(
    'UserPage',
    pageOf(found, ({ id }) => id, query),
  );
}

const forAdmin = (call: SignedIn, id: string | undefined): Promise<Answer> | Answer => {
  const what = `${call.method} ${id ? call.path.replace(id, ':id') : call.path}`;
  switch (what) {
    case 'GET /admin/payins':
      return adminListPayins(call);
    case 'GET /admin/payins/:id':
      return adminReadPayin(id ?? '');
    case 'POST /admin/payins/:id/refunds':
      return createRefund(call, id ?? '');
    case 'GET /admin/payers':
      return adminListPayers(call);
    case 'GET /admin/dashboard':
      return allPayins().then(rows =>
        ok(
          'Dashboard',
          dashboardOf(
            rows.map(({ payin }) => payin),
            call.query,
          ),
        ),
      );
    default:
      return NOT_FOUND;
  }
};

function forSignedIn(call: SignedIn): Promise<Answer> | Answer {
  const [, first, second, third] = call.path.split('/');
  const { role, payer } = call.account;
  if (first === 'admin') return role === 'admin' ? forAdmin(call, third) : error(403, 'FORBIDDEN');
  if (first === 'users') return role === 'admin' || second === payer?.id ? forward(call) : NOT_FOUND;
  if (first === 'session') return ok('Session', sessionOf(call.account));
  if (second !== undefined) return getPayin(call);
  return call.method === 'POST' ? createPayin(call) : listPayins(call);
}

const OPEN: Readonly<Record<string, (call: Call) => Promise<Answer> | Answer>> = {
  'POST /accounts': createAccount,
  'POST /session': signIn,
  'DELETE /session': signOut,
};

function answerTo(call: Call): Promise<Answer> | Answer {
  const site = call.headers['sec-fetch-site'] ?? 'none';
  if (call.method !== 'GET' && !['same-origin', 'none'].includes(site)) return error(403, 'FORBIDDEN');
  const open = OPEN[`${call.method} ${call.path}`];
  if (open) return open(call);
  const { account } = call;
  return account ? forSignedIn({ ...call, account }) : error(401, 'UNAUTHENTICATED');
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  let body = '';
  for await (const chunk of req) body += String(chunk);
  const { pathname, searchParams } = new URL(req.url ?? '/', API);
  const headers = req.headers as Record<string, string>;
  const account = sessions.get(tokenOf(headers));
  const { method = 'GET' } = req;
  const answer = await answerTo({ method, path: pathname, query: searchParams, headers, body, account });
  const always = { 'x-request-id': randomUUID(), 'cache-control': 'no-store', 'content-type': 'application/json' };
  res.writeHead(answer.status, { ...always, ...answer.headers });
  res.end(answer.body === undefined ? undefined : JSON.stringify(answer.body));
}

const server = createServer((req, res) => {
  handle(req, res).catch((cause: unknown) => {
    console.error('planned API:', cause);
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ code: 'INTERNAL_ERROR', message: 'planned API failure' }));
  });
});
server.listen(PORT, '127.0.0.1');
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => process.exit(0));
