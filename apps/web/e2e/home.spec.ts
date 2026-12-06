import { expect, test } from '@playwright/test';

test('home shows the API as online', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Flagora' })).toBeVisible();
  await expect(page.getByText('API online')).toBeVisible();
});
