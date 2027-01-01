import { expect } from '@playwright/test';
import { LANE } from '../support/ports';
import { aPayer, CheckoutPage, READY, test } from './checkout-page';
import { aPayment } from './payments';

test('nobody is signed in: each space asks to sign in, then opens the page that was asked', async ({
  page,
  checkout,
}) => {
  const person = await checkout.signUp();
  await checkout.signOut();
  await page.goto('/admin/paiements?statut=FAILED');
  await expect(checkout.heading('Connexion')).toBeVisible();
  await page.goto('/espace/profil');
  await expect(checkout.heading('Connexion')).toBeVisible();
  await checkout.fillCredentials(person);
  await checkout.submitSignIn();
  await expect(checkout.heading('Mon profil')).toBeVisible();
  await page.goto('/connexion'); // already signed in: nothing to do there
  await expect(checkout.heading('Mes paiements')).toBeVisible();
});

test('a user in the admin space goes to their own home, and never receives its code', async ({ page, checkout }) => {
  await checkout.signUp();
  await page.goto('/admin/payeurs');
  await expect(checkout.heading('Mes paiements')).toBeVisible();
  await expect(page).toHaveURL(/\/espace$/);
  const urls = await page.evaluate(() => performance.getEntriesByType('resource').map(({ name }) => name));
  const own = urls.filter(url => new URL(url).pathname.endsWith('.js'));
  const scripts = await Promise.all(own.map(async url => (await page.request.get(url)).text()));
  expect(scripts.some(code => code.includes('Mes paiements'))).toBe(true);
  expect(scripts.filter(code => code.includes('Remboursements de ce paiement'))).toEqual([]);
  expect(checkout.calls.filter(call => call.includes('/api/admin'))).toEqual([]);
});

test('an admin goes to the dashboard, and has no user space', async ({ page, checkout }) => {
  await checkout.signInAsAdmin();
  await page.goto('/espace/payer');
  await expect(checkout.heading('Tableau de bord')).toBeVisible();
  await expect(checkout.menu('Payer')).toHaveCount(0);
});

for (const elsewhere of ['https://example.com/espace', '//example.com', '/\\example.com', 'javascript:alert(1)']) {
  test(`an address that asks to go to "${elsewhere}" after the sign-in is not followed`, async ({ page, checkout }) => {
    const person = await checkout.signUp();
    await checkout.signOut();
    await page.goto(`/connexion?retour=${encodeURIComponent(elsewhere)}`);
    await checkout.fillCredentials(person);
    await checkout.submitSignIn();
    await expect(checkout.heading('Mes paiements')).toBeVisible();
    expect(new URL(page.url()).port).toBe(String(LANE.front));
  });
}

test('the session ends in the middle of a payment: sign in, back to the form, and the same payment goes on', async ({
  page,
  checkout,
}) => {
  const person = await checkout.signUp();
  await page.request.delete('/api/session'); // what the end of the 8 hours does
  await page.getByLabel('Montant en euros').fill('25');
  await page.getByRole('button', { name: 'Payer' }).click();
  await expect(page.getByText('Votre session est terminée.')).toBeVisible();
  await checkout.expectAccessible();
  const kept = await page.evaluate(() => sessionStorage.getItem('payment-attempt'));
  expect(kept).toContain('2500');
  await checkout.fillCredentials(person);
  await checkout.submitSignIn();
  await expect(checkout.heading(READY)).toBeVisible();
  const sent = page.waitForRequest('**/api/payins');
  await page.getByLabel('Montant en euros').fill('25');
  await page.getByRole('button', { name: 'Payer' }).click();
  expect(kept).toContain((await sent).headers()['idempotency-key'] ?? 'no key');
  await expect(checkout.heading('Simulateur de paiement')).toBeVisible();
});

test('the way back from Mangopay, another site: the session is still there', async ({ page, checkout }) => {
  await page.goto(`http://localhost:${LANE.front}/inscription`); // the page of Mangopay is on 127.0.0.1
  await checkout.fill(aPayer());
  await checkout.submit();
  await page.getByLabel('Montant en euros').fill('25');
  await page.getByRole('button', { name: 'Payer' }).click();
  await expect(checkout.heading('Simulateur de paiement')).toBeVisible();
  expect(new URL(page.url()).hostname).toBe('127.0.0.1');
  await page.getByRole('button', { name: 'Payer' }).click();
  await expect(checkout.heading('Paiement réussi')).toBeVisible();
  expect(new URL(page.url()).hostname).toBe('localhost');
});

test('signed out: attempts are forgotten and "back" shows nothing of the person', async ({ page, checkout }) => {
  const { email } = await checkout.signUp();
  await page.getByLabel('Montant en euros').fill('25');
  await page.getByRole('button', { name: 'Payer' }).click();
  await expect(checkout.heading('Simulateur de paiement')).toBeVisible();
  await page.goto('/espace/profil');
  await expect(page.getByRole('definition').filter({ hasText: email })).toBeVisible();
  await checkout.signOut();
  const kept = await page.evaluate(() => Object.values({ ...sessionStorage }));
  expect(kept.every(value => value === '[]')).toBe(true);
  await page.goBack(); // the page of Mangopay
  await expect(checkout.heading('Simulateur de paiement')).toBeVisible();
  await page.goBack(); // the form of the person
  await expect(checkout.heading('Connexion')).toBeVisible();
  await expect(page.getByText(email)).toHaveCount(0);
});

