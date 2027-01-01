import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

test('a script written into the page does not run, and nothing leaves for another site', async ({ page }) => {
  const refused: string[] = [];
  page.on('console', message => void refused.push(message.text()));
  await page.goto('/connexion');
  await expect(page.getByRole('heading', { name: 'Connexion' })).toBeVisible();
  const outcome = await page.evaluate(async () => {
    const script = document.createElement('script');
    script.textContent = 'document.title = "taken"';
    document.body.append(script);
    const sent = await fetch('http://localhost:9/', { mode: 'no-cors' }).catch(() => 'not sent');
    return { title: document.title, sent };
  });
  expect(outcome).toEqual({ title: 'Connexion', sent: 'not sent' });
  for (const directive of ['script-src', 'connect-src'])
    await expect
      .poll(() => refused.filter(text => text.includes('Content Security Policy') && text.includes(directive)))
      .toHaveLength(1);
});

test('the production build writes no style or script into the page: its policy would refuse them', () => {
  const { projects } = JSON.parse(readFileSync('apps/checkout-web/angular.json', 'utf8')) as {
    projects: Record<string, { architect: { build: { configurations: { production: { optimization?: unknown } } } } }>;
  };
  expect(projects['checkout-web']?.architect.build.configurations.production.optimization).toMatchObject({
    styles: { inlineCritical: false },
  });
});
