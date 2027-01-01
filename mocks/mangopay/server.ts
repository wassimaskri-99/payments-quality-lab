// Mangopay mock that remembers: a card pay-in, its payment page, its result, its refunds, and the notifications of the results.
// Everything else goes to Prism, which only knows the contract. Used by the front-end (scripts/front.sh, tests/front) and by
// the demonstration on AWS (infra/aws), where it has another address and is stopped every night.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomInt } from 'node:crypto';
import { type Buttons, buttons, paymentPage } from './payment-page';
import { keepState, readState } from './state-file';

const PORT = Number(process.env['MANGOPAY_MOCK_PORT'] ?? 4030);
const HOST = process.env['MANGOPAY_MOCK_HOST'] ?? '127.0.0.1';
const PRISM = process.env['MANGOPAY_MOCK_UPSTREAM'] ?? `http://127.0.0.1:${process.env['PRISM_PORT'] ?? 4010}`;
/** Where the browser of the payer finds the payment page. */
const PUBLIC_URL = process.env['MANGOPAY_MOCK_PUBLIC_URL'] ?? `http://127.0.0.1:${PORT}`;
const STATE_FILE = process.env['MANGOPAY_MOCK_STATE_FILE'];
/** Where Mangopay notifies: the /hooks/mangopay of payments-api. */
const HOOK_URL = process.env['HOOK_URL'];
/** The payer is back on the shop before the notification arrives, as with the real Mangopay. */
const HOOK_DELAY_MS = Number(process.env['HOOK_DELAY_MS'] ?? 1500);
const HOOK_ATTEMPTS = 5;
/** `later`: a refund is answered CREATED, and its result comes with the notification. Otherwise it is done at once. */
const REFUNDS_LATER = process.env['REFUND_RESULT'] === 'later';

interface Funds {
  readonly Amount: number;
  readonly Currency: string;
}

interface Payin {
  readonly Id: string;
  readonly AuthorId: string;
  readonly ReturnURL: string;
  readonly RedirectURL: string;
  readonly DebitedFunds: Funds;
  Status: 'CREATED' | 'SUCCEEDED' | 'FAILED';
  ResultCode: string | null;
  ResultMessage: string | null;
  [other: string]: unknown;
}

interface Refund {
  readonly Id: string;
  readonly InitialTransactionId: string;
  readonly DebitedFunds: Funds;
  Status: 'CREATED' | 'SUCCEEDED';
  [other: string]: unknown;
}

