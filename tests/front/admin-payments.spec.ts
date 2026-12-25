import { readFileSync } from 'node:fs';
import { expect, type Page } from '@playwright/test';
import { ADMIN_EMAIL } from './admin-account';
import { aPayer, test } from './checkout-page';
import { aPayment } from './payments';

const row = (page: Page, text: string) => page.getByRole('row').filter({ hasText: text });

test('all the payments with their payer; filters in the address, kept by a reload and by "back"', async ({
  page,
  checkout,
}) => {
  const person = await checkout.signUp();
  const paid = await aPayment(page, { cents: 4200, choice: 'pay' });
  const failed = await aPayment(page, { cents: 4300, currency: 'USD', choice: 'decline' });
  const waiting = await aPayment(page, { cents: 4400 });
  await checkout.signOut();
  await checkout.signInAsAdmin();
  await checkout.menu('Paiements').click();
  await expect(row(page, paid.id)).toContainText(`${person.firstName} ${person.lastName}`);
  await expect(row(page, failed.id)).toContainText(/43,00\s\$US.*Échoué/s);
  await checkout.expectAccessible();
  await checkout.expectNoSidewaysScroll();

  await checkout.openFilters();
  await checkout.expectAccessible();
  await page.getByLabel('Numéro de payeur').fill(paid.payerId);
  await page.getByLabel('Statut').selectOption('Payé');
  await page.getByLabel('Montant minimum').fill('42');
  await page.getByRole('button', { name: 'Filtrer' }).press('Enter');
  await expect(row(page, failed.id)).toHaveCount(0);
  await expect(row(page, waiting.id)).toHaveCount(0);
  await expect(row(page, paid.id)).toBeVisible();
  await expect(page.getByRole('status')).toHaveText('1 paiement affiché.');
  // folded again on a narrow screen, so that the payments are seen: the button says how many filters there are
  const folded = await checkout.foldedFilters().isVisible();
  await expect(folded ? checkout.foldedFilters() : page.getByRole('button', { name: 'Filtrer' })).toBeFocused();
  if (folded) await expect(checkout.foldedFilters()).toHaveText('Filtres (3)');
  expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({
    payeur: paid.payerId,
    statut: 'SUCCEEDED',
    min: '42,00',
  });

  await page.reload();
  await expect(page.getByLabel('Statut')).toHaveValue('SUCCEEDED');
  await expect(page.getByRole('status')).toHaveText('1 paiement affiché.');
  await page.getByRole('link', { name: paid.id }).click();
  await expect(page.getByRole('definition').filter({ hasText: person.email })).toBeVisible();
  await checkout.expectAccessible();
  await page.goBack();
  await expect(page.getByRole('status')).toHaveText('1 paiement affiché.');
  await expect(page.getByLabel('Montant minimum')).toHaveValue('42,00');

  await checkout.openFilters();
  await page.getByRole('button', { name: 'Tout effacer' }).click();
  await expect(row(page, failed.id)).toBeVisible();
  expect(new URL(page.url()).search).toBe('');
});

test('a filter that means nothing is told next to its field, and is not in the address', async ({ page, checkout }) => {
  await checkout.signInAsAdmin();
  await checkout.menu('Paiements').click();
  await checkout.openFilters();
  await page.getByLabel('Numéro (pay_… ou Mangopay)').fill('zoe@example.com');
  await page.getByRole('button', { name: 'Filtrer' }).click();
  await expect(page.getByLabel('Numéro (pay_… ou Mangopay)')).toBeFocused();
  await expect(page.getByText('Un numéro ne contient que')).toBeVisible();
  await checkout.expectAccessible();
  expect(new URL(page.url()).search).toBe('');
  await page.getByLabel('Numéro (pay_… ou Mangopay)').fill('pay_000000000000');
  await page.getByRole('button', { name: 'Filtrer' }).click();
  await expect(page.getByText('Aucun paiement ne correspond à ces filtres.')).toBeVisible();
});

test('a payer: found by number, with the details and all the payments, page after page', async ({ page, checkout }) => {
  const person = await checkout.signUp();
  let payerId = '';
  for (let cents = 201; cents <= 221; cents++) ({ payerId } = await aPayment(page, { cents }));
  await checkout.signOut();
  await checkout.signInAsAdmin();
  await checkout.menu('Payeurs').click();
  await expect(row(page, person.email)).toBeVisible();
  await checkout.expectAccessible();
  await checkout.expectNoSidewaysScroll();
  const number = page.getByLabel('Numéro de payeur');
  await number.fill('Zoé');
  await number.press('Enter');
  await expect(page.getByText('Un numéro de payeur commence par usr_')).toBeVisible();
  await expect(number).toBeFocused();
  await number.fill(payerId);
  await number.press('Enter');
  await expect(page.locator('main [data-item]')).toHaveCount(1);
  await page.getByRole('link', { name: `${person.firstName} ${person.lastName}` }).click();
  await expect(checkout.heading('Ses paiements')).toBeVisible();
  const lines = page.locator('main [data-item]');
  await expect(lines).toHaveCount(20);
  await page.getByRole('button', { name: 'Afficher la suite' }).press('Enter');
  await expect(lines).toHaveCount(21);
  await expect(lines.last().getByRole('link')).toBeFocused();
  await checkout.expectAccessible();
});

