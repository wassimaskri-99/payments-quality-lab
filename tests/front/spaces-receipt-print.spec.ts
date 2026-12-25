import { expect } from '@playwright/test';
import { test } from './checkout-page';
import { aPayment } from './payments';

/** The longest names that are accepted, without a space: the worst for a sheet of paper. */
const longNames = { firstName: 'Z'.repeat(100), lastName: 'W'.repeat(100) };

test('the receipt on paper: every fact, dark on white, on one A4 sheet, nothing cut at the edge', async ({
  page,
  checkout,
}) => {
  const person = await checkout.signUp();
  await page.route('**/api/users/*', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...((await response.json()) as object), ...longNames } });
  });
  const paid = await aPayment(page, { cents: 123_456, choice: 'pay' });
  await page.goto(`/espace/paiements/${paid.id}/recu`);
  await expect(page.getByRole('main')).toContainText(person.email);

  await page.emulateMedia({ media: 'print' }); // the colours of the screen stay: dark on the mobile project
  await page.setViewportSize({ width: 794, height: 1123 }); // A4 at 96 dpi
  for (const fact of [paid.id, longNames.firstName, longNames.lastName, person.email, /1\s234,56\s€/])
    await expect(page.getByRole('main').getByText(fact)).toBeVisible();
  for (const role of ['button', 'link', 'navigation'] as const) {
    const onScreenOnly = page.getByRole('main').getByRole(role);
    await expect(onScreenOnly).toHaveCount(0);
  }
  await checkout.expectNoSidewaysScroll();
  // a printer leaves out the background: the text itself has to be dark
  const light = await page
    .getByRole('main')
    .locator('h1, dt, dd')
    .evaluateAll(texts =>
      texts.filter(text => (getComputedStyle(text).color.match(/\d+/g) ?? ['255']).slice(0, 3).some(c => +c > 128)),
    );
  expect(light).toHaveLength(0);

  const pdf = (await page.pdf({ format: 'A4' })).toString('latin1');
  expect(pdf.match(/\/Type\s*\/Page\b/g)).toHaveLength(1);
});
