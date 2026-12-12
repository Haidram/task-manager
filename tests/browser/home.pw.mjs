import { expect, test } from '@playwright/test';

async function signIn(page) {
  await page.locator('form[data-ready="true"]').waitFor();
  await page.getByLabel('Name').fill('Ada Lovelace');
  await page.getByLabel('Email').fill('ada@example.com');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL(/\/app/);
}

test('the landing page renders with a call to action', async ({ page }) => {
  const response = await page.goto('/');
  expect(response?.ok()).toBe(true);
  await expect(page).toHaveTitle(/Task Manager/);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Start Planning' })).toHaveAttribute('href', '/login');
});

test('signed-out visitors are sent to sign in, then into the app', async ({ page }) => {
  await page.goto('/app/tasks');
  await expect(page).toHaveURL(/\/login\?next=/, { timeout: 15000 });
  await signIn(page);
  await expect(page).toHaveURL(/\/app\/tasks/);
  await expect(page.getByRole('heading', { name: 'Tasks', level: 1 })).toBeVisible();
});

test('quick add creates a task from natural language and undo removes it', async ({ page }) => {
  await page.goto('/login');
  await signIn(page);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Ada');

  await page.getByRole('button', { name: 'Add task' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add task' });
  await dialog.getByLabel('Task').fill('Write test plan tomorrow 3pm #work !high');
  await expect(dialog.getByText('Write test plan', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Add Task' }).click();

  await page.goto('/app/tasks?q=Write%20test%20plan');
  await expect(page.getByRole('button', { name: 'Write test plan', exact: true })).toBeVisible();
  const row = page.getByRole('listitem').filter({ hasText: 'Write test plan' });
  await expect(row).toContainText('High');
  await expect(row).toContainText('Work');
  await expect(row).toContainText('Tomorrow');

  await page.getByRole('button', { name: 'Actions for “Write test plan”' }).click();
  await page.getByRole('menuitem', { name: 'Move to Trash' }).click();
  await expect(page.getByRole('button', { name: 'Write test plan', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('button', { name: 'Write test plan', exact: true })).toBeVisible();
});

test('every app page loads without errors', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/login');
  await signIn(page);
  for (const [path, heading] of [
    ['/app/inbox', 'Inbox'],
    ['/app/calendar', 'Calendar'],
    ['/app/tasks?view=kanban', 'Tasks'],
    ['/app/insights', 'Insights'],
    ['/app/settings', 'Settings'],
    ['/app/profile', 'Profile'],
    ['/app/trash', 'Trash'],
  ]) {
    await page.goto(path);
    await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible();
  }
  expect(errors).toEqual([]);
});
