import { expect, type Browser, type Page } from '@playwright/test';
import { ADMIN_EMAIL } from './admin-account';
import { CheckoutPage, type Person, test } from './checkout-page';
import { aPayment, type Paid } from './payments';

interface Somebody {
  readonly checkout: CheckoutPage;
  readonly person: Person;
  readonly paid: Paid;
  /** Every answer of the API that this browser has received. */
  readonly received: string[];
}

/** An account and a payment in a browser that shares nothing with the others. */
async function somebody(browser: Browser, cents: number): Promise<Somebody> {
  const checkout = new CheckoutPage(await (await browser.newContext()).newPage());
  const received: string[] = [];
  checkout.page.on('response', async response => {
    if (new URL(response.url()).pathname.startsWith('/api/')) received.push(await response.text().catch(() => ''));
  });
  const person = await checkout.signUp();
  return { checkout, person, paid: await aPayment(checkout.page, { cents, choice: 'pay' }), received };
}

const shown = (page: Page) => page.locator('body').innerText();

/** Everything a person can open in their space, one page after the other: what was on the screen. */
async function visit({ checkout, person, paid }: Somebody): Promise<string> {
  const { page } = checkout;
  await page.goto('/espace');
  await expect(page.getByRole('main').getByRole('listitem')).toHaveCount(1);
  const screens = [await shown(page)];
  await page.goto(`/espace/paiements/${paid.id}/recu`);
  await expect(page.getByRole('main')).toContainText(person.email);
  screens.push(await shown(page));
  await page.goto('/espace/profil');
  await expect(page.getByRole('main')).toContainText(person.email);
  screens.push(await shown(page));
  return screens.join('\n');
}

const traces = ({ person, paid }: Somebody) => [person.email, paid.id, paid.payerId, paid.providerPayinId];

test('two people at the same time: neither the screens nor the answers of the API say anything of the other', async ({
  checkout,
  browser,
}) => {
  await checkout.page.close(); // its fixture has put WireMock back to normal: both people have a browser of their own
  const ada = await somebody(browser, 1111);
  const bob = await somebody(browser, 2222);
  const [adaSaw, bobSaw] = await Promise.all([visit(ada), visit(bob)]);
  expect(adaSaw).toContain('11,11');
  expect(bobSaw).toContain('22,22');
  for (const [seen, own, other] of [
    [`${adaSaw}${ada.received.join()}`, ada, bob],
    [`${bobSaw}${bob.received.join()}`, bob, ada],
  ] as const) {
    for (const trace of traces(own)) expect(seen).toContain(trace); // the check does see what is there
    for (const trace of traces(other)) expect(seen).not.toContain(trace);
  }
  await Promise.all([ada, bob].map(({ checkout: { page } }) => page.context().close()));
});

test('the address of a payment or a receipt of somebody else: exactly what an unknown one shows', async ({
  page,
  checkout,
  browser,
}) => {
  const bob = await somebody(browser, 2222);
  await checkout.signUp();
  const screenOf = async (path: string) => {
    await page.goto(path);
    await expect(page.getByRole('alert')).toContainText('Paiement introuvable');
    return (await shown(page)).replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/, 'the number of the request');
  };
  for (const end of ['', '/recu']) {
    const unknown = await screenOf(`/espace/paiements/pay_000000000000${end}`);
    expect(await screenOf(`/espace/paiements/${bob.paid.id}${end}`)).toBe(unknown);
  }
  await bob.checkout.page.context().close();
});

test('every admin page is refused to a user, by the screen and by the API', async ({ page, checkout }) => {
  await checkout.signUp();
  const paid = await aPayment(page, { cents: 2500, choice: 'pay' });
  for (const path of [
    '/admin',
    '/admin/paiements',
    `/admin/paiements/${paid.id}`, // even about themselves
    '/admin/payeurs',
    `/admin/payeurs/${paid.payerId}`,
  ]) {
    await page.goto(path);
    await expect(checkout.heading('Mes paiements')).toBeVisible();
    await expect(page).toHaveURL(/\/espace$/);
    for (const name of ['Tableau de bord', 'Paiements', 'Payeurs'])
      await expect(page.getByRole('link', { name, exact: true })).toHaveCount(0);
  }
  expect(checkout.calls.filter(call => call.includes('/api/admin'))).toEqual([]);

  // the guard only protects the screen: what a script in the page of the user can get
  const answers = await page.evaluate(async ({ id, payerId }) => {
    const refund = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify({ amount: { value: 1, currency: 'EUR' } }),
    };
    const calls: [string, RequestInit?][] = [
      ['/api/admin/dashboard'],
      ['/api/admin/payins'],
      [`/api/admin/payins/${id}`],
      [`/api/admin/payers?payerId=${payerId}`],
      [`/api/admin/payins/${id}/refunds`, refund],
    ];
    return Promise.all(calls.map(async ([url, init]) => (await fetch(url, init)).status));
  }, paid);
  expect(answers).toEqual([403, 403, 403, 403, 403]);
});

test('a user signs in at the door of the admin space: their own home, not the page that was asked', async ({
  page,
  checkout,
}) => {
  const person = await checkout.signUp();
  await checkout.signOut();
  await page.goto('/admin/payeurs');
  await expect(checkout.heading('Connexion')).toBeVisible();
  await checkout.fillCredentials(person);
  await checkout.submitSignIn();
  await expect(checkout.heading('Mes paiements')).toBeVisible();
  await expect(page.getByText(ADMIN_EMAIL)).toHaveCount(0);
});
