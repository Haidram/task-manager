import { expect, test } from '@playwright/test';

async function signIn(page, email = 'ada@example.com') {
  await page.locator('[data-ready="true"]').waitFor();
  await page.getByLabel('Name').fill('Ada Lovelace');
  await page.getByLabel('Email').fill(email);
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
  // A fresh account per run: data persists in the local D1 between runs.
  await signIn(page, `quickadd-${Date.now()}@example.com`);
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

test('inbox offers to connect email, and settings shows integration status', async ({ page }) => {
  await page.goto('/login');
  await signIn(page);
  await page.goto('/app/inbox');
  await expect(page.getByRole('heading', { name: 'Connect your email' })).toBeVisible();
  // Each provider shows a Connect link when its OAuth credentials are set, or a "not set up" note otherwise.
  await expect(page.getByRole('link', { name: 'Connect Gmail' }).or(page.getByText('Gmail isn’t set up on the server yet'))).toBeVisible();
  await page.goto('/app/settings#integrations');
  await expect(page.getByText('No mailboxes connected yet.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Connect Outlook' }).or(page.getByText('Outlook: not set up on the server'))).toBeVisible();
});

test('signing out ends the session', async ({ page }) => {
  await page.goto('/login');
  await signIn(page);
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: 'Log Out' }).click();
  await page.waitForURL(/\/login/);
  await page.goto('/app');
  await expect(page).toHaveURL(/\/login\?next=/);
});

test('tasks are saved to the account and load on a fresh browser', async ({ browser }) => {
  const email = `sync-${Date.now()}@example.com`;
  const title = `Synced task ${Date.now()}`;

  const first = await browser.newContext();
  const page = await first.newPage();
  await page.goto('/login');
  await signIn(page, email);
  await page.getByRole('button', { name: 'Add task' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add task' });
  await dialog.getByLabel('Task').fill(title);
  const saved = page.waitForResponse((r) => r.url().endsWith('/api/data') && r.request().method() === 'POST' && (r.request().postData() ?? '').includes(title) && r.ok());
  await dialog.getByRole('button', { name: 'Add Task' }).click();
  await saved;
  await first.close();

  // A new context has empty localStorage, so the task can only come from the server.
  const second = await browser.newContext();
  const fresh = await second.newPage();
  await fresh.goto('/login');
  await signIn(fresh, email);
  await fresh.goto(`/app/tasks?q=${encodeURIComponent(title)}`);
  await expect(fresh.getByRole('button', { name: title, exact: true })).toBeVisible();
  await second.close();
});

test('home and insights show figures from the server', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/login');
  await signIn(page, `insights-${Date.now()}@example.com`);
  await expect(page.getByRole('heading', { name: 'Daily progress' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Workload' })).toBeVisible();
  await expect(page.getByText(/tasks completed/)).toBeVisible();

  // The sample workspace has completed tasks, so the server returns non-empty aggregates.
  const res = await page.request.get(`/api/analytics?days=30&tz=${encodeURIComponent('Asia/Kolkata')}`);
  expect(res.ok()).toBe(true);
  const data = await res.json();
  expect(data.series).toHaveLength(60);
  expect(data.current.completed).toBeGreaterThan(0);
  expect((await page.request.get('/api/analytics?tz=Not/AZone')).status()).toBe(400);

  await page.goto('/app/insights');
  await expect(page.getByRole('heading', { name: 'Created vs. completed' })).toBeVisible();
  await expect(page.getByText('Deadline adherence')).toBeVisible();
  await page.getByRole('radio', { name: '1 year' }).click();
  await expect(page.getByRole('radio', { name: 'Monthly' })).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toHaveCount(0);
  expect(errors).toEqual([]);
});
