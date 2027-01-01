import { expect, type Page } from '@playwright/test';
import { ADMIN_EMAIL } from './admin-account';
import { type CheckoutPage, type Person, test } from './checkout-page';
import { aPayment, type Paid, refundAnswers, refundCalls, slowRefunds } from './payments';

const amount = (page: Page) => page.getByLabel('Montant à rembourser');
const ask = (page: Page) => page.getByRole('button', { name: 'Rembourser…' });
const confirm = (page: Page) => page.getByRole('button', { name: 'Confirmer le remboursement' });
const refunds = (page: Page) => page.getByRole('table', { name: 'Remboursements de ce paiement' }).locator('tbody tr');
const REFUNDS = '**/api/admin/payins/*/refunds';

/** A payment of 25 that succeeded, opened by the admin. */
async function openPaid(checkout: CheckoutPage): Promise<{ person: Person; paid: Paid }> {
  const { page } = checkout;
  const person = await checkout.signUp();
  const paid = await aPayment(page, { cents: 2500, choice: 'pay' });
  await checkout.signOut();
  await checkout.signInAsAdmin();
  await page.goto(`/admin/paiements/${paid.id}`);
  await expect(amount(page)).toHaveValue('25,00');
  return { person, paid };
}

test('a part, then the rest, with the keyboard only: the person sees what was given back', async ({
  page,
  checkout,
}) => {
  const { person, paid } = await openPaid(checkout);
  await checkout.expectAccessible();
  await amount(page).fill('10');
  await amount(page).press('Enter');
  const question = page.getByRole('region', { name: `Rembourser 10,00 € à ${person.firstName} ${person.lastName} ?` });
  await expect(question).toBeFocused();
  await expect(question).toContainText(person.email);
  await checkout.expectAccessible();
  await page.keyboard.press('Tab');
  await expect(confirm(page)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByText(/Remboursement de 10,00\s€ effectué\./)).toBeVisible();
  await expect(refunds(page)).toHaveText([/10,00\s€.*Effectué/s]);
  await expect(refunds(page)).toContainText(ADMIN_EMAIL);
  await expect(amount(page)).toHaveValue('15,00'); // what is left
  expect(await page.evaluate(() => document.activeElement?.className)).toBe('told');
  await checkout.expectAccessible();
  await checkout.expectNoSidewaysScroll();

  await ask(page).click();
  await confirm(page).click();
  await expect(page.getByText('Il ne reste rien à rembourser.')).toBeVisible();
  await expect(refunds(page)).toHaveCount(2);
  expect(await refundCalls(paid)).toBe(2);

  await checkout.signOut();
  await checkout.signIn(person);
  await expect(page.getByRole('main').getByRole('listitem')).toContainText(/Remboursé : 25,00\s€/);
  await page.goto(`/espace/paiements/${paid.id}/recu`);
  await expect(page.getByRole('main')).toContainText(/Remboursé depuis\s*25,00\s€/);
});

test('an amount that cannot be given back: told next to the field, nothing is asked', async ({ page, checkout }) => {
  const { paid } = await openPaid(checkout);
  for (const [typed, message] of [
    ['', 'Indiquez un montant.'],
    ['0', 'Le montant minimum est de 0,01 €.'],
    ['25,01', /Il reste 25,00\s€ à rembourser au plus\./],
    ['dix', "Ce montant n'est pas valide."],
  ] as const) {
    await amount(page).fill(typed);
    await ask(page).click();
    await expect(page.getByText(message)).toBeVisible();
    await expect(amount(page)).toBeFocused();
  }
  await amount(page).fill('25');
  await ask(page).click();
  await page.getByRole('button', { name: 'Annuler' }).press('Enter');
  await expect(amount(page)).toBeFocused();
  expect(await refundCalls(paid)).toBe(0);
});

test('a double click on the confirmation: one refund', async ({ page, checkout }) => {
  const { paid } = await openPaid(checkout);
  await slowRefunds(paid, 300);
  await amount(page).fill('10');
  await ask(page).click();
  await confirm(page).dblclick();
  await expect(refunds(page)).toHaveCount(1);
  expect(checkout.calls.filter(call => call.startsWith('POST') && call.endsWith('/refunds'))).toHaveLength(1);
  expect(await refundCalls(paid)).toBe(1);
});

test('the answer is lost: the question stays, and the retry gives back once', async ({ page, checkout }) => {
  const { paid } = await openPaid(checkout);
  await page.route(REFUNDS, async route => {
    await route.fetch(); // the API has done the work
    await route.abort();
  });
  await amount(page).fill('10');
  await ask(page).click();
  await confirm(page).press('Enter');
  await expect(page.getByRole('alert')).toContainText('Le remboursement ne sera pas fait deux fois.');
  await expect(amount(page)).toHaveCount(0); // no other amount can be asked by mistake
  await checkout.expectAccessible();
  await page.unroute(REFUNDS);
  await checkout.retry();
  await expect(page.getByText(/Remboursement de 10,00\s€ effectué\./)).toBeVisible();
  await expect(refunds(page)).toHaveCount(1);
  expect(await refundCalls(paid)).toBe(1);
});

