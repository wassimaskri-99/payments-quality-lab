// Mangopay mock that remembers: a card pay-in, its payment page, its result and the notification of this result.
// Everything else goes to Prism, which only knows the contract. Used by the front-end (scripts/front.sh, tests/front).
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomInt } from 'node:crypto';
import { type Buttons, buttons, paymentPage } from './payment-page';

const PORT = Number(process.env['MANGOPAY_MOCK_PORT'] ?? 4030);
const PRISM = `http://127.0.0.1:${process.env['PRISM_PORT'] ?? 4010}`;
const SELF = `http://127.0.0.1:${PORT}`;
/** Where Mangopay notifies: the /hooks/mangopay of payments-api. */
const HOOK_URL = process.env['HOOK_URL'];
/** The payer is back on the shop before the notification arrives, as with the real Mangopay. */
const HOOK_DELAY_MS = Number(process.env['HOOK_DELAY_MS'] ?? 1500);
const HOOK_ATTEMPTS = 5;

interface Payin {
  readonly Id: string;
  readonly ReturnURL: string;
  readonly RedirectURL: string;
  readonly DebitedFunds: { readonly Amount: number; readonly Currency: string };
  Status: 'CREATED' | 'SUCCEEDED' | 'FAILED';
  ResultCode: string | null;
  ResultMessage: string | null;
  [other: string]: unknown;
}

const payins = new Map<string, Payin>();
/** First answer of each Idempotency-Key: Mangopay gives 409 to a key it knows (docs/adr/0012-mangopay-idempotency.md). */
const answers = new Map<string, Payin>();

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

function html(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(body);
}

async function createPayin(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const request = JSON.parse(await textOf(req)) as Pick<Payin, 'ReturnURL' | 'DebitedFunds'>;
  const key = req.headers['idempotency-key'];
  if (typeof key === 'string' && answers.has(key)) return json(res, 409, { Message: 'Idempotency key already used' });
  const Id = `payin_m_${randomId(26)}`;
  const payin: Payin = {
    ...request,
    Id,
    Status: 'CREATED',
    ResultCode: null,
    ResultMessage: null,
    RedirectURL: `${SELF}/secure-mode/${Id}`,
    Type: 'PAYIN',
    Nature: 'REGULAR',
    PaymentType: 'CARD',
    ExecutionType: 'WEB',
    CreationDate: seconds(),
    ExecutionDate: null,
  };
  payins.set(Id, payin);
  if (typeof key === 'string') answers.set(key, { ...payin });
  json(res, 200, payin);
}

/** Sends the result until it is accepted. Quicker than Mangopay (10 minutes between two tries). */
async function notify(payin: Payin): Promise<void> {
  if (!HOOK_URL) return;
  const query = `EventType=PAYIN_NORMAL_${payin.Status}&RessourceId=${payin.Id}&Date=${seconds()}`;
  for (let attempt = 1; attempt <= HOOK_ATTEMPTS; attempt++) {
    await new Promise(resolve => setTimeout(resolve, HOOK_DELAY_MS * attempt));
    const status = await fetch(`${HOOK_URL}?${query}`).then(
      answer => answer.status,
      () => 0,
    );
    if (status === 200) return;
    console.error(`mangopay mock: notification of ${payin.Id} not accepted (${status || 'no answer'})`);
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
    void notify(payin);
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

/** What this mock remembers of a GET: a pay-in, or the first answer to an Idempotency-Key. */
function remembered(path: string): object | undefined {
  const original = answers.get(path.replace('/responses/', ''));
  return original ? { StatusCode: '200', Resource: original } : payins.get(path.replace('/payins/', ''));
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const [, first, second, third] = new URL(req.url ?? '/', SELF).pathname.split('/');
  if (first === 'secure-mode' && second) return securePage(req, res, second, third);
  const path = (req.url ?? '').replace(/^\/v2\.01\/[^/]+/, '');
  if (req.method === 'POST' && path === '/payins/card/web') return createPayin(req, res);
  const known = remembered(path);
  if (known) return json(res, 200, known);
  if (path.startsWith('/payins/')) return json(res, 404, { Message: 'Pay-in not found' });
  return toPrism(req, res);
}

const server = createServer((req, res) => {
  handle(req, res).catch((error: unknown) => {
    console.error('mangopay mock:', error instanceof Error ? error.message : error);
    if (!res.headersSent) json(res, 502, { Message: 'mock failure' });
  });
});
server.listen(PORT, '127.0.0.1');
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => process.exit(0));