const payins = new Map<string, Payin>();
const refunds = new Map<string, Refund>();
/** First answer of each Idempotency-Key: Mangopay gives 409 to a key it knows (docs/adr/0012-mangopay-idempotency.md). */
const answers = new Map<string, Payin | Refund>();
const memory = { payins, refunds, answers };
readState(STATE_FILE, memory);

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const randomId = (length: number) => Array.from({ length }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
const seconds = () => Math.floor(Date.now() / 1000);

async function textOf(req: IncomingMessage): Promise<string> {
  let text = '';
  for await (const chunk of req) text += String(chunk);
  return text;
}

function json(res: ServerResponse, status: number, body: object): void {
  res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
}

/** No `form-action`: Chrome also applies it to the way back to the shop, which is on another site when it is not on AWS. */
const PAGE_POLICY = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'";

function html(res: ServerResponse, status: number, body: string): void {
  const headers = { 'Cache-Control': 'no-store', 'Content-Security-Policy': PAGE_POLICY };
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', ...headers }).end(body);
}

const KEY_USED = { Message: 'Idempotency key already used' };
const keyOf = (req: IncomingMessage) => String(req.headers['idempotency-key'] ?? '');
const isKnownKey = (req: IncomingMessage) => answers.has(keyOf(req));
const remember = (req: IncomingMessage, answer: Payin | Refund) =>
  void (keyOf(req) && answers.set(keyOf(req), { ...answer }));

async function createPayin(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const request = JSON.parse(await textOf(req)) as Pick<Payin, 'AuthorId' | 'ReturnURL' | 'DebitedFunds'>;
  if (isKnownKey(req)) return json(res, 409, KEY_USED);
  const Id = `payin_m_${randomId(26)}`;
  const payin: Payin = {
    ...request,
    Id,
    Status: 'CREATED',
    ResultCode: null,
    ResultMessage: null,
    RedirectURL: `${PUBLIC_URL}/secure-mode/${Id}`,
    Type: 'PAYIN',
    Nature: 'REGULAR',
    PaymentType: 'CARD',
    ExecutionType: 'WEB',
    CreationDate: seconds(),
    ExecutionDate: null,
  };
  payins.set(Id, payin);
  remember(req, payin);
  keepState(STATE_FILE, memory);
  json(res, 200, payin);
}

/** Why Mangopay refuses this refund; undefined = it does it. */
function refusal(payin: Payin, author: string, { Amount, Currency }: Funds): string | undefined {
  if (payin.Status !== 'SUCCEEDED') return 'The pay-in has not succeeded';
  if (author !== payin.AuthorId) return 'The author is not the one of the pay-in';
  const given = [...refunds.values()].filter(refund => refund.InitialTransactionId === payin.Id);
  const left = given.reduce((amount, refund) => amount - refund.DebitedFunds.Amount, payin.DebitedFunds.Amount);
  return Currency !== payin.DebitedFunds.Currency || Amount > left ? 'More than what is left' : undefined;
}

async function createRefund(req: IncomingMessage, res: ServerResponse, payinId: string): Promise<void> {
  const request = JSON.parse(await textOf(req)) as { AuthorId: string; DebitedFunds?: Funds };
  if (isKnownKey(req)) return json(res, 409, KEY_USED);
  const payin = payins.get(payinId);
  if (!payin) return json(res, 404, { Message: 'Pay-in not found' });
  const DebitedFunds = request.DebitedFunds ?? payin.DebitedFunds;
  const Message = refusal(payin, request.AuthorId, DebitedFunds);
  if (Message) return json(res, 400, { Message });
  const refund: Refund = {
    ...request,
    Id: `refund_m_${randomId(26)}`,
    DebitedFunds,
    InitialTransactionId: payin.Id,
    Status: REFUNDS_LATER ? 'CREATED' : 'SUCCEEDED',
    Nature: 'REFUND',
    CreationDate: seconds(),
  };
  refunds.set(refund.Id, refund);
  remember(req, refund);
  keepState(STATE_FILE, memory);
  json(res, 200, refund);
  if (REFUNDS_LATER) await new Promise(resolve => setTimeout(resolve, HOOK_DELAY_MS));
  Object.assign(refund, { Status: 'SUCCEEDED', ResultCode: '000000', ResultMessage: 'Success' });
  keepState(STATE_FILE, memory);
  await notify(refund.Id, 'PAYIN_REFUND_SUCCEEDED');
}

/** Sends the result until it is accepted. Quicker than Mangopay (10 minutes between two tries). */
async function notify(id: string, eventType: string): Promise<void> {
  if (!HOOK_URL) return;
  const query = `EventType=${eventType}&RessourceId=${id}&Date=${seconds()}`;
  for (let attempt = 1; attempt <= HOOK_ATTEMPTS; attempt++) {
    await new Promise(resolve => setTimeout(resolve, HOOK_DELAY_MS * attempt));
    const status = await fetch(`${HOOK_URL}?${query}`).then(
      answer => answer.status,
      () => 0,
    );
    if (status === 200) return;
    console.error(`mangopay mock: notification of ${id} not accepted (${status || 'no answer'})`);
  }
}

/** The payer has pressed a button of the payment page: a result is final, and the payer goes back to the shop. */
function finish(res: ServerResponse, payin: Payin, choice: Buttons): void {
  if (payin.Status === 'CREATED') {
    const { code, message } = buttons[choice];
    Object.assign(payin, {
      Status: code === '000000' ? 'SUCCEEDED' : 'FAILED',
      ResultCode: code,
      ResultMessage: message,
      ExecutionDate: seconds(),
    });
    keepState(STATE_FILE, memory);
    void notify(payin.Id, `PAYIN_NORMAL_${payin.Status}`);
  }
  const back = new URL(payin.ReturnURL);
  back.searchParams.set('transactionId', payin.Id);
  res.writeHead(303, { Location: back.href }).end();
}

function securePage(req: IncomingMessage, res: ServerResponse, id: string, choice: string | undefined): void {
  const payin = payins.get(id);
  if (!payin) return html(res, 404, 'Unknown payment');
  if (req.method === 'POST' && choice !== undefined && choice in buttons) return finish(res, payin, choice as Buttons);
  html(res, 200, paymentPage(payin));
}

async function toPrism(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await textOf(req);
  const kept = ['authorization', 'content-type', 'idempotency-key', 'x-request-id'];
  const headers = Object.fromEntries(
    kept.flatMap(name => (req.headers[name] ? [[name, String(req.headers[name])]] : [])),
  );
  const answer = await fetch(`${PRISM}${req.url}`, { method: req.method, headers, ...(body ? { body } : {}) });
  res.writeHead(answer.status, { 'Content-Type': answer.headers.get('content-type') ?? 'application/json' });
  res.end(await answer.text());
}

/** What this mock remembers of a GET: a pay-in, a refund, or the first answer to an Idempotency-Key. */
function remembered(path: string): object | undefined {
  const original = answers.get(path.replace('/responses/', ''));
  if (original) return { StatusCode: '200', Resource: original };
  return payins.get(path.replace('/payins/', '')) ?? refunds.get(path.replace('/refunds/', ''));
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const [, first, second, third] = new URL(req.url ?? '/', PUBLIC_URL).pathname.split('/');
  if (first === 'secure-mode' && second) return securePage(req, res, second, third);
  const path = (req.url ?? '').replace(/^\/v2\.01\/[^/]+/, '');
  return req.method === 'POST' ? create(req, res, path) : read(req, res, path);
}

async function create(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
  if (path === '/payins/card/web') return createPayin(req, res);
  const refunded = /^\/payins\/([^/]+)\/refunds$/.exec(path)?.[1];
  return refunded ? createRefund(req, res, refunded) : toPrism(req, res);
}

async function read(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
  const known = remembered(path);
  if (known) return json(res, 200, known);
  if (/^\/(payins|refunds)\//.test(path)) return json(res, 404, { Message: 'Resource not found' });
  return toPrism(req, res);
}

const server = createServer((req, res) => {
  handle(req, res).catch((error: unknown) => {
    console.error('mangopay mock:', error instanceof Error ? error.message : error);
    if (!res.headersSent) json(res, 502, { Message: 'mock failure' });
  });
});
server.listen(PORT, HOST);
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => process.exit(0));
