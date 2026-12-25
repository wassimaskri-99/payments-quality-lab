import { connect } from 'node:net';

interface RawAnswer {
  readonly status: number;
  readonly headers: string;
  readonly body: string;
}

/** Opens a connection, sends these bytes and nothing more; resolves with what was received once it is closed. */
export async function rawConnection(baseUrl: string, bytes: string) {
  const { hostname, port } = new URL(baseUrl);
  const socket = connect(Number(port), hostname);
  let received = '';
  socket.on('data', chunk => (received += chunk.toString()));
  const closed = new Promise<void>((resolve, reject) => socket.on('close', () => resolve()).on('error', reject));
  closed.catch(() => undefined); // told by `answer`
  await new Promise<void>(resolve => (bytes ? socket.write(bytes, () => resolve()) : socket.on('connect', resolve)));
  const answer = async (): Promise<RawAnswer> => {
    await closed;
    const [headers = '', body = ''] = received.split('\r\n\r\n');
    return { status: Number(headers.split(' ')[1]), headers, body };
  };
  return { socket, answer };
}

/**
 * Opens a connection and sends a GET without its last line: for the server the request has begun, no handler runs yet.
 * `complete` sends the end; resolves with what was received once the server has closed the connection.
 */
export async function unfinishedRequest(
  baseUrl: string,
  path: string,
  headers: Record<string, string> = {},
): Promise<{ complete: () => Promise<RawAnswer> }> {
  const lines = Object.entries({ Host: 'api', ...headers }).map(([name, value]) => `${name}: ${value}\r\n`);
  const { socket, answer } = await rawConnection(baseUrl, `GET ${path} HTTP/1.1\r\n${lines.join('')}`);
  return {
    complete: () => {
      socket.write('\r\n');
      return answer();
    },
  };
}
