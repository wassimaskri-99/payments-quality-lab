import AxeBuilder from '@axe-core/playwright';
import { test as base, expect, type Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { resetWireMock } from '../support/wiremock';
import { ADMIN_EMAIL } from './admin-account';

export const aPayer = () => ({
  firstName: 'Zoé-Hélène',
  lastName: "O'Connor",
  email: `zoe.${randomBytes(4).toString('hex')}@example.com`,
  password: randomBytes(12).toString('base64url'),
});
export type Person = ReturnType<typeof aPayer>;

/** The page a new account arrives on. */
export const READY = 'Payer par carte';

/** The front-end as a person uses it, and the calls it makes. */
export class CheckoutPage {
  readonly calls: string[] = [];

  constructor(readonly page: Page) {
    page.on('request', request => {
      const { pathname } = new URL(request.url());
      if (pathname.startsWith('/api/')) this.calls.push(`${request.method()} ${pathname}`);
    });
  }

  async fill(person: Person) {
    await this.page.getByLabel('Prénom').fill(person.firstName);
    await this.page.getByLabel('Nom', { exact: true }).fill(person.lastName);
    await this.fillCredentials(person);
  }

  async fillCredentials({ email, password }: Pick<Person, 'email' | 'password'>) {
    await this.page.getByLabel('Adresse e-mail').fill(email);
    await this.page.getByLabel('Mot de passe', { exact: true }).fill(password);
  }

  readonly submit = () => this.page.getByRole('button', { name: 'Créer mon compte' }).click();
  readonly submitSignIn = () => this.page.getByRole('button', { name: 'Se connecter' }).click();
  readonly retry = () => this.page.getByRole('button', { name: 'Réessayer' }).click();
  readonly pressSignOut = () => this.page.getByRole('button', { name: 'Se déconnecter' }).click();
  readonly heading = (name: string) => this.page.getByRole('heading', { name });
  readonly menu = (name: string) => this.page.getByRole('navigation', { name: 'Menu' }).getByRole('link', { name });

  /** Until the page is loaded again: another address opened before would cut it. */
  async signOut() {
    await this.pressSignOut();
    await expect(this.page.getByText('Vous êtes déconnecté.')).toBeVisible();
  }

  async signUp(person: Person = aPayer()): Promise<Person> {
    await this.page.goto('/inscription');
    await this.fill(person);
    await this.submit();
    await expect(this.heading(READY)).toBeVisible();
    return person;
  }

  async signIn(credentials: Pick<Person, 'email' | 'password'>) {
    await this.page.goto('/connexion');
    await this.fillCredentials(credentials);
    await this.submitSignIn();
    await expect(this.page.getByRole('button', { name: 'Se déconnecter' })).toBeVisible();
  }

  async signInAsAdmin() {
    await this.signIn({ email: ADMIN_EMAIL, password: process.env.FRONT_ADMIN_PASSWORD ?? '' });
    await expect(this.heading('Tableau de bord')).toBeVisible();
  }

  readonly foldedFilters = () => this.page.getByRole('button', { name: /^Filtres/ });

  /** On a narrow screen the filters are folded; elsewhere this does nothing. */
  async openFilters() {
    const button = this.foldedFilters();
    await expect(this.page.getByRole('heading', { name: 'Paiements', exact: true })).toBeVisible();
    if ((await button.isVisible()) && (await button.getAttribute('aria-expanded')) === 'false') await button.click();
  }

  async expectAccessible() {
    // legacy mode: the same rules without a second tab, which is only for frames of other sites; the analysis froze there in CI
    const { violations } = await new AxeBuilder({ page: this.page }).setLegacyMode().analyze();
    expect(violations.map(({ id, nodes }) => [id, nodes.map(node => node.target)])).toEqual([]);
  }

  async expectNoSidewaysScroll() {
    const hidden = await this.page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(hidden).toBe(0);
  }
}

/** `checkout` opens nothing: each test says where the person begins. */
export const test = base.extend<{ checkout: CheckoutPage }>({
  checkout: async ({ page }, use) => {
    await resetWireMock();
    const blocked: string[] = []; // whatever the test, its pages ask for nothing that their policy refuses
    page.on(
      'console',
      message => void (/Content Security Policy/.test(message.text()) && blocked.push(message.text())),
    );
    await use(new CheckoutPage(page));
    expect(blocked).toEqual([]);
  },
});
