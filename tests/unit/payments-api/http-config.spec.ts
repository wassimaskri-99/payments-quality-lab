import { expect, test } from '@playwright/test';
import { loadConfig } from '@payments-api/main/config';

const PROXY = '10.0.0.0/8';

test.describe('main/config, HTTP (unit)', () => {
  test('defaults: no proxy trusted, no HTTPS, limits active', () => {
    const limitsPerMinute = { creations: 30, passwords: 20, webhook: 600 };
    const expected = { trustedProxies: [], behindHttps: false, limitsPerMinute };
    expect(loadConfig({}).http).toEqual(expected);
    // docker compose passes them empty
    const empty = { TRUSTED_PROXIES: '', BEHIND_HTTPS: '', RATE_LIMIT_CREATIONS_PER_MINUTE: '' };
    expect(loadConfig(empty).http).toEqual(expected);
  });

  test('TRUSTED_PROXIES: addresses and networks, trimmed', () => {
    const { trustedProxies } = loadConfig({ TRUSTED_PROXIES: ' 10.0.0.0/8 ,192.168.1.7, fd00::/8' }).http;
    expect(trustedProxies).toEqual(['10.0.0.0/8', '192.168.1.7', 'fd00::/8']);
  });

  for (const entry of [
    'true',
    '1',
    'loopback',
    'proxy.example.com',
    '10.0.0.0/33',
    '10.0.0.0/8/8',
    '10.0.0.0/x',
    '10.0.0.0/',
    'fd00::/129',
    '0.0.0.0/0', // the whole world: anybody would choose its own address
    '::/0',
    `${PROXY},`,
  ]) {
    test(`TRUSTED_PROXIES="${entry}" stops the start`, () => {
      expect(() => loadConfig({ TRUSTED_PROXIES: entry })).toThrow(/TRUSTED_PROXIES/);
    });
  }

  test('BEHIND_HTTPS=1: something in front ends HTTPS, so its address must be known', () => {
    expect(loadConfig({ BEHIND_HTTPS: '1', TRUSTED_PROXIES: PROXY }).http.behindHttps).toBe(true);
    expect(() => loadConfig({ BEHIND_HTTPS: '1' })).toThrow(/BEHIND_HTTPS=1 needs TRUSTED_PROXIES/);
    expect(() => loadConfig({ BEHIND_HTTPS: 'yes' })).toThrow(/BEHIND_HTTPS/);
  });

  for (const [variable, limit] of [
    ['RATE_LIMIT_CREATIONS_PER_MINUTE', 'creations'],
    ['RATE_LIMIT_PASSWORDS_PER_MINUTE', 'passwords'],
    ['RATE_LIMIT_WEBHOOK_PER_MINUTE', 'webhook'],
  ] as const) {
    test(`${variable}: 1 to 1000000, never 0`, () => {
      for (const value of ['1', '1000000'])
        expect(loadConfig({ [variable]: value }).http.limitsPerMinute[limit]).toBe(Number(value));
      for (const value of ['0', '1000001', '-1', '1.5', 'off'])
        expect(() => loadConfig({ [variable]: value })).toThrow(new RegExp(variable));
    });
  }
});
