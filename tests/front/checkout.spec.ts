import AxeBuilder from '@axe-core/playwright';
import { test as base, expect, type Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { faults, resetWireMock, userCalls } from '../support/wiremock';

class CheckoutPage {
  readonly calls: string[] = [];

  constructor(readonly page: Page) {
    page.on('request', request => {
      const { pathname } = new URL(request.url());
      if (pathname.startsWith('/api/')) this.calls.push(`${request.method()} ${pathname}`);
    });
  }

  async fill(payer: { firstName: string; lastName: string; email: string }) {
    await this.page.getByLabel('Prénom').fill(payer.firstName);
    await this.page.getByLabel('Nom', { exact: true }).fill(payer.lastName);
    await this.page.getByLabel('Adresse e-mail').fill(payer.email);
  }

  readonly submit = () => this.page.getByRole('button', { name: 'Continuer' }).click();
  readonly retry = () => this.page.getByRole('button', { name: 'Réessayer' }).click();
  readonly heading = (name: string) => this.page.getByRole('heading', { name });

  async expectAccessible() {
    const { violations } = await new AxeBuilder({ page: this.page }).analyze();
    expect(violations.map(({ id, nodes }) => [id, nodes.map(node => node.target)])).toEqual([]);
  }
}

const test = base.extend<{ checkout: CheckoutPage }>({
  checkout: async ({ page }, use) => {
    await resetWireMock();
    const checkout = new CheckoutPage(page);
    await page.goto('/');
    await use(checkout);
  },
});

const aPayer = () => ({
  firstName: 'Zoé-Hélène',
  lastName: "O'Connor",
  email: `zoe.${randomBytes(4).toString('hex')}@example.com`,
});
const REGISTERED = 'Vos coordonnées sont enregistrées';

test('registers a payer, and finds it again after a reload', async ({ page, checkout }) => {
  const payer = aPayer();
  await checkout.fill(payer);
  await checkout.submit();
  await expect(checkout.heading(REGISTERED)).toBeVisible();
  await expect(page).toHaveURL(/\/payeurs\/usr_[a-z0-9]{12}$/);
  await expect(page.getByText(payer.email)).toBeVisible();
  await expect(page.getByRole('main')).toBeFocused(); // a screen reader reads the new page
  await checkout.expectAccessible();

  await page.reload();
  await expect(page.getByText(`${payer.firstName} ${payer.lastName}`)).toBeVisible();
});

test('talks to the API only when it has to: nothing on opening, nothing for a form with mistakes', async ({
  page,
  checkout,
}) => {
  await checkout.expectAccessible();
  await checkout.fill({ firstName: '', lastName: 'Smith', email: 'alex@' });
  await checkout.submit();
  await expect(page.getByText('Indiquez votre prénom.')).toBeVisible();
  await expect(page.getByText("Cette adresse n'est pas valide.")).toBeVisible();
  await expect(page.getByLabel('Prénom')).toBeFocused();
  await checkout.expectAccessible();
  expect(checkout.calls).toEqual([]);

  await checkout.fill(aPayer());
  await checkout.submit();
  await expect(checkout.heading(REGISTERED)).toBeVisible();
  expect(checkout.calls).toEqual(['POST /api/users', expect.stringMatching(/^GET \/api\/users\/usr_/)]);
});

test('a double click sends one request', async ({ page, checkout }) => {
  await faults.slow(300);
  await checkout.fill(aPayer());
  await page.getByRole('button', { name: 'Continuer' }).dblclick();
  await expect(page.getByLabel('Prénom')).not.toBeEditable(); // what is sent is what is shown
  await expect(checkout.heading(REGISTERED)).toBeVisible();
  expect(checkout.calls.filter(call => call.startsWith('POST'))).toHaveLength(1);
});

test('Mangopay down: the form is kept, and the retry registers the payer once', async ({ page, checkout }) => {
  await faults.always(503);
  const payer = aPayer();
  await checkout.fill(payer);
  await checkout.submit();
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('Le service de paiement ne répond pas');
  await expect(alert.locator('code')).toHaveText(/^[0-9a-f-]{36}$/);
  await expect(page.getByLabel('Adresse e-mail')).toHaveValue(payer.email);
  await checkout.expectAccessible();

  await resetWireMock();
  await checkout.retry();
  await expect(checkout.heading(REGISTERED)).toBeVisible();
  expect(await userCalls()).toHaveLength(1);
});

test('the answer is lost on the way: the retry finds the payer already created', async ({ page, checkout }) => {
  await page.route('**/api/users', async route => {
    await route.fetch(); // the API has done the work
    await route.abort();
  });
  await checkout.fill(aPayer());
  await checkout.submit();
  await expect(page.getByRole('alert')).toContainText('Connexion impossible');

  await page.unroute('**/api/users');
  await checkout.retry();
  await expect(checkout.heading(REGISTERED)).toBeVisible();
  expect(await userCalls()).toHaveLength(1);
});

test('the first request is still running at the API: the person is told how long to wait, then it works', async ({
  page,
  checkout,
}) => {
  await faults.slow(700);
  await page.route('**/api/users', route => {
    route.fetch().catch(() => undefined); // reaches the API, which works on it...
    return route.abort(); // ...while the browser has lost the connection
  });
  await checkout.fill(aPayer());
  await checkout.submit();
  await expect(page.getByRole('alert')).toContainText('Connexion impossible');

  await page.unroute('**/api/users');
  await checkout.retry();
  await expect(page.getByRole('alert')).toContainText(/déjà en cours\s*Attendez [1-9]\d* secondes/);
  await expect(async () => {
    await checkout.retry();
    await expect(checkout.heading(REGISTERED)).toBeVisible({ timeout: 1000 });
  }).toPass();
  expect(await userCalls()).toHaveLength(1);
});

test('the payer page while the API is down: a retry that promises nothing about duplicates', async ({
  page,
  checkout,
}) => {
  await page.route('**/api/users/*', route => route.fulfill({ status: 503, body: 'not JSON' }));
  await page.goto('/payeurs/usr_000000000000');
  await expect(page.getByRole('alert')).toContainText('Le service de paiement ne répond pas');
  await expect(page.getByRole('alert')).not.toContainText('double');
  await page.unroute('**/api/users/*');
  await checkout.retry();
  await expect(page.getByRole('alert')).toContainText('Dossier introuvable');
});

test('an unknown payer, then an unknown page: a way back to the form', async ({ page, checkout }) => {
  await page.goto('/payeurs/usr_000000000000');
  await expect(page.getByRole('alert')).toContainText('Dossier introuvable');
  await checkout.expectAccessible();
  await page.getByRole('link', { name: 'Saisir mes coordonnées' }).click();
  await expect(checkout.heading('Vos coordonnées')).toBeVisible();
  await page.goto('/nowhere');
  await expect(checkout.heading("Cette page n'existe pas")).toBeVisible();
});
