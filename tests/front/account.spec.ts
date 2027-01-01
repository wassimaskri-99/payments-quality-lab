import { expect } from '@playwright/test';
import { faults, resetWireMock, userCalls } from '../support/wiremock';
import { aPayer, READY, test } from './checkout-page';

test.describe('sign-up', () => {
  // `checkout` first: it counts the calls from the opening of the page
  test.beforeEach(async ({ checkout }) => {
    await checkout.page.goto('/inscription');
  });

  test('creates an account, signs in, and the profile is there after a reload', async ({ page, checkout }) => {
    const person = aPayer();
    await checkout.fill(person);
    await checkout.submit();
    await expect(checkout.heading(READY)).toBeVisible();
    await expect(page).toHaveURL(/\/espace\/payer$/);
    await expect(page.getByRole('main')).toBeFocused(); // a screen reader reads the new page
    await checkout.expectAccessible();

    await checkout.menu('Mon profil').click();
    await expect(page.getByText(`${person.firstName} ${person.lastName}`)).toBeVisible();
    await page.reload();
    await expect(page.getByRole('definition').filter({ hasText: person.email })).toBeVisible();
    await checkout.expectAccessible();
  });

  test('talks to the API only when it has to: who is there on opening, nothing for a form with mistakes', async ({
    page,
    checkout,
  }) => {
    await expect(checkout.heading('Créer un compte')).toBeVisible();
    await checkout.expectAccessible();
    await checkout.fill({ firstName: '', lastName: 'Smith', email: 'alex@', password: 'too short' });
    await checkout.submit();
    await expect(page.getByText('Indiquez votre prénom.')).toBeVisible();
    await expect(page.getByText("Cette adresse n'est pas valide.")).toBeVisible();
    await expect(page.getByText('au moins 12 caractères.')).toBeVisible();
    await expect(page.getByLabel('Prénom')).toBeFocused();
    await checkout.expectAccessible();
    expect(checkout.calls).toEqual(['GET /api/session']);

    await checkout.fill(aPayer());
    await checkout.submit();
    await expect(checkout.heading(READY)).toBeVisible();
    expect(checkout.calls).toEqual(['GET /api/session', 'POST /api/accounts', 'POST /api/session']);
  });

  test('a double click sends one request', async ({ page, checkout }) => {
    await faults.slow(300);
    await checkout.fill(aPayer());
    await page.getByRole('button', { name: 'Créer mon compte' }).dblclick();
    await expect(page.getByLabel('Prénom')).not.toBeEditable(); // what is sent is what is shown
    await expect(checkout.heading(READY)).toBeVisible();
    expect(checkout.calls.filter(call => call === 'POST /api/accounts')).toHaveLength(1);
  });

  test('Mangopay down: the form is kept, and the retry creates the account once', async ({ page, checkout }) => {
    await faults.always(503);
    const person = aPayer();
    await checkout.fill(person);
    await checkout.submit();
    const alert = page.getByRole('alert');
    await expect(alert).toContainText('Le service de paiement ne répond pas');
    await expect(alert.locator('code')).toHaveText(/^[0-9a-f-]{36}$/);
    await expect(page.getByLabel('Adresse e-mail')).toHaveValue(person.email);
    await checkout.expectAccessible();

    await resetWireMock();
    await checkout.retry();
    await expect(checkout.heading(READY)).toBeVisible();
    expect(await userCalls()).toHaveLength(1);
  });

  test('the answer is lost on the way: the retry finds the account already created', async ({ page, checkout }) => {
    await page.route('**/api/accounts', async route => {
      await route.fetch(); // the API has done the work
      await route.abort();
    });
    await checkout.fill(aPayer());
    await checkout.submit();
    await expect(page.getByRole('alert')).toContainText('Connexion impossible');

    await page.unroute('**/api/accounts');
    await checkout.retry();
    await expect(checkout.heading(READY)).toBeVisible();
    expect(await userCalls()).toHaveLength(1);
  });

  test('the first request is still running at the API: the person is told how long to wait, then it works', async ({
    page,
    checkout,
  }) => {
    await faults.slow(700);
    await page.route('**/api/accounts', route => {
      route.fetch().catch(() => undefined); // reaches the API, which works on it...
      return route.abort(); // ...while the browser has lost the connection
    });
    await checkout.fill(aPayer());
    await checkout.submit();
    await expect(page.getByRole('alert')).toContainText('Connexion impossible');

    await page.unroute('**/api/accounts');
    await checkout.retry();
    await expect(page.getByRole('alert')).toContainText(/déjà en cours\s*Attendez [1-9]\d* secondes?/);
    await expect(async () => {
      await checkout.retry();
      await expect(checkout.heading(READY)).toBeVisible({ timeout: 1000 });
    }).toPass();
    expect(await userCalls()).toHaveLength(1);
  });

  test('an e-mail that already has an account: a way to the sign-in', async ({ page, checkout }) => {
    const person = await checkout.signUp();
    await checkout.signOut();
    await page.getByRole('link', { name: 'Créer un compte' }).click();
    await checkout.fill({ ...person, email: person.email.toUpperCase() });
    await checkout.submit();
    const alert = page.getByRole('alert');
    await expect(alert).toContainText('Vous avez déjà un compte');
    await checkout.expectAccessible();
    await alert.getByRole('link', { name: 'Se connecter' }).click();
    await expect(checkout.heading('Connexion')).toBeVisible();
  });

  test('the account is created but the session does not open: the sign-in takes over', async ({ page, checkout }) => {
    await page.route('**/api/session', route =>
      route.request().method() === 'POST' ? route.abort() : route.continue(),
    );
    const person = aPayer();
    await checkout.fill(person);
    await checkout.submit();
    await expect(page.getByText('Votre compte est créé.')).toBeVisible();
    await page.unroute('**/api/session');
    await checkout.fillCredentials(person);
    await checkout.submitSignIn();
    await expect(checkout.heading('Mes paiements')).toBeVisible();
  });

  test('answered after the person has left the form: nobody changes page, nobody is signed in', async ({
    page,
    checkout,
  }) => {
    await faults.slow(400);
    await checkout.fill(aPayer());
    await checkout.submit();
    const answered = page.waitForResponse('**/api/accounts');
    await page.getByRole('link', { name: 'Se connecter' }).click();
    await expect(checkout.heading('Connexion')).toBeVisible();
    await answered;
    await expect(page.waitForURL(url => !url.pathname.startsWith('/connexion'), { timeout: 1000 })).rejects.toThrow(
      'Timeout',
    );
    expect(checkout.calls).not.toContain('POST /api/session');
  });

  test('names and an address without a space, as long as accepted: the page never scrolls sideways', async ({
    page,
    checkout,
  }) => {
    const email = `${Date.now()}${'a'.repeat(50)}@${`${'b'.repeat(60)}.`.repeat(3)}fr`;
    await checkout.fill({ ...aPayer(), firstName: 'W'.repeat(100), lastName: 'M'.repeat(100), email });
    await checkout.submit();
    await checkout.expectNoSidewaysScroll();
    await checkout.menu('Mon profil').click();
    await expect(page.getByRole('definition').filter({ hasText: email })).toBeVisible();
    await checkout.expectNoSidewaysScroll();
  });
});

