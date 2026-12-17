import { test, expect } from '@playwright/test';
import { Writable } from 'node:stream';
import { maskEmail } from '@payments-api/infrastructure/logging/redaction';
import { requestIdFrom } from '@payments-api/interface/http/correlation';
import { buildApp } from '@payments-api/main/app';
import { loadConfig } from '@payments-api/main/config';

const CLIENT_ID = '9f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f';
const GENERATED = '11111111-2222-4333-8444-555555555555';
const generate = () => GENERATED;

test.describe('requestIdFrom (unit)', () => {
  test('keeps a UUID sent by the client', () => {
    expect(requestIdFrom(CLIENT_ID, generate)).toBe(CLIENT_ID);
  });

  test('keeps an upper-case UUID as sent', () => {
    expect(requestIdFrom(CLIENT_ID.toUpperCase(), generate)).toBe(CLIENT_ID.toUpperCase());
  });

  for (const [label, header] of [
    ['no header', undefined],
    ['an empty header', ''],
    ['a value that is not a UUID', 'not-a-uuid'],
    ['a UUID followed by a new line (log injection)', `${CLIENT_ID}\nfake log line`],
    ['a UUID with extra characters', `${CLIENT_ID}0`],
    ['the header sent twice', [CLIENT_ID, CLIENT_ID]],
  ] as const) {
    test(`generates a new id for ${label}`, () => {
      expect(requestIdFrom(header, generate)).toBe(GENERATED);
    });
  }
});

test.describe('maskEmail (unit)', () => {
  for (const [email, masked] of [
    ['wassim@example.com', 'w***@example.com'],
    ['a@b.co', 'a***@b.co'],
    ['@example.com', '***@example.com'],
    ['no-at-sign', '***'],
    ['', '***'],
  ] as const) {
    test(`masks ${JSON.stringify(email)} as ${masked}`, () => {
      expect(maskEmail(email)).toBe(masked);
    });
  }

  test('masks a value that is not a string', () => {
    expect(maskEmail(42)).toBe('***');
  });
});

/** Builds the real app with JSON logs written into `lines`. */
function appWithCapturedLogs() {
  const lines: Record<string, unknown>[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      lines.push(JSON.parse(chunk.toString()) as Record<string, unknown>);
      done();
    },
  });
  const app = buildApp(loadConfig({ LOG: 'on' }), stream);
  return { app, lines };
}

test.describe('API logs (unit, real app, captured logs)', () => {
  test('every log line of a request carries its X-Request-Id', async () => {
    const { app, lines } = appWithCapturedLogs();
    const res = await app.inject({ method: 'GET', url: '/health', headers: { 'x-request-id': CLIENT_ID } });
    await app.close();
    const requestLines = lines.filter(l => l['req'] !== undefined || l['res'] !== undefined);
    expect(res.headers['x-request-id']).toBe(CLIENT_ID);
    expect(requestLines.length).toBeGreaterThan(0);
    expect(requestLines.every(l => l['requestId'] === CLIENT_ID)).toBe(true);
  });

  test('an email written in a log line is masked, at any depth', async () => {
    const { app, lines } = appWithCapturedLogs();
    app.log.info({ email: 'wassim@example.com', payer: { email: 'ada@example.com' } }, 'payer seen');
    await app.close();
    const line = lines.find(l => l['msg'] === 'payer seen');
    expect(line).toMatchObject({ email: 'w***@example.com', payer: { email: 'a***@example.com' } });
    expect(JSON.stringify(lines)).not.toContain('wassim@example.com');
    expect(JSON.stringify(lines)).not.toContain('ada@example.com');
  });

  test('a request body is never logged', async () => {
    const { app, lines } = appWithCapturedLogs();
    await app.inject({
      method: 'POST',
      url: '/users',
      headers: { 'content-type': 'application/json' },
      payload: { firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com' },
    });
    await app.close();
    expect(JSON.stringify(lines)).not.toContain('Lovelace');
    expect(JSON.stringify(lines)).not.toContain('ada@example.com');
  });
});
