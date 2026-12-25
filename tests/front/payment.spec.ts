import { expect, type Page } from '@playwright/test';
import { faults, payinCalls, PAYINS_PATH, PRISM, resetWireMock, stub } from '../support/wiremock';
import { aPayer, REGISTERED, test } from './checkout-page';

const SIMULATOR = 'Simulateur de paiement'; // mocks/mangopay, in the place of the page of Mangopay
const amount = (page: Page) => page.getByLabel('Montant en euros');
const payButton = (page: Page) => page.getByRole('button', { name: 'Payer' });
/** Mangopay answers this late to a payment that starts. */
const slowPayins = (ms: number) =>
  stub({
    priority: 1,
    request: { method: 'POST', urlPathPattern: PAYINS_PATH },
    response: { proxyBaseUrl: PRISM, fixedDelayMilliseconds: ms },
  });

test.beforeEach(async ({ checkout }) => {
  await checkout.fill(aPayer());
  await checkout.submit();
  await expect(checkout.heading(REGISTERED)).toBeVisible();
  checkout.calls.length = 0;
});

test('pays: leaves for Mangopay, comes back, waits for the confirmation, then stops asking', async ({
  page,
  checkout,
}) => {
  await amount(page).fill('1 234,56');
  await payButton(page).click();
  await expect(checkout.heading(SIMULATOR)).toBeVisible();
  await expect(page.getByText('1234.56 EUR')).toBeVisible();
  await payButton(page).click();

  await expect(checkout.heading('Paiement en attente')).toBeVisible(); // back before the notification
  await checkout.expectAccessible();
  await expect(checkout.heading('Paiement réussi')).toBeVisible();
  await expect(page).toHaveURL(/\/paiements\/pay_[a-z0-9]{12}$/);
  await expect(page.getByText(/1\s234,56\s€/)).toBeVisible();
  await checkout.expectAccessible();

  const calls = checkout.calls.length;
  await page.waitForTimeout(2500); // longer than the pause between two reads
  expect(checkout.calls).toHaveLength(calls);
  await page.reload();
  await expect(checkout.heading('Paiement réussi')).toBeVisible();
});

test('with the keyboard only: from the first field to the confirmed payment', async ({ page, checkout }) => {
  await page.goto('/');
  await expect(checkout.heading('Vos coordonnées')).toBeVisible();
  const { firstName, lastName, email } = aPayer();
  for (const value of [firstName, lastName, email]) {
    await page.keyboard.press('Tab');
    await page.keyboard.type(value);
  }
  await page.keyboard.press('Enter');
  await expect(checkout.heading(REGISTERED)).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(amount(page)).toBeFocused();
  await page.keyboard.type('12,5');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Space');
  await expect(checkout.heading(SIMULATOR)).toBeVisible();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(checkout.heading('Paiement réussi')).toBeVisible();
  await expect(page.getByText(/12,50\s€/)).toBeVisible();
});

for (const [choice, reason] of [
  ['Carte refusée par la banque', 'Votre banque a refusé la carte.'],
  ['Échec du 3-D Secure', "L'authentification auprès de votre banque a échoué."],
  ['Annuler', 'Le paiement a été annulé.'],
  ['Laisser la session finir', 'La page de paiement est restée ouverte trop longtemps.'],
] as const) {
  test(`"${choice}": the reason is told, and a second try is a new payment`, async ({ page, checkout }) => {
    await amount(page).fill('25');
    await payButton(page).click();
    await page.getByRole('button', { name: choice }).click();
    await expect(checkout.heading("Le paiement n'a pas abouti")).toBeVisible();
    await expect(page.getByText(reason)).toBeVisible();
    await checkout.expectAccessible();

    await page.getByRole('link', { name: 'Réessayer le paiement' }).click();
    await amount(page).fill('25');
    await payButton(page).click();
    await expect(checkout.heading(SIMULATOR)).toBeVisible();
    expect(await payinCalls()).toHaveLength(2);
  });
}

