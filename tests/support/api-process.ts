import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { LANE } from './ports';

/** A payments-api of its own, in its own process: can be stopped, killed and started again by a test. */
export class ApiProcess {
  readonly url = `http://127.0.0.1:${LANE.apiExtra}`;
  private child: ChildProcess | undefined;

  constructor(private readonly env: Record<string, string>) {}

  async start(): Promise<void> {
    const child = spawn(process.execPath, ['--import', 'tsx', 'services/payments-api/src/main/server.ts'], {
      env: { ...process.env, LOG: 'off', ...this.env, PORT: String(LANE.apiExtra) },
      stdio: 'inherit',
    });
    this.child = child;
    while (!(await this.answers())) {
      if (child.exitCode !== null) throw new Error(`payments-api stopped at start-up (exit ${child.exitCode})`);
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
