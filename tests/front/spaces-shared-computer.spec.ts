import { expect, type Page } from '@playwright/test';
import { type CheckoutPage, type Person, test } from './checkout-page';
import { aPayment, type Paid } from './payments';

/** Goes back through everything this tab has opened: what each page showed once it was settled. */
async function goBackToTheStart(page: Page, steps: number): Promise<string[]> {
  const screens: string[] = [];
  for (let step = 0; step < steps; step++) {
    await page.goBack();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByText('Chargement')).toHaveCount(0);
    screens.push(await page.locator('body').innerText());
  }
  return screens;
}

const everythingKept = (page: Page) =>
  page.evaluate(async () => {
    const caches = 'caches' in window ? await window.caches.keys() : [];
    const databases = (await indexedDB.databases()).map(({ name }) => name);
    return JSON.stringify([{ ...localStorage }, { ...sessionStorage }, caches, databases, document.cookie]);
  });

/** The person looks at everything they have, page after page in the same tab. */
async function lookAround(page: Page, person: Person, paid: Paid): Promise<number> {
  const paths = ['/espace', `/espace/paiements/${paid.id}`, `/espace/paiements/${paid.id}/recu`, '/espace/profil'];
  for (const path of paths) await page.goto(path);
  await expect(page.getByRole('main')).toContainText(person.email);
  return paths.length;
}

function expectNothingOf(person: Person, paid: Paid, screens: readonly string[]) {
  for (const trace of [person.email, paid.id, paid.payerId, '12,34'])
    expect(screens.filter(screen => screen.includes(trace))).toEqual([]);
}

const pay = async (page: Page, euros: string) => {
  await page.getByLabel('Montant en euros').fill(euros);
  await page.getByRole('button', { name: 'Payer' }).click();
};

/** A payment of 25 whose answer never comes: this tab keeps its key, to be able to ask again. */
async function leavePaymentWithoutAnswer(page: Page): Promise<string> {
  await page.goto('/espace/payer');
  await page.route('**/api/payins', route => route.abort());
  const sent = page.waitForRequest('**/api/payins');
  await pay(page, '25');
  const key = (await sent).headers()['idempotency-key'] ?? '';
  await expect(page.getByRole('alert')).toContainText('Connexion impossible');
  await page.unroute('**/api/payins');
  expect(await everythingKept(page)).toContain(key);
  return key;
}

/** The second person asks for the same amount: it is a payment of their own, not the one left by the first. */
async function expectPaymentOfTheirOwn(checkout: CheckoutPage, keyOfTheFirst: string) {
  const { page } = checkout;
  await page.goto('/espace/payer');
  const sent = page.waitForRequest('**/api/payins');
  await pay(page, '25');
  expect((await sent).headers()['idempotency-key']).not.toBe(keyOfTheFirst);
  await expect(checkout.heading('Simulateur de paiement')).toBeVisible();
}

test('signed out, then somebody else in the same tab: "back" to each page shows nothing of the first one', async ({
  page,
  checkout,
}) => {
  const first = await checkout.signUp();
  const paid = await aPayment(page, { cents: 1234, choice: 'pay' });
  const key = await leavePaymentWithoutAnswer(page);
  const opened = await lookAround(page, first, paid);
  await checkout.signOut(); // takes the place of the last page
  const kept = await everythingKept(page);
  for (const trace of [first.email, first.password, paid.id, paid.payerId, key]) expect(kept).not.toContain(trace);

  const second = await checkout.signUp();
  const screens = await goBackToTheStart(page, opened);
  expectNothingOf(first, paid, screens);
  expect(screens.join()).toContain('Paiement introuvable'); // it did go back to the pages of the first one
  await page.goto('/espace/profil');
  await expect(page.getByRole('main')).toContainText(second.email);
  await expectPaymentOfTheirOwn(checkout, key);
});

test('the session ends by itself, somebody else signs in at the page that was open: nothing of the first one', async ({
  page,
  checkout,
}) => {
  const second = await checkout.signUp();
  await checkout.signOut();
  const first = await checkout.signUp();
  const paid = await aPayment(page, { cents: 1234, choice: 'pay' });
  const key = await leavePaymentWithoutAnswer(page);
  await page.request.delete('/api/session'); // the 8 hours are over: nobody has pressed "Se déconnecter"
  await page.goto(`/espace/paiements/${paid.id}/recu`);
  await expect(checkout.heading('Connexion')).toBeVisible();
  await expect(page.getByLabel('Adresse e-mail')).toHaveValue('');
  await checkout.fillCredentials(second);
  await checkout.submitSignIn();
  await expect(page.getByRole('alert')).toContainText('Paiement introuvable'); // the page that was asked
  await expect(page.locator('body')).not.toContainText(first.email);
  const kept = await everythingKept(page);
  for (const trace of [first.email, paid.id, paid.payerId, key]) expect(kept).not.toContain(trace);
  await expectPaymentOfTheirOwn(checkout, key);
});

test('an admin signs out, then a user in the same tab: "back" shows no list and no payer', async ({
  page,
  checkout,
}) => {
  const payer = await checkout.signUp();
  const paid = await aPayment(page, { cents: 1234, choice: 'pay' });
  await checkout.signOut();
  await checkout.signInAsAdmin();
  const paths = ['/admin/paiements', `/admin/paiements/${paid.id}`, '/admin/payeurs', `/admin/payeurs/${paid.payerId}`];
  for (const path of paths) await page.goto(path);
  await expect(page.getByRole('main')).toContainText(payer.email);
  await checkout.signOut();
  expect(await everythingKept(page)).not.toContain(paid.payerId);

  await checkout.signUp();
  checkout.calls.length = 0;
  const asked: string[] = [];
  page.on('request', request => {
    if (request.isNavigationRequest()) asked.push(new URL(request.url()).pathname);
  });
  const screens = await goBackToTheStart(page, paths.length);
  expectNothingOf(payer, paid, screens);
  expect(asked).toContain(`/admin/paiements/${paid.id}`); // it did go back to the pages of the admin
  expect(checkout.calls.filter(call => call.includes('/api/admin'))).toEqual([]);
});