test('the answer is lost and the page is reloaded: the same amount is not given back a second time', async ({
  page,
  checkout,
}) => {
  const { paid } = await openPaid(checkout);
  await page.route(REFUNDS, async route => {
    await route.fetch();
    await route.abort();
  });
  await amount(page).fill('10');
  await ask(page).click();
  await confirm(page).click();
  await expect(page.getByRole('alert')).toContainText('Connexion impossible');
  await page.unroute(REFUNDS);
  await page.reload();
  await expect(page.getByText('a été demandé ici, sans réponse')).toBeVisible();
  await expect(refunds(page)).toHaveCount(1);
  await expect(amount(page)).toHaveValue('10,00');
  await checkout.expectAccessible();
  await ask(page).click();
  await confirm(page).click();
  await expect(page.getByText('Ce remboursement était déjà enregistré : rien de plus ne sera rendu.')).toBeVisible();
  await expect(page.getByText('a été demandé ici, sans réponse')).toHaveCount(0);
  await expect(refunds(page)).toHaveCount(1);
  expect(await refundCalls(paid)).toBe(1);
});

test('the answer is lost, then "Annuler": the list tells what was done', async ({ page, checkout }) => {
  const { paid } = await openPaid(checkout);
  await page.route(REFUNDS, async route => {
    await route.fetch();
    await route.abort();
  });
  await ask(page).click();
  await confirm(page).click();
  await expect(page.getByRole('alert')).toContainText('Connexion impossible');
  await page.getByRole('button', { name: 'Annuler' }).press('Enter');
  await expect(refunds(page)).toHaveCount(1);
  expect(await refundCalls(paid)).toBe(1);
  await expect(page.getByText('Il ne reste rien à rembourser.')).toBeVisible();
  await expect(page.locator('body')).not.toBeFocused();
});

test('no result yet: said "en cours", never done, until Mangopay gives the result', async ({ page, checkout }) => {
  const { paid } = await openPaid(checkout);
  const resultComes = await refundAnswers(paid, 1000, 'CREATED');
  await amount(page).fill('10');
  await ask(page).click();
  await confirm(page).click();
  await expect(page.getByText(/Remboursement de 10,00\s€ en cours/)).toBeVisible();
  await expect(refunds(page)).toHaveText([/En cours/]);
  await expect(page.getByRole('main')).not.toContainText(/effectué/i);
  await expect(amount(page)).toHaveValue('15,00');
  await checkout.expectAccessible();
  const running = await page.context().newPage();
  await running.goto('/admin/paiements?remboursement=CREATED');
  await expect(running.getByRole('link', { name: paid.id })).toBeVisible();
  await resultComes();
  await page.getByRole('button', { name: 'Actualiser' }).press('Enter');
  await expect(refunds(page)).toHaveText([/Effectué/]);
  await expect(page.getByText(/Remboursement de 10,00\s€ effectué\./)).toBeVisible(); // the sentence follows
  await expect(page.getByRole('main')).not.toContainText('en cours');
  await expect(page.getByRole('button', { name: 'Actualiser' })).toBeFocused();
  await expect(amount(page)).toHaveValue('15,00');
});

test('refused by Mangopay: nothing is given back, the whole amount can be asked again', async ({ page, checkout }) => {
  const { paid } = await openPaid(checkout);
  await refundAnswers(paid, 2500, 'FAILED');
  await ask(page).click();
  await confirm(page).click();
  await expect(page.getByText(/Mangopay a refusé le remboursement de 25,00\s€. Rien n'a été rendu./)).toBeVisible();
  await expect(refunds(page)).toHaveText([/Refusé/]);
  await expect(amount(page)).toHaveValue('25,00');
});

test('another admin was quicker: told, and the list is read again', async ({ page, checkout }) => {
  const { paid } = await openPaid(checkout);
  const other = await page.request.post(`/api/admin/payins/${paid.id}/refunds`, {
    headers: { 'Idempotency-Key': crypto.randomUUID() },
    data: { amount: { value: 2000, currency: 'EUR' } },
  });
  expect(other.status()).toBe(201);
  await ask(page).click();
  await confirm(page).press('Enter');
  await expect(page.getByRole('alert')).toContainText('Le montant est trop élevé');
  await expect(refunds(page)).toHaveCount(1);
  await expect(amount(page)).toHaveValue('5,00');
  await expect(page.locator('body')).not.toBeFocused();
  await checkout.expectAccessible();
});

test('a payment without a result cannot be refunded', async ({ page, checkout }) => {
  await checkout.signUp();
  const { id } = await aPayment(page, { cents: 2500 });
  await checkout.signOut();
  await checkout.signInAsAdmin();
  await page.goto(`/admin/paiements/${id}`);
  await expect(page.getByText('Seul un paiement réussi peut être remboursé.')).toBeVisible();
  await expect(amount(page)).toHaveCount(0);
});