test('a page kept by the browser and shown again: hidden, then the sign-in when the session is over', async ({
  page,
  checkout,
}) => {
  await checkout.signUp();
  await checkout.menu('Mon profil').click();
  await expect(checkout.heading('Mon profil')).toBeVisible();
  // The browser of the tests keeps no page in memory: this one is told that it is shown again.
  const shownAgain = () =>
    page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
  let answer: () => void = () => undefined;
  await page.route('**/api/session', async route => {
    await new Promise<void>(resolve => (answer = resolve));
    await route.continue();
  });
  const asked = page.waitForRequest('**/api/session');
  await shownAgain();
  await asked;
  await expect(page.getByRole('main')).toBeHidden();
  answer();
  await expect(checkout.heading('Mon profil')).toBeVisible();

  await page.unroute('**/api/session');
  await page.request.delete('/api/session');
  await shownAgain();
  await expect(checkout.heading('Connexion')).toBeVisible();
});

test('two tabs: signed out in one, the other shows nothing any more', async ({ checkout, context }) => {
  const { email } = await checkout.signUp();
  const other = await context.newPage();
  await other.goto('/espace/profil');
  await expect(other.getByRole('definition').filter({ hasText: email })).toBeVisible();
  await checkout.signOut();
  await expect(other.getByRole('heading', { name: 'Connexion' })).toBeVisible();
  await expect(other.getByText(email)).toHaveCount(0);
});

test('a shared computer: the second person sees nothing of the first one, in any tab', async ({
  page,
  checkout,
  context,
}) => {
  const first = await checkout.signUp();
  await aPayment(page, { cents: 1234 });
  const other = await context.newPage();
  await other.goto('/espace');
  await expect(other.getByText(/12,34\s€/)).toBeVisible();
  await checkout.signOut();
  await checkout.signUp();
  await other.goto('/espace');
  await expect(other.getByText("Vous n'avez pas encore fait de paiement.")).toBeVisible();
  await expect(other.getByText(first.email)).toHaveCount(0);
});

test('the sign-out does not reach the API: the person is told, and is still signed in', async ({ page, checkout }) => {
  await checkout.signUp();
  await page.route('**/api/session', route => route.abort());
  await checkout.pressSignOut();
  await expect(page.getByRole('alert')).toContainText('Connexion impossible');
  await checkout.expectAccessible();
  await page.unroute('**/api/session');
  await checkout.retry();
  await expect(page.getByText('Vous êtes déconnecté.')).toBeVisible();
});

test('nobody can tell who is there: said at the address that was asked, and a retry opens it', async ({
  page,
  checkout,
}) => {
  await checkout.signUp();
  await page.route('**/api/session', route => route.fulfill({ status: 503, body: 'not JSON' }));
  await page.goto('/espace/profil');
  await expect(page.getByRole('alert')).toContainText('Le service de paiement ne répond pas');
  await expect(page).toHaveURL(/\/espace\/profil$/);
  await checkout.expectAccessible();
  await page.unroute('**/api/session');
  await page.getByRole('button', { name: 'Réessayer' }).press('Enter');
  await expect(checkout.heading('Mon profil')).toBeVisible();
  await expect(page.getByRole('main')).toBeFocused();
});

test('the menu with the keyboard: a way past it, then each page takes the focus', async ({ page, checkout }) => {
  await checkout.signUp();
  await page.reload();
  await expect(checkout.heading(READY)).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Aller au contenu' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main')).toBeFocused();
  await checkout.menu('Mes paiements').press('Enter');
  await expect(checkout.heading('Mes paiements')).toBeVisible();
  await expect(page.getByRole('main')).toBeFocused();
  await expect(checkout.menu('Mes paiements')).toHaveAttribute('aria-current', 'page');
});

test('an unknown page: a way back', async ({ page, checkout }) => {
  await page.goto('/nowhere');
  await expect(checkout.heading("Cette page n'existe pas")).toBeVisible();
  await checkout.expectAccessible();
  await page.getByRole('link', { name: "Revenir à l'accueil" }).click();
  await expect(checkout.heading('Connexion')).toBeVisible();
});

test('two people in two browsers: each one sees their own payments only', async ({ page, checkout, browser }) => {
  await checkout.signUp();
  const paid = await aPayment(page, { cents: 4321 });
  const context = await browser.newContext();
  const other = new CheckoutPage(await context.newPage());
  await other.signUp();
  await other.page.goto(`/espace/paiements/${paid.id}`);
  await expect(other.page.getByRole('alert')).toContainText('Paiement introuvable');
  await context.close();
});
