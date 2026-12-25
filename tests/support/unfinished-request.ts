import { connect } from 'node:net';

interface RawAnswer {
  readonly status: number;
  readonly headers: string;
  readonly body: string;
}

/**
 * Opens a connection and sends a GET without its last line: for the server the request has begun, no handler runs yet.
 * `complete` sends the end; resolves with what was received once the server has closed the connection.
 */
export async function unfinishedRequest(
  baseUrl: string,
  path: string,
): Promise<{ complete: () => Promise<RawAnswer> }> {
  const { hostname, port } = new URL(baseUrl);
  const socket = connect(Number(port), hostname);
  let received = '';
  socket.on('data', chunk => (received += chunk.toString()));
  const closed = new Promise<void>((resolve, reject) => socket.on('close', () => resolve()).on('error', reject));
  closed.catch(() => undefined); // told by `complete`
  await new Promise<void>(resolve => socket.write(`GET ${path} HTTP/1.1\r\nHost: api\r\n`, () => resolve()));
  return {
    complete: async () => {
      socket.write('\r\n');
      await closed;
      const [headers = '', body = ''] = received.split('\r\n\r\n');
      return { status: Number(headers.split(' ')[1]), headers, body };
    },
  };
}
