import { expect } from '@playwright/test';
import type { Dashboard } from '@checkout-client/client';
import { test } from './checkout-page';
import { aPayment } from './payments';

const DASHBOARD = '**/api/admin/dashboard?*';
const total = (count: number, value: number) => ({ count, value });
/** Everything goes wrong at once: a real stack cannot be aged by 7 days in a test. */
const badDay: Dashboard = {
  from: '2026-12-24T09:00:00.000Z',
  to: '2026-12-25T09:00:00.000Z',
  totals: [
    {
      currency: 'EUR',
      created: total(3, 7500),
      succeeded: total(12, 1_234_567),
      failed: total(4, 10_000),
      refunded: total(1, 1000),
    },
    {
      currency: 'GBP',
      created: total(0, 0),
      succeeded: total(2, 5000),
      failed: total(0, 0),
      refunded: total(0, 0),
    },
  ],
  failureRate: 0.2222,
  payinsWithoutResult: { count: 2, abandoned: 1 },
  refundsWithoutResult: { count: 0, abandoned: 1 },
  ledger: [
    { currency: 'EUR', credits: 1_234_567, debits: 1000, gap: 0 },
    { currency: 'GBP', credits: 2500, debits: 0, gap: 2500 },
  ],
  alerts: ['FAILURE_RATE_HIGH', 'PAYINS_WITHOUT_RESULT', 'REFUNDS_WITHOUT_RESULT', 'LEDGER_GAP'],
};

test('the numbers of the period, and a ledger that does not answer is said', async ({ page, checkout }) => {
  await checkout.signUp();
  await aPayment(page, { cents: 100, choice: 'pay' });
  await checkout.signOut();
  await checkout.signInAsAdmin();
  await expect(page.getByRole('row').filter({ hasText: 'EUR' }).first()).toContainText('€');
  await expect(page.getByText('Le registre comptable ne répond pas')).toBeVisible();
  await checkout.expectAccessible();
  await checkout.expectNoSidewaysScroll();
  const asked = page.waitForRequest(DASHBOARD);
  await page.getByRole('link', { name: '7 jours' }).press('Enter');
  const { searchParams } = new URL((await asked).url());
  const days = Date.parse(searchParams.get('to') ?? '') - Date.parse(searchParams.get('from') ?? '');
  expect(days / 86_400_000).toBe(7);
  await expect(page).toHaveURL(/\?periode=7j$/);
  await expect(page.getByRole('link', { name: '7 jours' })).toHaveAttribute('aria-current', 'true');
  await expect(page.getByRole('link', { name: '7 jours' })).toBeFocused();
  await expect(checkout.menu('Tableau de bord')).toHaveAttribute('aria-current', 'page');
});

test('"Actualiser" reads the numbers again, and keeps the period and the focus', async ({ page, checkout }) => {
  await checkout.signInAsAdmin();
  await page.goto('/admin?periode=30j');
  const refresh = page.getByRole('button', { name: 'Actualiser' });
  await page.route(DASHBOARD, route => route.fulfill({ json: badDay }));
  await refresh.press('Enter');
  await expect(page.getByRole('row').filter({ hasText: 'EUR' }).first()).toContainText(/12\s345,67/);
  await expect(refresh).toBeFocused();
  await expect(page).toHaveURL(/\?periode=30j$/);
});

test('each alert is a sentence, with the payments to look at', async ({ page, checkout }) => {
  await page.route(DASHBOARD, route => route.fulfill({ json: badDay }));
  await checkout.signInAsAdmin();
  const alerts = page.getByRole('main').getByRole('listitem');
  await expect(alerts).toHaveText([
    /22 % des paiements terminés ont échoué/,
    /2 paiements sans résultat depuis trop longtemps\. 1 paiement que nous n'interrogeons plus/,
    /1 remboursement que nous n'interrogeons plus.*Ne les refaites pas/,
    /Écart : 25,00\s£GB/,
  ]);
  await expect(page.getByRole('main')).toContainText(/12\s345,67\s€/);
  await expect(page.getByText("Taux d'échec, toutes devises : 22,2 %")).toBeVisible();
  await checkout.expectAccessible();
  await checkout.expectNoSidewaysScroll();
  for (const [link, query] of [
    ['Voir les paiements échoués', 'statut=FAILED&du='],
    ['Voir les paiements en attente', 'statut=CREATED'],
    ['Voir les remboursements en cours', 'remboursement=CREATED'],
    ['Voir les paiements réussis', 'statut=SUCCEEDED&devise=GBP'],
  ] as const) {
    await page.getByRole('link', { name: link }).click();
    await expect(checkout.heading('Paiements')).toBeVisible();
    expect(page.url()).toContain(`/admin/paiements?${query}`);
    await page.goBack();
    await expect(checkout.heading('Tableau de bord')).toBeVisible();
  }
});

test('nothing happened: said, and nothing is missing', async ({ page, checkout }) => {
  const none = { count: 0, abandoned: 0 };
  const calm = { totals: [], payinsWithoutResult: none, refundsWithoutResult: none, ledger: [], alerts: [] };
  await page.route(DASHBOARD, route => route.fulfill({ json: { from: badDay.from, to: badDay.to, ...calm } }));
  await checkout.signInAsAdmin();
  await expect(page.getByText('Rien à signaler.')).toBeVisible();
  await expect(page.getByText('Aucun paiement sur cette période.')).toBeVisible();
  await expect(page.getByText('Le registre est vide.')).toBeVisible();
  await checkout.expectAccessible();
});

test('the dashboard cannot be read: said, and a retry shows it', async ({ page, checkout }) => {
  await page.route(DASHBOARD, route => route.abort());
  await checkout.signInAsAdmin();
  await expect(page.getByRole('alert')).toContainText('Connexion impossible');
  await checkout.expectAccessible();
  await page.unroute(DASHBOARD);
  await page.getByRole('button', { name: 'Réessayer' }).press('Enter');
  await expect(checkout.heading('Paiements de la période')).toBeVisible();
  await expect(page.getByRole('main')).toBeFocused();
});
