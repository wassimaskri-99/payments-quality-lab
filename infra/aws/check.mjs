// What the smoke tests cannot see: the pages, and a whole payment through CloudFront (API, payment page of the simulator, way
// back to the site, notification). Run after each deployment. It leaves one account and one payment of 25 euros, both false.
// Usage: node infra/aws/check.mjs https://xxxx.cloudfront.net
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';

const RESULT_TIMEOUT_MS = 60_000;
const site = new URL(process.argv[2] ?? '').origin;

const call = (method, path, { headers = {}, body } = {}) =>
  fetch(new URL(path, site), {
    method,
    redirect: 'manual',
    headers: { ...headers, ...(body ? { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

async function pages() {
  for (const path of ['/', '/espace/paiements/pay_000000000000']) {
    const page = await call('GET', path);
    assert.equal(page.status, 200, `GET ${path}`);
    assert.match(await page.text(), /<app-root>/, `GET ${path} is the page of Angular`);
    for (const name of ['content-security-policy', 'strict-transport-security', 'x-content-type-options'])
      assert.ok(page.headers.get(name), `GET ${path} has ${name}`);
  }
  const unknown = await call('GET', '/api/nothing-here');
  assert.equal(unknown.status, 404, 'an unknown address of the API stays a 404');
  assert.ok((await unknown.json()).code, 'and keeps the shape of the contract');
  console.log('ok   pages, security headers, errors of the API');
}

/** The cookie of somebody who has just signed up. */
async function newSession() {
  const person = { email: `check+${randomUUID()}@example.com`, password: randomBytes(24).toString('base64url') };
  const body = { firstName: 'Check', lastName: 'Demo', ...person };
  assert.equal((await call('POST', '/api/accounts', { body })).status, 201, 'sign up');
  const session = await call('POST', '/api/session', { body: person });
  assert.equal(session.status, 200, 'sign in');
  const [cookie] = session.headers.getSetCookie();
  assert.ok(/; Secure/i.test(cookie ?? ''), 'the cookie of the session is Secure'); // never the cookie itself in a message
  return { Cookie: cookie.split(';')[0] };
}

async function payment() {
  const headers = await newSession();
  const { payerId } = await (await call('GET', '/api/session', { headers })).json();
  const body = { payerId, amount: { value: 2500, currency: 'EUR' }, returnUrl: `${site}/espace/paiements/retour` };
  const created = await call('POST', '/api/payins', { headers, body });
  assert.equal(created.status, 201, 'create a payment');
  const { id, redirectUrl } = await created.json();
  assert.ok(redirectUrl.startsWith(`${site}/secure-mode/`), 'the payment page is on this site');
  assert.match(await (await call('GET', redirectUrl)).text(), /Simulateur de paiement/, 'the payment page is shown');
  const paid = await call('POST', `${redirectUrl}/pay`);
  assert.equal(paid.status, 303, 'pay');
  assert.ok(paid.headers.get('location')?.startsWith(body.returnUrl), 'the payer comes back to the site');

  const deadline = Date.now() + RESULT_TIMEOUT_MS;
  const status = async () => (await (await call('GET', `/api/payins/${id}`, { headers })).json()).status;
  while ((await status()) !== 'SUCCEEDED') {
    assert.ok(Date.now() < deadline, 'the notification of the payment arrives through CloudFront');
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  console.log('ok   sign up, pay, come back, notification received');
}

await pages();
await payment();