test.describe('sign-in', () => {
  test('with the keyboard only, by "Enter": the home of a user', async ({ page, checkout }) => {
    const { email, password } = await checkout.signUp();
    await checkout.signOut();
    await checkout.expectAccessible();
    await page.keyboard.press('Tab');
    await page.keyboard.type(email);
    await page.keyboard.press('Tab');
    await page.keyboard.type(password);
    await page.keyboard.press('Enter');
    await expect(checkout.heading('Mes paiements')).toBeVisible();
    await expect(page.getByRole('main')).toBeFocused();
    await expect(page).toHaveURL(/\/espace$/);
  });

  test('an unknown e-mail and a wrong password: the same answer', async ({ page, checkout }) => {
    const person = await checkout.signUp();
    await checkout.signOut();
    const alert = page.getByRole('alert');
    for (const wrong of [aPayer(), { ...person, password: 'not this sentence' }]) {
      await page.goto('/connexion');
      await checkout.fillCredentials(wrong);
      await checkout.submitSignIn();
      await expect(alert).toContainText("L'adresse e-mail ou le mot de passe est incorrect.");
      await checkout.expectAccessible();
    }
  });

  test('too many attempts: how long to wait, even with the right password', async ({ page, checkout }) => {
    const person = await checkout.signUp();
    for (let attempt = 1; attempt <= 10; attempt++) {
      const data = { email: person.email, password: 'not this sentence' };
      expect((await page.request.post('/api/session', { data })).status()).toBe(401);
    }
    await checkout.signOut();
    await checkout.fillCredentials(person);
    await checkout.submitSignIn();
    await expect(page.getByRole('alert')).toContainText(/Trop de tentatives\s*Attendez 15 minutes/);
  });

  test('nothing typed: told next to the fields, no call', async ({ page, checkout }) => {
    await page.goto('/connexion');
    await checkout.submitSignIn();
    await expect(page.getByLabel('Adresse e-mail')).toBeFocused();
    await expect(page.getByText('Indiquez votre mot de passe.')).toBeVisible();
    await checkout.expectAccessible();
    expect(checkout.calls).toEqual(['GET /api/session']);
  });

  test('a password manager finds its fields, and the password can be pasted and shown', async ({
    page,
    checkout,
    context,
  }) => {
    await page.goto('/connexion');
    const password = page.getByLabel('Mot de passe', { exact: true });
    await expect(page.getByLabel('Adresse e-mail')).toHaveAttribute('autocomplete', 'username');
    await expect(password).toHaveAttribute('autocomplete', 'current-password');
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.evaluate(() => navigator.clipboard.writeText('a pasted sentence'));
    await password.focus();
    await page.keyboard.press('ControlOrMeta+V');
    await expect(password).toHaveValue('a pasted sentence');
    await expect(password).toHaveAttribute('type', 'password');
    await page.getByRole('button', { name: 'Afficher le mot de passe' }).click();
    await expect(password).toHaveAttribute('type', 'text');
    await checkout.expectAccessible();
    await page.goto('/inscription');
    await expect(password).toHaveAttribute('autocomplete', 'new-password');
  });

  test('the password is in no address and in no storage', async ({ page, checkout }) => {
    const addresses: string[] = [];
    page.on('request', request => addresses.push(request.url()));
    const { email, password } = await checkout.signUp();
    await checkout.signOut();
    await checkout.signIn({ email, password });
    const kept = await page.evaluate(() => JSON.stringify([{ ...sessionStorage }, { ...localStorage }, history.state]));
    for (const secret of [email, password]) {
      expect(kept).not.toContain(secret);
      expect(addresses.join('\n')).not.toContain(encodeURIComponent(secret));
    }
    expect(await page.evaluate(() => document.cookie)).toBe(''); // no script can read the session
  });
});