test('an amount that cannot be accepted: told next to the field, no call', async ({ page, checkout }) => {
  for (const [typed, message] of [
    ['', 'Indiquez un montant.'],
    ['0', 'Le montant minimum est de 0,01 €.'],
    ['10000,01', 'Le montant ne peut pas dépasser 10 000 €.'],
    ['25,505', "Ce montant n'est pas valide."],
  ] as const) {
    await amount(page).fill(typed);
    await payButton(page).click();
    await expect(page.getByText(message)).toBeVisible();
    await expect(amount(page)).toBeFocused();
  }
  await checkout.expectAccessible();
  expect(checkout.calls).toEqual([]);
});

test('a double click, then "back" and pay again: one payment', async ({ page, checkout }) => {
  await amount(page).fill('25');
  await payButton(page).dblclick();
  await expect(checkout.heading(SIMULATOR)).toBeVisible();
  await page.goBack();
  await expect(checkout.heading(REGISTERED)).toBeVisible();
  await amount(page).fill('25,00');
  await payButton(page).click();
  await expect(checkout.heading(SIMULATOR)).toBeVisible();
  expect(await payinCalls()).toHaveLength(1);
});

test('paid, then "back" to the form and pay again: the payment made is shown, not asked twice', async ({
  page,
  checkout,
}) => {
  await amount(page).fill('25');
  await payButton(page).click();
  await expect(checkout.heading(SIMULATOR)).toBeVisible();
  // the person pays, but the way back to the shop is lost
  expect((await page.request.post(`${page.url()}/pay`, { maxRedirects: 0 })).status()).toBe(303);
  await page.waitForTimeout(2500); // the mock notifies 1.5 s later
  await page.goBack();
  await amount(page).fill('25');
  await payButton(page).click();
  await expect(checkout.heading('Paiement réussi')).toBeVisible();
  expect(await payinCalls()).toHaveLength(1);
});

test('Mangopay down, then the answer lost: the retries start one payment', async ({ page, checkout }) => {
  await faults.always(503, PAYINS_PATH);
  await amount(page).fill('25');
  await payButton(page).click();
  await expect(page.getByRole('alert')).toContainText('Vous ne serez pas débité deux fois.');
  await expect(amount(page)).toHaveValue('25');
  await checkout.expectAccessible();

  await resetWireMock();
  await page.route('**/api/payins', async route => {
    await route.fetch(); // the API has done the work
    await route.abort();
  });
  await checkout.retry();
  await expect(page.getByRole('alert')).toContainText('Connexion impossible');
  await page.unroute('**/api/payins');
  await checkout.retry();
  await expect(checkout.heading(SIMULATOR)).toBeVisible();
  expect(await payinCalls()).toHaveLength(1);
});

test('a confirmation that does not come: the page stops asking and warns against a second payment', async ({
  page,
  checkout,
}) => {
  await page.clock.install();
  await amount(page).fill('25');
  await payButton(page).click();
  await expect(checkout.heading(SIMULATOR)).toBeVisible();
  await page.goto('/paiements/retour?transactionId=payin_m_forged'); // back without a result: nothing is believed
  for (let pause = 1; pause < 10; pause++) {
    await expect.poll(() => checkout.calls.filter(call => call.startsWith('GET /api/payins/')).length).toBe(pause);
    await page.clock.runFor(2000);
  }
  await expect(page.getByText('Ne payez pas une seconde fois')).toBeVisible();
  await checkout.expectAccessible();
  await page.getByRole('button', { name: 'Vérifier de nouveau' }).click();
  await expect(page.getByText('Cela prend quelques secondes')).toBeVisible();
});

test('the return page without a payment in this tab, and an unknown payment', async ({ page, checkout }) => {
  await page.goto('/paiements/retour?transactionId=payin_m_1');
  await expect(page.getByText('Nous ne retrouvons pas de paiement en cours')).toBeVisible();
  await checkout.expectAccessible();
  await page.goto('/paiements/pay_000000000000');
  await expect(page.getByRole('alert')).toContainText('Paiement introuvable');
  await checkout.expectAccessible();
});