test('unknown numbers, and lists that cannot be read: said, with a way out', async ({ page, checkout }) => {
  await checkout.signInAsAdmin();
  for (const [path, title, link] of [
    ['/admin/payeurs/usr_000000000000', 'Payeur introuvable', 'Voir tous les payeurs'],
    ['/admin/paiements/pay_000000000000', 'Paiement introuvable', 'Voir tous les paiements'],
  ] as const) {
    await page.goto(path);
    await expect(page.getByRole('alert').first()).toContainText(title);
    await expect(page.getByRole('link', { name: link })).toBeVisible();
    await checkout.expectAccessible();
  }
  for (const [path, route] of [
    ['/admin/paiements', '**/api/admin/payins'],
    ['/admin/payeurs', '**/api/admin/payers'],
  ] as const) {
    await page.route(route, request => request.fulfill({ status: 503, body: 'not JSON' }));
    await page.goto(path);
    await expect(page.getByRole('alert')).toContainText('Le service de paiement ne répond pas');
    await page.unroute(route);
    await page.getByRole('button', { name: 'Réessayer' }).press('Enter');
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.getByRole('main')).toBeFocused();
  }
});

test('the session of an admin ends: sign in, back to the same filters', async ({ page, checkout }) => {
  await checkout.signInAsAdmin();
  await page.goto('/admin/paiements?devise=GBP');
  await expect(page.getByLabel('Devise')).toHaveValue('GBP');
  await page.request.delete('/api/session');
  await checkout.openFilters();
  await page.getByRole('button', { name: 'Filtrer' }).click();
  await expect(page.getByText('Votre session est terminée.')).toBeVisible();
  await checkout.fillCredentials({ email: ADMIN_EMAIL, password: process.env.FRONT_ADMIN_PASSWORD ?? '' });
  await checkout.submitSignIn();
  await expect(checkout.heading('Paiements')).toBeVisible();
  await expect(page.getByLabel('Devise')).toHaveValue('GBP');
});

test('the payments of a search in a file: every page of it, a name is never a formula', async ({ page, checkout }) => {
  const person = await checkout.signUp({ ...aPayer(), firstName: '=1+1', lastName: 'Dupont; fils' });
  let payerId = '';
  for (let cents = 301; cents <= 321; cents++) ({ payerId } = await aPayment(page, { cents }));
  await checkout.signOut();
  await checkout.signInAsAdmin();
  await page.goto(`/admin/paiements?payeur=${payerId}`);
  await expect(page.locator('main [data-item]')).toHaveCount(20);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Exporter en CSV' }).press('Enter');
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^paiements-\d{4}-\d{2}-\d{2}\.csv$/);
  const lines = readFileSync(await file.path(), 'utf8')
    .trimEnd()
    .split('\r\n');
  expect(lines).toHaveLength(22);
  expect(lines[1]).toContain(`"'=1+1 Dupont; fils";${person.email};${payerId};3,21;0,00;EUR;En attente;`);
  await expect(page.getByText('21 paiements dans le fichier, avec noms et e-mails.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Exporter en CSV' })).toBeFocused();
  await checkout.expectAccessible();
  await checkout.expectNoSidewaysScroll();
});

test('a page of the export cannot be read: no file, said, and it can be tried again', async ({ page, checkout }) => {
  await checkout.signUp();
  await aPayment(page, { cents: 500 });
  await checkout.signOut();
  await checkout.signInAsAdmin();
  await checkout.menu('Paiements').click();
  await expect(page.locator('main [data-item]').first()).toBeVisible();
  let files = 0;
  page.on('download', () => files++);
  await page.route('**/api/admin/payins?*limit=100*', route => route.fulfill({ status: 503, body: 'not JSON' }));
  await page.getByRole('button', { name: 'Exporter en CSV' }).click();
  await expect(page.getByRole('alert')).toContainText('Le service de paiement ne répond pas');
  expect(files).toBe(0);
  await page.unroute('**/api/admin/payins?*limit=100*');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Réessayer' }).click();
  await download;
  await expect(page.getByRole('alert')).toHaveCount(0);
});
