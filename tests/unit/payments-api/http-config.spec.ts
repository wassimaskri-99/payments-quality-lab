import { expect, test } from '@playwright/test';
import { loadConfig } from '@payments-api/main/config';

const PROXY = '10.0.0.0/8';

test.describe('main/config, HTTP (unit)', () => {
  test('defaults: no proxy trusted, no HTTPS', () => {
    const expected = { trustedProxies: [], behindHttps: false };
    expect(loadConfig({}).http).toMatchObject(expected);
    // docker compose passes them empty
    expect(loadConfig({ TRUSTED_PROXIES: '', BEHIND_HTTPS: '' }).http).toMatchObject(expected);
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
});