test('an answer that comes after the person has left the form: nobody is sent to Mangopay', async ({
  page,
  checkout,
}) => {
  await slowPayins(400);
  await amount(page).fill('25');
  await payButton(page).click();
  const answered = page.waitForResponse('**/api/payins');
  await page.goBack();
  await expect(checkout.heading('Vos coordonnées')).toBeVisible();
  await answered;
  await expect(page.waitForURL(/secure-mode/, { timeout: 1500 })).rejects.toThrow('Timeout');
});

test('left the form while 25 was being sent, came back and asked for 30: the page of Mangopay asks for 30', async ({
  page,
  checkout,
}) => {
  await slowPayins(700);
  await amount(page).fill('25');
  await payButton(page).click();
  await page.goBack();
  await expect(checkout.heading('Vos coordonnées')).toBeVisible();
  await page.goForward();
  await amount(page).fill('30');
  await payButton(page).click();
  await expect(checkout.heading(SIMULATOR)).toBeVisible();
  await expect(page.getByText('30.00 EUR')).toBeVisible();
  await payButton(page).click(); // and the person comes back to the 30, not to the 25
  await expect(checkout.heading('Paiement réussi')).toBeVisible();
  await expect(page.getByText(/30,00\s€/)).toBeVisible();
});

test('the registration answered after the person has left: nobody changes page', async ({ page, checkout }) => {
  const earlier = page.url();
  await page.goBack();
  await faults.slow(400);
  await checkout.fill(aPayer());
  await checkout.submit();
  const answered = page.waitForResponse('**/api/users');
  await page.goForward();
  await expect(checkout.heading(REGISTERED)).toBeVisible();
  await answered;
  await expect(page.waitForURL(url => url.href !== earlier, { timeout: 1000 })).rejects.toThrow('Timeout');
});

test('25 paid without seeing the result, 30 begun, then 25 again: the payment made is shown', async ({
  page,
  checkout,
}) => {
  await amount(page).fill('25');
  await payButton(page).click();
  await expect(checkout.heading(SIMULATOR)).toBeVisible();
  expect((await page.request.post(`${page.url()}/pay`, { maxRedirects: 0 })).status()).toBe(303);
  await page.waitForTimeout(2500); // the mock notifies 1.5 s later
  for (const typed of ['30', '25']) {
    await page.goBack();
    await expect(checkout.heading(REGISTERED)).toBeVisible();
    await amount(page).fill(typed);
    await payButton(page).click();
    if (typed === '30') await expect(checkout.heading(SIMULATOR)).toBeVisible();
  }
  await expect(checkout.heading('Paiement réussi')).toBeVisible();
  await expect(page.getByText(/25,00\s€/)).toBeVisible();
  expect(await payinCalls()).toHaveLength(2);
});

for (const [currency, shown] of [
  ['USD', /25,00\s\$US/],
  ['GBP', /25,00\s£GB/],
] as const) {
  test(`a payment in ${currency} is not shown in euros`, async ({ page, checkout }) => {
    const { origin, pathname } = new URL(page.url());
    const res = await page.request.post('/api/payins', {
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      data: {
        payerId: pathname.split('/').at(-1),
        amount: { value: 2500, currency },
        returnUrl: `${origin}/paiements/retour`,
      },
    });
    expect(res.status()).toBe(201);
    await page.goto(`/paiements/${((await res.json()) as { id: string }).id}`);
    await expect(checkout.heading('Paiement en attente')).toBeVisible();
    await expect(page.getByText(shown)).toBeVisible();
    await expect(page.getByText(/25,00\s€/)).toHaveCount(0);
  });
}

for (const [path, title] of [
  ['paiements/pay_', 'Paiement introuvable'],
  ['payeurs/usr_', 'Dossier introuvable'],
] as const) {
  test(`an address with an id that is too long, ${path}…: "${title}", nothing about a name or an e-mail`, async ({
    page,
  }) => {
    await page.goto(`/${path}${'a'.repeat(120)}`);
    const alert = page.getByRole('alert');
    await expect(alert).toContainText(title);
    await expect(alert).not.toContainText('e-mail');
  });
}

