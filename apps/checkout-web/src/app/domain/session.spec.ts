import { returnPath } from './session';

describe('returnPath', () => {
  it.each(['/espace', '/espace/paiements/pay_0123456789ab', '/admin?periode=7j', '/admin/paiements?status=FAILED'])(
    'goes back to "%s"',
    path => {
      expect(returnPath(path)).toBe(path);
    },
  );

  it.each([
    'https://example.com/espace',
    '//example.com/espace',
    '/\\example.com',
    '/espaces',
    '/administration',
    '/connexion',
    'espace',
    'javascript:alert(1)',
    '',
    undefined,
    ['/espace'],
  ])('refuses "%s"', path => {
    expect(returnPath(path)).toBeUndefined();
  });
});
