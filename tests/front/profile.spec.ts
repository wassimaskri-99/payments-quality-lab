import { expect, type Page } from '@playwright/test';
import { test } from './checkout-page';

const NEXT = 'another sentence to remember';
const PASSWORD = '**/api/account/password';
const opener = (page: Page) => page.getByRole('button', { name: 'Changer mon mot de passe' });
const current = (page: Page) => page.getByLabel('Mot de passe actuel', { exact: true });
const next = (page: Page) => page.getByLabel('Nouveau mot de passe', { exact: true });
const send = (page: Page) => page.getByRole('button', { name: 'Changer le mot de passe', exact: true });
const DONE = 'Votre mot de passe est changé.';

test('another password: the other device is signed out, this one is not, and only the new one signs in', async ({
  page,
  checkout,
  browser,
}) => {
  const person = await checkout.signUp();
  const elsewhere = await browser.newContext();
  const phone = await elsewhere.newPage();
  await phone.goto(new URL('/connexion', page.url()).href);
  await phone.getByLabel('Adresse e-mail').fill(person.email);
  await phone.getByLabel('Mot de passe', { exact: true }).fill(person.password);
  await phone.getByRole('button', { name: 'Se connecter' }).click();
  await expect(phone.getByRole('button', { name: 'Se déconnecter' })).toBeVisible();

  await checkout.menu('Mon profil').click();
  await checkout.expectAccessible();
  await opener(page).press('Enter');
  await expect(current(page)).toBeFocused();
  await checkout.expectAccessible();
  await checkout.expectNoSidewaysScroll();
  await current(page).fill(person.password);
  await next(page).fill(NEXT);
  await next(page).press('Enter');
  await expect(page.getByText(DONE)).toBeVisible();
  await expect(opener(page)).toBeFocused();
  await expect(current(page)).toHaveCount(0);
  await checkout.expectAccessible();
  expect(page.url()).not.toContain('sentence');

  await phone.getByRole('link', { name: 'Mon profil' }).click();
  await expect(phone.getByText('Votre session est terminée.')).toBeVisible();
  await elsewhere.close();
  await page.reload();
  await expect(checkout.heading('Mon profil')).toBeVisible();
  await checkout.signOut();
  await checkout.fillCredentials(person);
  await checkout.submitSignIn();
  await expect(page.getByRole('alert')).toContainText('incorrect');
  await checkout.signIn({ ...person, password: NEXT });
});

test('mistakes are told in their field, and nothing is sent for those that can be seen here', async ({
  page,
  checkout,
}) => {
  const { password } = await checkout.signUp();
  await checkout.menu('Mon profil').click();
  await opener(page).click();
  const sent = () => checkout.calls.filter(call => call.startsWith('PUT')).length;
  await send(page).click();
  await expect(page.getByText('Indiquez votre mot de passe actuel.')).toBeVisible();
  await expect(current(page)).toBeFocused();
  await current(page).fill(password);
  await next(page).fill('trop court');
  await send(page).click();
  await expect(page.getByText('Le mot de passe doit avoir au moins 12 caractères.')).toBeVisible();
  await expect(next(page)).toBeFocused();
  await next(page).fill(password);
  await send(page).click();
  await expect(page.getByText("C'est déjà votre mot de passe.")).toBeVisible();
  await checkout.expectAccessible();
  expect(sent()).toBe(0);
  await current(page).fill('not this sentence');
  await next(page).fill(NEXT);
  await send(page).click();
  await expect(page.getByText("Ce n'est pas votre mot de passe actuel.")).toBeVisible();
  await expect(current(page)).toBeFocused();
  expect(sent()).toBe(1);
  await page.getByRole('button', { name: 'Afficher le nouveau mot de passe' }).click();
  await expect(next(page)).toHaveAttribute('type', 'text');
  await page.getByRole('button', { name: 'Annuler' }).press('Enter');
  await expect(opener(page)).toBeFocused();
  await opener(page).click();
  await expect(next(page)).toHaveValue(''); // nothing typed is kept
});

test('the answer is lost: said, and the retry tells that the new password is already there', async ({
  page,
  checkout,
}) => {
  const { password } = await checkout.signUp();
  await checkout.menu('Mon profil').click();
  await opener(page).click();
  await current(page).fill(password);
  await next(page).fill(NEXT);
  await page.route(PASSWORD, async route => {
    await route.fetch();
    await route.abort();
  });
  await send(page).click();
  await expect(page.getByRole('alert')).toContainText('le nouveau est déjà en place');
  await page.unroute(PASSWORD);
  await page.getByRole('button', { name: 'Réessayer' }).click();
  await expect(page.getByText("Ce n'est pas votre mot de passe actuel.")).toBeVisible();
  await current(page).fill(NEXT);
  await next(page).fill(password);
  await send(page).dblclick();
  await expect(page.getByText(DONE)).toBeVisible();
  expect(checkout.calls.filter(call => call.startsWith('PUT'))).toHaveLength(3); // one for a double click
});

test('ten wrong guesses: how long to wait, as at the sign-in', async ({ page, checkout }) => {
  await checkout.signUp();
  await checkout.menu('Mon profil').click();
  const data = { currentPassword: 'not this sentence', newPassword: NEXT };
  for (let i = 0; i < 10; i++) await page.request.put('/api/account/password', { data });
  await opener(page).click();
  await current(page).fill('not this sentence');
  await next(page).fill(NEXT);
  await send(page).click();
  await expect(page.getByRole('alert')).toContainText(/Attendez 1[45] minutes/);
});
