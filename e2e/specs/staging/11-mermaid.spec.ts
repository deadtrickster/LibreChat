import { expect, test } from '@playwright/test';
import { close, expectAlive, open, startChat } from './helpers';

test('a mermaid block renders as a diagram', async ({ browser }) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  await startChat(alex, 'draw the flow e2e-mermaid');
  const diagram = page.getByRole('img', { name: 'Mermaid diagram' }).first();
  await expect(diagram).toBeVisible({ timeout: 45_000 });
  await expect
    .poll(() => diagram.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth))
    .toBeGreaterThan(0);
  await expect(page.getByText('Failed to render diagram')).toHaveCount(0);
  await expectAlive(alex);
  await close(alex);
});
