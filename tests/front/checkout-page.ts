import AxeBuilder from '@axe-core/playwright';
import { test as base, expect, type Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { resetWireMock } from '../support/wiremock';

/** The front-end as a person uses it, and the calls it makes. */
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

export const test = base.extend<{ checkout: CheckoutPage }>({
  checkout: async ({ page }, use) => {
    await resetWireMock();
    const checkout = new CheckoutPage(page);
    await page.goto('/');
    await use(checkout);
  },
});

export const aPayer = () => ({
  firstName: 'Zoé-Hélène',
  lastName: "O'Connor",
  email: `zoe.${randomBytes(4).toString('hex')}@example.com`,
});

export const REGISTERED = 'Vos coordonnées sont enregistrées';
