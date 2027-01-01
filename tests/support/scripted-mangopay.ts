import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/** What Mangopay answers to one call. `cutAfterHeaders`: the connection is lost in the middle of the body. */
export interface ScriptedAnswer {
  readonly status?: number;
  readonly headers?: Record<string, string>;
  readonly body?: string;
  readonly cutAfterHeaders?: boolean;
  /** The headers leave at once, the body never comes. */
  readonly stalled?: boolean;
  /** The answer leaves only when this is settled. */
  readonly after?: Promise<unknown>;
}

interface ReceivedCall {
  readonly method: string;
  readonly path: string;
  readonly authorization: string;
  readonly idempotencyKey: string;
  /** As received; empty until the whole request is read. */
  body: string;
}

const UNFINISHED_BODY = '{"Id":';

function reply(res: ServerResponse, answer: ScriptedAnswer): void {
  const { status = 200, headers = {}, body = '', cutAfterHeaders, stalled } = answer;
  if (!cutAfterHeaders && !stalled) return void res.writeHead(status, headers).end(body);
  res.writeHead(status, { ...headers, 'Content-Length': '1000' });
  res.write(UNFINISHED_BODY, () => {
    if (cutAfterHeaders) res.destroy();
  });
}

/**
 * A Mangopay on localhost for the unit tests of the adapter: gives the answers of `script` in order (the last one
 * again and again) and a new token at each request, "token-1", "token-2"… unless `tokens` says otherwise.
 */
export async function startScriptedMangopay(script: ScriptedAnswer[], tokens: ScriptedAnswer[] = []) {
  const calls: ReceivedCall[] = [];
  const tokenCalls: ReceivedCall[] = [];
  const server = createServer((req, res) => {
    const call: ReceivedCall = {
      ...{ method: req.method ?? '', path: req.url ?? '', authorization: req.headers.authorization ?? '' },
      ...{ idempotencyKey: String(req.headers['idempotency-key'] ?? ''), body: '' },
    };
    const isToken = call.path.endsWith('/oauth/token');
    const received = isToken ? tokenCalls : calls;
    received.push(call);
    const newToken: ScriptedAnswer = {
      body: JSON.stringify({ access_token: `token-${tokenCalls.length}`, expires_in: 3600 }),
    };
    const answers = isToken ? tokens : script;
    const answer = answers[received.length - 1] ?? answers.at(-1) ?? newToken;
    req
      .on('data', (chunk: Buffer) => (call.body += chunk.toString()))
      .on('end', () => void Promise.resolve(answer.after).then(() => reply(res, answer)));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const stop = () =>
    new Promise<void>(resolve => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls, tokenCalls, stop };
}
