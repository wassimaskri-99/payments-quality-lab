import { expect } from '@playwright/test';
import { test } from './checkout-page';
import { aPayment } from './payments';

test.beforeEach(async ({ checkout }) => {
  await checkout.signUp();
});

test('no payment yet: said, with a way to pay', async ({ page, checkout }) => {
  await checkout.menu('Mes paiements').click();
  await expect(page.getByText("Vous n'avez pas encore fait de paiement.")).toBeVisible();
  await checkout.expectAccessible();
  await page.getByRole('link', { name: 'Faire un paiement' }).click();
  await expect(checkout.heading('Payer par carte')).toBeVisible();
});

test('the newest first, each with its currency and its status, and a way to its page', async ({ page, checkout }) => {
  await aPayment(page, { cents: 1000, choice: 'pay' });
  await aPayment(page, { cents: 2000, currency: 'GBP', choice: 'decline' });
  await aPayment(page, { cents: 3000 });
  await checkout.menu('Mes paiements').click();
  const lines = page.getByRole('main').getByRole('listitem');
  await expect(lines).toHaveText([/30,00\s€.*En attente/s, /20,00\s£GB.*Échoué/s, /10,00\s€.*Payé/s]);
  await checkout.expectAccessible();
  await checkout.expectNoSidewaysScroll();
  await page.getByRole('link', { name: /10,00/ }).click();
  await expect(checkout.heading('Paiement réussi')).toBeVisible();
});

test('one status at a time, in the address, with the keyboard kept in its place', async ({ page, checkout }) => {
  await aPayment(page, { cents: 1000, choice: 'pay' });
  await aPayment(page, { cents: 2000, choice: 'decline' });
  await checkout.menu('Mes paiements').click();
  const choices = page.getByRole('navigation', { name: 'Statut des paiements' });
  const lines = page.getByRole('main').getByRole('listitem');
  await expect(lines).toHaveCount(2);
  await expect(choices.getByRole('link', { name: 'Tous' })).toHaveAttribute('aria-current', 'true');
  await choices.getByRole('link', { name: 'Échoués' }).press('Enter');
  await expect(lines).toHaveText([/20,00\s€.*Échoué/s]);
  await expect(page).toHaveURL(/\/espace\?statut=FAILED$/);
  await expect(choices.getByRole('link', { name: 'Échoués' })).toBeFocused();
  await expect(checkout.menu('Mes paiements')).toHaveAttribute('aria-current', 'page');
  await checkout.expectAccessible();
  await checkout.expectNoSidewaysScroll();
  await page.reload();
  await expect(lines).toHaveCount(1);
  await choices.getByRole('link', { name: 'En attente' }).click();
  await expect(page.getByText('Aucun paiement avec ce statut.')).toBeVisible();
  await page.goBack();
  await expect(lines).toHaveText([/20,00/]);
  await page.goto('/espace?statut=nimporte');
  await expect(lines).toHaveCount(2);
});

test('more than a page: "Afficher la suite" with the keyboard goes to the first new line', async ({
  page,
  checkout,
}) => {
  for (let cents = 101; cents <= 121; cents++) await aPayment(page, { cents });
  await checkout.menu('Mes paiements').click();
  const lines = page.getByRole('main').getByRole('listitem');
  await expect(lines).toHaveCount(20);
  await page.route('**/api/payins?*', route => route.abort());
  await page.getByRole('button', { name: 'Afficher la suite' }).press('Enter');
  await expect(page.getByRole('alert')).toContainText('Connexion impossible');
  await expect(lines).toHaveCount(20); // what was shown stays
  await checkout.expectAccessible();
  await page.unroute('**/api/payins?*');
  await page.getByRole('button', { name: 'Réessayer' }).press('Enter');
  await expect(lines).toHaveCount(21);
  await expect(lines.last().getByRole('link')).toBeFocused();
  await expect(lines.last()).toContainText('1,01');
  await expect(page.getByRole('button', { name: 'Afficher la suite' })).toHaveCount(0);
});

test('the list cannot be read: said, and a retry with the keyboard keeps the focus', async ({ page, checkout }) => {
  await page.route('**/api/payins', route => route.fulfill({ status: 503, body: 'not JSON' }));
  await checkout.menu('Mes paiements').click();
  await expect(page.getByRole('alert')).toContainText('Le service de paiement ne répond pas');
  await checkout.expectAccessible();
  await page.unroute('**/api/payins');
  await page.getByRole('button', { name: 'Réessayer' }).press('Enter');
  await expect(page.getByText("Vous n'avez pas encore fait de paiement.")).toBeVisible();
  await expect(page.getByRole('main')).toBeFocused();
});