test('retried with the keyboard and failed again: the focus is not lost', async ({ page, checkout }) => {
  await page.route('**/api/payins', route => route.abort());
  await amount(page).fill('25');
  await payButton(page).click();
  const retry = page.getByRole('button', { name: 'Réessayer' });
  await retry.focus();
  const refused = page.waitForEvent('requestfailed');
  await page.keyboard.press('Enter');
  await refused;
  await expect(retry).toBeEnabled();
  await expect(retry).toBeFocused();
  expect(checkout.calls.filter(call => call === 'POST /api/payins')).toHaveLength(2);
});

test('retried with the keyboard, and there is nothing left to retry: the focus goes to the message', async ({
  page,
}) => {
  await page.route('**/api/users/*', route => route.abort());
  await page.goto('/payeurs/usr_000000000000');
  await page.getByRole('button', { name: 'Réessayer' }).focus();
  await page.unroute('**/api/users/*');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert')).toContainText('Dossier introuvable');
  await expect(page.getByRole('alert')).toBeFocused();
});

test('"Vérifier de nouveau" with the keyboard: the focus is not lost', async ({ page, checkout }) => {
  await page.clock.install();
  await amount(page).fill('25');
  await payButton(page).click();
  await expect(checkout.heading(SIMULATOR)).toBeVisible();
  await page.goto('/paiements/retour');
  const again = page.getByRole('button', { name: 'Vérifier de nouveau' });
  await expect(async () => {
    await page.clock.runFor(2000);
    await expect(again).toBeVisible({ timeout: 100 });
  }).toPass();
  await again.press('Enter');
  await expect(page.getByText('Cela prend quelques secondes')).toBeVisible();
  await expect(page.getByRole('main')).toBeFocused();
});

for (const [what, path, route] of [
  ['the payment', 'retour', '**/api/payins/*'],
  ['the payer', '', '**/api/users/*'],
] as const) {
  test(`${what} read again with the keyboard, and it works: the focus is not lost`, async ({ page, checkout }) => {
    const payerPage = page.url();
    await amount(page).fill('25');
    await payButton(page).click();
    await expect(checkout.heading(SIMULATOR)).toBeVisible();
    await page.route(route, request => request.abort());
    await page.goto(path === '' ? payerPage : `/paiements/${path}`);
    const retry = page.getByRole('button', { name: 'Réessayer' });
    await expect(retry).toBeVisible();
    await page.unroute(route);
    await retry.press('Enter');
    await expect(retry).toHaveCount(0);
    await expect(page.getByRole('main')).toBeFocused();
  });
}

for (const [what, seen, kept] of [
  ['a payment still in progress: the amount is kept', false, '25'],
  ['a payment whose result was seen: the amount is empty, one click pays nothing', true, ''],
] as const) {
  // The browser of the tests keeps no page in memory: this one stays open (204), and is told that it is shown again.
  test(`the form shown again by "back", exactly as it was left, after ${what}`, async ({ page, checkout }) => {
    await page.route('**/secure-mode/**', route => route.fulfill({ status: 204 }));
    const leaving = page.waitForRequest('**/secure-mode/**');
    const answered = page.waitForResponse('**/api/payins');
    await amount(page).fill('25');
    await payButton(page).click();
    const { id } = (await (await answered).json()) as { id: string };
    const paymentPage = (await leaving).url();
    if (seen) {
      expect((await page.request.post(`${paymentPage}/pay`, { maxRedirects: 0 })).status()).toBe(303);
      // the page of the result, in the same tab: it shares the storage of the form
      await page.evaluate(
        src => document.body.append(Object.assign(document.createElement('iframe'), { src })),
        `/paiements/${id}`,
      );
      await expect(page.frameLocator('iframe').getByRole('heading', { name: 'Paiement réussi' })).toBeVisible();
    }
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    await expect(payButton(page)).toBeEnabled();
    await expect(amount(page)).toHaveValue(kept);
    if (seen) {
      checkout.calls.length = 0;
      await payButton(page).click();
      await expect(page.getByText('Indiquez un montant.')).toBeVisible();
      expect(checkout.calls).toEqual([]);
    }
  });
}
