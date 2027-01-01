import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { HIGH_LIMITS } from './limits';
import { LANE } from './ports';

/** A service of its own, in its own process: can be stopped, killed and started again by a test. */
class ServiceProcess {
  readonly url: string;
  /** Everything the process has printed. */
  output = '';
  private child: ChildProcess | undefined;

  constructor(
    private readonly entryPoint: string,
    port: number,
    private readonly env: Record<string, string>,
  ) {
    this.url = `http://127.0.0.1:${port}`;
  }

  /** `changes`: other settings, for this start only. */
  async start(changes: Record<string, string> = {}): Promise<void> {
    const child = spawn(process.execPath, ['--import', 'tsx', this.entryPoint], {
      env: { ...process.env, ...this.env, ...changes },
      stdio: ['inherit', 'pipe', 'pipe'],
    });
    for (const [from, to] of [
      [child.stdout, process.stdout],
      [child.stderr, process.stderr],
    ] as const) {
      from.on('data', (chunk: Buffer) => {
        this.output += chunk.toString();
        to.write(chunk);
      });
    }
    this.child = child;
    while (!(await this.answers())) {
      if (child.exitCode !== null) throw new Error(`${this.entryPoint} stopped at start-up (exit ${child.exitCode})`);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }

  /** Sends the signal and waits for the end; returns the exit code (null when killed). */
  async stop(signal: 'SIGTERM' | 'SIGKILL' = 'SIGTERM'): Promise<number | null> {
    const child = this.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return child?.exitCode ?? null;
    const ended = once(child, 'exit');
    child.kill(signal);
    await ended;
    return child.exitCode;
  }

  private answers = () =>
    fetch(`${this.url}/health`).then(
      res => res.ok,
      () => false,
    );
}

export class ApiProcess extends ServiceProcess {
  constructor(env: Record<string, string>) {
    const port = LANE.apiExtra;
    super('services/payments-api/src/main/server.ts', port, { LOG: 'off', ...HIGH_LIMITS, ...env, PORT: String(port) });
  }
}

export class WorkerProcess extends ServiceProcess {
  constructor(env: Record<string, string>) {
    const port = LANE.workerExtra;
    super('services/ledger-worker/src/main/worker.ts', port, { ...env, WORKER_PORT: String(port) });
  }
}
