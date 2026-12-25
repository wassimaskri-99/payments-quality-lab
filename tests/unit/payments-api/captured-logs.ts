import { Writable } from 'node:stream';
import { buildApp } from '@payments-api/main/app';
import { loadConfig } from '@payments-api/main/config';

/** Builds the real app with JSON logs written into `lines`. */
export function appWithCapturedLogs(env: Record<string, string> = {}) {
  const lines: Record<string, unknown>[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      lines.push(JSON.parse(chunk.toString()) as Record<string, unknown>);
      done();
    },
  });
  const app = buildApp(loadConfig({ LOG: 'on', ...env }), stream);
  return { app, lines };
}
