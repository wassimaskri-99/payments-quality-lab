import { expect, test } from '@playwright/test';
import { ReturnOrigin, ReturnUrl } from '@payments-api/domain/payin/value-objects';
import { DomainError } from '@payments-api/domain/shared/domain-error';

const SHOP = 'https://shop.example.com';
const allowed = [ReturnOrigin.parse('http://localhost:5173'), ReturnOrigin.parse(SHOP)];

/** The DomainError thrown; fails when nothing is thrown. */
function refusal(action: () => unknown): DomainError {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(DomainError);
    return error as DomainError;
  }
  throw new Error('accepted');
}

test.describe('Return address limited to some origins (unit)', () => {
  for (const raw of [
    SHOP,
    `${SHOP}/`,
    `${SHOP}/paiements/retour?panier=1#suite`,
    `${SHOP}?next=https://evil.com`,
    'HTTPS://SHOP.EXAMPLE.COM/retour',
    `${SHOP}:443/retour`,
    'http://localhost:5173/paiements/retour',
  ]) {
    test(`${raw} is accepted, and kept as it was written`, () => {
      expect(ReturnUrl.parse(raw, allowed)).toBe(raw);
    });
  }

  for (const [what, raw] of [
    ['another host', 'https://evil.com/retour'],
    ['an allowed origin as the start of another host', `${SHOP}.evil.com/retour`],
    ['an allowed origin as the user of another host', `${SHOP}@evil.com/retour`],
    ['an allowed origin as the user and password of another host', 'http://localhost:5173@evil.com/'],
    ['an allowed origin in the query of another host', `https://evil.com/?${SHOP}`],
    ['an allowed origin in the fragment of another host', `https://evil.com#@shop.example.com`],
    ['a subdomain', 'https://a.shop.example.com/'],
    ['the parent domain', 'https://example.com/'],
    ['a trailing dot', 'https://shop.example.com./retour'],
    ['the other scheme', 'http://shop.example.com/'],
    ['the other scheme on the same port', 'http://shop.example.com:443/'],
    ['another port', `${SHOP}:8443/`],
    ['the default port instead of the allowed one', 'http://localhost/'],
    ['another name of the same machine', 'http://127.0.0.1:5173/'],
    // a browser reads "\" as "/" (host: the shop), other parsers do not (host: evil.com)
    ['a backslash, whose host depends on the reader', `${SHOP}\\@evil.com/`],
    ['a tab, that some readers remove', `${SHOP}/\t/evil.com`],
    ['a control character, that some readers remove', `\u0001${SHOP}/`],
    ['a space, that some readers remove', ` ${SHOP}/`],
  ] as const) {
    test(`${what} is refused, without repeating the address`, () => {
      const { rule, message } = refusal(() => ReturnUrl.parse(raw, allowed));
      expect([rule, message]).toEqual(['return-url-origin', 'returnUrl is not on an allowed origin']);
    });
  }

  test('the other rules still come first', () => {
    for (const raw of ['nowhere', 'javascript:alert(1)', `${SHOP}/${'x'.repeat(220)}`]) {
      expect(refusal(() => ReturnUrl.parse(raw, allowed)).rule).toBe('return-url');
    }
  });

  for (const raw of ['xhttps://shop.example.com/', 'httpsx://shop.example.com/']) {
    test(`${raw} is refused without a list too: its scheme only contains "https"`, () => {
      expect(refusal(() => ReturnUrl.parse(raw)).rule).toBe('return-url');
    });
  }

  test('no list: every http(s) origin is accepted; an empty list: none', () => {
    expect(ReturnUrl.parse('https://evil.com/')).toBe('https://evil.com/');
    expect(refusal(() => ReturnUrl.parse(SHOP, [])).rule).toBe('return-url-origin');
  });
});

test.describe('ReturnOrigin (unit)', () => {
  for (const [raw, origin] of [
    ['http://localhost:5173', 'http://localhost:5173'],
    ['https://shop.example.com/', SHOP],
    ['HTTPS://Shop.Example.com:443', SHOP],
    ['http://[::1]:5173', 'http://[::1]:5173'],
  ] as const) {
    test(`${raw} is the origin ${origin}`, () => {
      expect(ReturnOrigin.parse(raw)).toBe(origin);
    });
  }

  for (const raw of [
    '',
    'shop.example.com',
    '//shop.example.com',
    'https:shop.example.com',
    'ftp://shop.example.com',
    'x-https://shop.example.com',
    'https://',
    'https://shop.example.com:99999',
    'https://shop.example.com/retour',
    'https://shop.example.com//',
    'https://shop.example.com?a=1',
    'https://shop.example.com#a',
    'https://shop.example.com\\a',
    'https://user@shop.example.com',
    'https://*.example.com',
    'https://shop.example.com http://localhost:5173',
    '*',
    'null',
  ]) {
    test(`"${raw}" is refused`, () => {
      const { rule, message } = refusal(() => ReturnOrigin.parse(raw));
      expect([rule, message]).toEqual([
        'return-origin',
        'An origin is http(s)://host[:port], without path, user or wildcard',
      ]);
    });
  }
});
