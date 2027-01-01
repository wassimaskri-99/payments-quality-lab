import { expect } from '@playwright/test';
import { test } from './checkout-page';
import { aPayment } from './payments';

test('the receipt of a payment: who, how much, when; printed without the menu', async ({ page, checkout }) => {
  const person = await checkout.signUp();
  const paid = await aPayment(page, { cents: 123_456, choice: 'pay' });
  await page.goto(`/espace/paiements/${paid.id}`);
  await page.getByRole('link', { name: 'Voir le reçu' }).click();
  await expect(checkout.heading('Reçu de paiement')).toBeVisible();
  const main = page.getByRole('main');
  for (const fact of [paid.id, `${person.firstName} ${person.lastName}`, person.email, /1\s234,56\s€/])
    await expect(main).toContainText(fact);
  const day = new Intl.DateTimeFormat('fr', { dateStyle: 'long' }).format(new Date(paid.updatedAt));
  await expect(main).toContainText(day);
  await expect(main).not.toContainText('Remboursé');
  await checkout.expectAccessible();
  await checkout.expectNoSidewaysScroll();

  await page.evaluate(() => (window.print = () => (document.body.dataset['printed'] = 'yes')));
  await page.getByRole('button', { name: 'Imprimer' }).press('Enter');
  await expect(page.locator('body')).toHaveAttribute('data-printed', 'yes');
  await page.emulateMedia({ media: 'print' });
  await expect(main).toContainText(paid.id);
  await expect(page.getByRole('navigation')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Imprimer' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Se déconnecter' })).toBeHidden();
});

test('a payment that failed or has no result has no receipt', async ({ page, checkout }) => {
  await checkout.signUp();
  for (const choice of ['decline', undefined] as const) {
    const { id } = await aPayment(page, { cents: 2500, choice });
    await page.goto(`/espace/paiements/${id}/recu`);
    await expect(page.getByText("Il n'y a pas de reçu")).toBeVisible();
    await expect(page.getByRole('button', { name: 'Imprimer' })).toHaveCount(0);
    await checkout.expectAccessible();
  }
  await page.goto('/espace/paiements/pay_000000000000/recu');
  await expect(page.getByRole('alert')).toContainText('Paiement introuvable');
});
