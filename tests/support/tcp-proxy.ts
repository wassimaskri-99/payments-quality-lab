import { connect, createServer, type AddressInfo, type Server, type Socket } from 'node:net';

/**
 * A TCP proxy in front of PostgreSQL or Kafka to simulate their failures without touching the shared container:
 * `down` refuses and cuts every connection, `silent` accepts bytes and never answers, `hold` is a very slow
 * network: the bytes wait until `release`.
 */
export class TcpProxy {
  mode: 'up' | 'silent' | 'down' | 'held' = 'up';
  private held: (() => void)[] = [];
  private readonly sockets = new Set<Socket>();
  private readonly server: Server;

  constructor(private readonly targetPort: number) {
    this.server = createServer(client => this.accept(client));
  }

  /** On a free port, unless one is given. */
  async start(port = 0): Promise<number> {
    await new Promise<void>(resolve => this.server.listen(port, '127.0.0.1', resolve));
    return (this.server.address() as AddressInfo).port;
  }

  down(): void {
    this.mode = 'down';
    for (const socket of this.sockets) socket.destroy();
  }

  hold(): void {
    this.mode = 'held';
  }

  release(): void {
    this.mode = 'up';
    for (const deliver of this.held.splice(0)) deliver();
  }

  async stop(): Promise<void> {
    this.down();
    await new Promise(resolve => this.server.close(resolve));
  }

  private accept(client: Socket): void {
    if (this.mode === 'down') return void client.destroy();
    const upstream = connect(this.targetPort, '127.0.0.1');
    for (const [from, to] of [
      [client, upstream],
      [upstream, client],
    ] as const) {
      this.sockets.add(from);
      from.on('data', chunk => {
        if (this.mode === 'up') to.write(chunk);
        if (this.mode === 'held') this.held.push(() => to.writable && to.write(chunk));
      });
      from.on('error', () => to.destroy());
      from.on('close', () => {
        this.sockets.delete(from);
        to.destroy();
      });
    }
  }
}
