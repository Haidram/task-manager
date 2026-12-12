import { expect, test } from '@playwright/test';

test('the home page renders and has a title', async ({ page }) => {
  const response = await page.goto('/');
  expect(response?.ok()).toBe(true);
  await expect(page).toHaveTitle(/\S/);
  await expect(page.locator('body')).toBeVisible();
});
