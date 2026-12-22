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

test('a new account starts with no sample tasks', async ({ page }) => {
  await page.goto('/login');
  await signIn(page, `fresh-${Date.now()}@example.com`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.waitForLoadState('networkidle');
  const res = await page.request.get('/api/data');
  const body = await res.json();
  expect(body.tasks).toEqual([]);
  expect(JSON.stringify(body)).not.toContain('Aisha');
});

test('settings can clear task history', async ({ page }) => {
  await page.goto('/login');
  await signIn(page, `history-${Date.now()}@example.com`);
  await page.goto('/app/settings');
  await page.getByRole('button', { name: 'Clear History' }).click();
  const cleared = page.waitForResponse((r) => r.url().endsWith('/api/history') && r.request().method() === 'DELETE');
  await page.getByRole('dialog').getByRole('button', { name: 'Clear History' }).click();
  expect((await cleared).ok()).toBe(true);
  await expect(page.getByText(/History (cleared|was already empty)/)).toBeVisible();
});

test('category settings preserve task assignments through edits and keep the task after deletion', async ({ page }) => {
  await page.goto('/login');
  await signIn(page, `categories-${Date.now()}@example.com`);
  await page.goto('/app/settings#categories');
  await page.getByRole('button', { name: 'Add Category' }).click();
  const add = page.getByRole('dialog', { name: 'Add category', exact: true });
  await add.getByLabel('Category name').fill('Studio');
  await add.getByRole('button', { name: 'Add Category' }).click();
  const list = page.getByRole('list', { name: 'Categories' });
  await expect(list.getByRole('listitem').filter({ hasText: 'Studio' })).toContainText('0 tasks');

  await addTask(page, 'Review category artwork #Studio');
  const row = list.getByRole('listitem').filter({ hasText: 'Studio' });
  await expect(row).toContainText('1 task');
  const swatch = row.getByRole('button', { name: /Change colour for Studio/ });
  await swatch.press('Enter');
  const palette = page.getByRole('menu', { name: 'Colour for Studio' });
  await expect(palette.getByRole('menuitemradio', { name: 'Blue' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(palette.getByRole('menuitemradio', { name: 'Violet' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(swatch).toBeFocused();
  await expect(swatch).toHaveAccessibleName(/currently Violet/);

  await row.getByRole('button', { name: 'Actions for Studio' }).click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  const rename = page.getByRole('dialog', { name: 'Rename category' });
  await rename.getByLabel('Category name').fill('Design Studio');
  await rename.getByRole('button', { name: 'Rename' }).click();
  await expect(row).toContainText('Design Studio');
  await expect(row).toContainText('1 task');

  await page.setViewportSize({ width: 320, height: 760 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await row.getByRole('button', { name: 'Actions for Design Studio' }).click();
  await page.getByRole('menuitem', { name: 'Delete…' }).click();
  const confirm = page.getByRole('dialog', { name: 'Delete “Design Studio”?' });
  await expect(confirm).toContainText('1 task Uncategorised');
  const saved = page.waitForResponse((response) =>
    response.url().endsWith('/api/data') && response.request().method() === 'POST' &&
    (response.request().postDataJSON().upserts ?? []).some((task) => task.title === 'Review category artwork' && task.categoryId === null),
  );
  await confirm.getByRole('button', { name: 'Delete Category' }).click();
  expect((await saved).ok()).toBe(true);
  await expect(row).toHaveCount(0);
  const data = await (await page.request.get('/api/data')).json();
  expect(data.tasks.find((task) => task.title === 'Review category artwork')).toMatchObject({ categoryId: null, deletedAt: null });
  expect(data.state.categories.some((category) => category.name === 'Design Studio')).toBe(false);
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
  await dialog.getByRole('button', { name: 'Create task' }).click();

  await page.goto('/app/tasks?q=Write%20test%20plan');
  await expect(page.getByRole('button', { name: 'Write test plan', exact: true })).toBeVisible();
  const row = page.getByRole('row').filter({ hasText: 'Write test plan' });
  await expect(row).toContainText('High');
  await expect(row).toContainText('Work');
  await expect(row).toContainText('Tomorrow');

  await page.getByRole('button', { name: 'Actions for “Write test plan”' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await expect(page.getByRole('button', { name: 'Write test plan', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('button', { name: 'Write test plan', exact: true })).toBeVisible();
});

test('quick entry matches the reference dimensions and keeps its footer at the bottom', async ({ page }) => {
  await page.goto('/login');
  await signIn(page, `quickentry-${Date.now()}@example.com`);
  await page.goto('/app/tasks');
  await page.getByRole('button', { name: 'Add task', exact: true }).click();

  const dialog = page.getByRole('dialog', { name: 'Add task' });
  await expect(dialog).toBeVisible();
  // Measure after the pop-in animation, which scales the dialog up from 98%.
  await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  const modalBox = await dialog.boundingBox();
  const footerBox = await dialog.locator('#quick-add > div').nth(1).boundingBox();
  expect(modalBox?.width).toBe(680);
  expect(modalBox?.height).toBe(380);
  expect(Math.abs((footerBox?.y ?? 0) + (footerBox?.height ?? 0) - ((modalBox?.y ?? 0) + (modalBox?.height ?? 0)))).toBeLessThanOrEqual(1);

  await dialog.getByLabel('Task').fill('Review budget Friday 2pm #work !high @me');
  await expect(dialog.getByText('Review budget', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: /^Date: / })).toContainText('Fri');
  const chips = dialog.locator('[aria-label="Detected details"] li');
  await expect(chips).toHaveCount(3);
  await expect(chips.nth(0)).toContainText('Work');
  await expect(chips.nth(1)).toContainText('High');
  await expect(chips.nth(2)).toContainText('Me');
});

test('every app page loads without errors', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/login');
  await signIn(page);
  for (const [path, heading] of [
    ['/app/inbox', 'Inbox'],
    ['/app/calendar', /\b\d{4}\b/],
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
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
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
  await dialog.getByRole('button', { name: 'Create task' }).click();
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
  // New accounts start empty; load the opt-in sample data so there are completed tasks to aggregate.
  await page.goto('/app/settings');
  await page.getByRole('button', { name: 'Load Sample Data' }).click();
  const saved = page.waitForResponse((r) => r.url().endsWith('/api/data') && r.request().method() === 'POST' && r.ok());
  await page.getByRole('dialog').getByRole('button', { name: 'Load Sample Data' }).click();
  await saved;
  await page.goto('/app');
  await expect(page.getByRole('heading', { name: 'Daily progress' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Workload' })).toBeVisible();
  await expect(page.getByText(/tasks completed/)).toBeVisible();

  // The sample data has completed tasks, so the server returns non-empty aggregates.
  const res = await page.request.get(`/api/analytics?days=30&tz=${encodeURIComponent('Asia/Kolkata')}`);
  expect(res.ok()).toBe(true);
  const data = await res.json();
  expect(data.series).toHaveLength(60);
  expect(data.current.completed).toBeGreaterThan(0);
  expect((await page.request.get('/api/analytics?tz=Not/AZone')).status()).toBe(400);

  await page.goto('/app/insights');
  await expect(page.getByRole('heading', { name: 'Task activity' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Deadline breakdown' })).toBeVisible();
  await page.getByRole('radio', { name: '1 year' }).click();
  await expect(page).toHaveURL(/range=365/);
  // Long ranges default to weekly bars.
  await expect(page.getByRole('radio', { name: 'Weekly' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toHaveCount(0);
  expect(errors).toEqual([]);
});

async function addTask(page, title) {
  await page.getByRole('button', { name: 'Add task', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add task' });
  await dialog.getByLabel('Task').fill(title);
  await dialog.getByRole('button', { name: 'Create task' }).click();
}

test('edits made offline survive a reload and upload when back online', async ({ page, context }) => {
  const title = `Offline task ${Date.now()}`;
  await page.goto('/login');
  await signIn(page, `offline-${Date.now()}@example.com`);
  await page.goto('/app/tasks');
  await expect(page.getByRole('heading', { name: 'Tasks', level: 1 })).toBeVisible();
  await context.setOffline(true);
  await addTask(page, title);
  // The page itself comes from the dev server, so reload while online but keep the API unreachable.
  await context.setOffline(false);
  await page.route('**/api/data**', (route) => route.abort());
  await page.reload();
  await expect(page.getByRole('button', { name: title, exact: true })).toBeVisible();
  // Back online: the queued task is uploaded.
  await page.unroute('**/api/data**');
  const uploaded = page.waitForResponse((r) => r.url().endsWith('/api/data') && r.request().method() === 'POST' && (r.request().postData() ?? '').includes(title) && r.ok());
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await uploaded;
  const res = await page.request.get('/api/data');
  expect(JSON.stringify(await res.json())).toContain(title);
});

test('another device gets only the changes, and page loads need one request when nothing changed', async ({ browser }) => {
  const email = `devices-${Date.now()}@example.com`;
  const a = await (await browser.newContext()).newPage();
  const b = await (await browser.newContext()).newPage();
  for (const p of [a, b]) {
    await p.goto('/login');
    await signIn(p, email);
    await expect(p.getByRole('heading', { level: 1 })).toBeVisible();
  }
  // Settle: both devices have synced the new (empty) workspace.
  await b.waitForLoadState('networkidle');

  const title = `From device A ${Date.now()}`;
  const saved = a.waitForResponse((r) => r.url().endsWith('/api/data') && r.request().method() === 'POST' && (r.request().postData() ?? '').includes(title) && r.ok());
  await addTask(a, title);
  await saved;

  const calls = [];
  b.on('request', (r) => {
    if (new URL(r.url()).pathname.startsWith('/api/')) calls.push(`${r.method()} ${new URL(r.url()).pathname}${new URL(r.url()).search}`);
  });
  const delta = b.waitForResponse((r) => r.url().includes('/api/data?since='));
  await b.goto(`/app/tasks?q=${encodeURIComponent(title)}`);
  const body = await (await delta).json();
  expect(body.tasks.map((t) => t.title)).toContain(title);
  expect(body.tasks.length).toBeLessThan(5);
  await expect(b.getByRole('button', { name: title, exact: true })).toBeVisible();

  // Nothing changed since: another page load is a single "unchanged" check, with no /api/me and no full load.
  await b.waitForLoadState('networkidle');
  calls.length = 0;
  const check = b.waitForResponse((r) => r.url().includes('/api/data?since='));
  await b.goto('/app/calendar');
  expect((await (await check).json()).unchanged).toBe(true);
  await b.waitForLoadState('networkidle');
  expect(calls.filter((c) => c.includes('/api/data') || c.includes('/api/me'))).toEqual([expect.stringMatching(/^GET \/api\/data\?since=\d+$/)]);
});

test('mobile shows a floating Add task button in the bottom-right corner', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/login');
  await signIn(page, `mobile-fab-${Date.now()}@example.com`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

  const addButton = page.getByRole('button', { name: 'Add task', exact: true });
  await expect(addButton).toBeVisible();
  const box = await addButton.boundingBox();
  expect(box).not.toBeNull();
  // Positioned in the bottom-right corner of the 390x844 mobile viewport.
  expect(box.x + box.width).toBeGreaterThan(330);
  expect(box.y + box.height).toBeGreaterThan(760);

  await addButton.click();
  const dialog = page.getByRole('dialog', { name: 'Add task' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Task').fill('Mobile floating task');
  await dialog.getByRole('button', { name: 'Create task' }).click();
  await page.goto('/app/tasks?q=Mobile%20floating%20task');
  await expect(page.getByRole('button', { name: 'Mobile floating task', exact: true })).toBeVisible();
});

test('weekly calendar header, all-day row, and hour columns stay aligned', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/login');
  await signIn(page, `calendar-align-${Date.now()}@example.com`);
  await page.goto('/app/calendar?view=week');
  await expect(page.getByRole('heading', { name: /\d/, level: 1 })).toBeVisible();

  // Header and (when shown) all-day rows sit in a sticky block above the hours grid; every row has the gutter + 7 days.
  const hoursRow = page.locator('[data-day]').first().locator('..');
  const stickyRows = hoursRow.locator('xpath=preceding-sibling::div[1]').locator('> div');
  const boxes = (row) => row.locator('> div').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()));
  const hoursBoxes = await boxes(hoursRow);
  expect(hoursBoxes).toHaveLength(8);
  const rows = await stickyRows.count();
  expect(rows).toBeGreaterThanOrEqual(1);

  for (let r = 0; r < rows; r++) {
    const rowBoxes = await boxes(stickyRows.nth(r));
    expect(rowBoxes).toHaveLength(8);
    for (let i = 0; i < 8; i++) {
      expect(Math.abs(rowBoxes[i].x - hoursBoxes[i].x)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(rowBoxes[i].width - hoursBoxes[i].width)).toBeLessThanOrEqual(0.5);
    }
  }
});

test('a single time is a deadline; switching to start & end offers duration presets', async ({ page }) => {
  await page.goto('/login');
  await signIn(page, `duration-${Date.now()}@example.com`);
  await page.goto('/app/tasks');
  await page.getByRole('button', { name: 'Add task', exact: true }).click();

  const dialog = page.getByRole('dialog', { name: 'Add task' });
  await dialog.getByLabel('Task').fill('Design sync Friday 2pm');
  await dialog.getByRole('button', { name: 'Add details' }).click();

  const schedule = page.getByRole('radiogroup', { name: 'Schedule type' });
  await expect(schedule.getByRole('radio', { name: 'Deadline' })).toHaveAttribute('aria-checked', 'true');
  const due = await dialog.getByLabel('Due').inputValue();
  expect(due).toMatch(/T14:00$/);
  await expect(dialog.getByLabel('Start')).toHaveCount(0);

  await schedule.getByRole('radio', { name: 'Start & end' }).click();
  await expect(dialog.getByLabel('Start')).toHaveValue(due);
  const duration = dialog.getByLabel('Duration (min)');
  await expect(duration).toHaveValue('30');
  for (const preset of ['15 min', '30 min', '45 min']) await expect(dialog.getByRole('button', { name: preset })).toBeVisible();
  await dialog.getByRole('button', { name: '45 min' }).click();
  await expect(duration).toHaveValue('45');
  await expect(dialog.getByText('Ends 2:45', { exact: false })).toBeVisible();

  await dialog.getByRole('button', { name: 'Set end time' }).click();
  await expect(dialog.getByLabel('End')).toHaveValue(due.replace('T14:00', 'T14:45'));
  await dialog.getByRole('button', { name: 'Use duration' }).click();
  await duration.fill('90');

  const saved = page.waitForResponse((r) => r.url().endsWith('/api/data') && r.request().method() === 'POST' && r.ok());
  await dialog.getByRole('button', { name: 'Create task' }).click();
  await saved;
  const body = await (await page.request.get('/api/data')).json();
  const created = body.tasks.find((t) => t.title === 'Design sync');
  expect(created.dueAt - created.startAt).toBe(90 * 60_000);
});

test('switching a start & end task back to deadline keeps one time', async ({ page }) => {
  await page.goto('/login');
  await signIn(page, `deadline-${Date.now()}@example.com`);
  await page.goto('/app/tasks');
  await page.getByRole('button', { name: 'Add task', exact: true }).click();

  const dialog = page.getByRole('dialog', { name: 'Add task' });
  await dialog.getByLabel('Task').fill('Ship report Friday 10am');
  await dialog.getByRole('button', { name: 'Add details' }).click();
  const schedule = page.getByRole('radiogroup', { name: 'Schedule type' });
  await schedule.getByRole('radio', { name: 'Start & end' }).click();
  await schedule.getByRole('radio', { name: 'Deadline' }).click();
  await expect(dialog.getByLabel('Due')).toHaveValue(/T10:00$/);

  const saved = page.waitForResponse((r) => r.url().endsWith('/api/data') && r.request().method() === 'POST' && r.ok());
  await dialog.getByRole('button', { name: 'Create task' }).click();
  await saved;
  const body = await (await page.request.get('/api/data')).json();
  const created = body.tasks.find((t) => t.title === 'Ship report');
  expect(created.startAt).toBeNull();
  expect(new Date(created.dueAt).getHours()).toBe(10);
});

test('editing an all-day task can switch to start & end with duration presets', async ({ page }) => {
  await page.goto('/login');
  await signIn(page, `edit-duration-${Date.now()}@example.com`);
  await page.goto('/app/tasks');
  await page.getByRole('button', { name: 'Add task', exact: true }).click();
  const quick = page.getByRole('dialog', { name: 'Add task' });
  await quick.getByLabel('Task').fill('Plan offsite tomorrow');
  const created = page.waitForResponse((r) => r.url().endsWith('/api/data') && r.request().method() === 'POST' && r.ok());
  await quick.getByRole('button', { name: 'Create task' }).click();
  await created;

  await page.getByText('Plan offsite').first().click();
  const dialog = page.getByRole('dialog', { name: 'Edit task' });
  await expect(dialog.getByRole('radio', { name: 'Deadline' })).toHaveAttribute('aria-checked', 'true');
  await dialog.getByRole('radio', { name: 'Start & end' }).click();

  await expect(dialog.getByLabel('All day')).not.toBeChecked();
  await expect(dialog.getByLabel('Start')).toHaveValue(/T09:00$/);
  for (const preset of ['15 min', '30 min', '45 min']) await expect(dialog.getByRole('button', { name: preset })).toBeVisible();
  await dialog.getByRole('button', { name: '15 min' }).click();

  const saved = page.waitForResponse((r) => r.url().endsWith('/api/data') && r.request().method() === 'POST' && r.ok());
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await saved;
  const body = await (await page.request.get('/api/data')).json();
  const task = body.tasks.find((t) => t.title === 'Plan offsite');
  expect(task.allDay).toBe(false);
  expect(task.dueAt - task.startAt).toBe(15 * 60_000);
});

test('date presets set today, tomorrow or a picked date and keep the time', async ({ page }) => {
  await page.goto('/login');
  await signIn(page, `date-presets-${Date.now()}@example.com`);
  await page.goto('/app/tasks');
  await page.getByRole('button', { name: 'Add task', exact: true }).click();
  const quick = page.getByRole('dialog', { name: 'Add task' });
  await quick.getByLabel('Task').fill('Call vendor');
  await quick.getByRole('button', { name: 'Add details' }).click();

  const dialog = page.getByRole('dialog', { name: 'Add task' });
  const pad = (n) => String(n).padStart(2, '0');
  const key = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const today = new Date();
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);

  // No time yet: a deadline becomes all-day on that date.
  await dialog.getByRole('button', { name: 'Today' }).click();
  await expect(dialog.getByRole('button', { name: 'Today' })).toHaveAttribute('aria-pressed', 'true');
  await expect(dialog.getByLabel('All day')).toBeChecked();
  await expect(dialog.getByLabel('Due')).toHaveValue(key(today));

  // A timed deadline keeps its time when the day changes.
  await dialog.getByLabel('All day').uncheck();
  await dialog.getByLabel('Due').fill(`${key(today)}T16:30`);
  await dialog.getByLabel('Due').dispatchEvent('change');
  await dialog.getByRole('button', { name: 'Tomorrow' }).click();
  await expect(dialog.getByLabel('Due')).toHaveValue(`${key(tomorrow)}T16:30`);

  // Start & end keeps the duration when the day changes.
  await dialog.getByRole('radio', { name: 'Start & end' }).click();
  await dialog.getByRole('button', { name: '45 min' }).click();
  await dialog.getByRole('button', { name: 'Today' }).click();
  await expect(dialog.getByLabel('Start')).toHaveValue(`${key(today)}T16:30`);
  await expect(dialog.getByLabel('Duration (min)')).toHaveValue('45');

  await expect(dialog.getByRole('button', { name: 'Pick a date' })).toBeVisible();
  const later = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 5);
  await dialog.locator('input[type="date"][aria-hidden="true"]').fill(key(later));
  await expect(dialog.getByLabel('Start')).toHaveValue(`${key(later)}T16:30`);
  // The chip shows the picked date (locale order varies, so match the day number).
  await expect(dialog.getByRole('button', { name: new RegExp(`\\b${later.getDate()}\\b`), pressed: true })).toBeVisible();
});

test('time presets set the due time or the start time and keep the duration', async ({ page }) => {
  await page.goto('/login');
  await signIn(page, `time-presets-${Date.now()}@example.com`);
  await page.goto('/app/tasks');
  await page.getByRole('button', { name: 'Add task', exact: true }).click();
  const quick = page.getByRole('dialog', { name: 'Add task' });
  await quick.getByLabel('Task').fill('Pay rent');
  await quick.getByRole('button', { name: 'Add details' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add task' });

  // Times appear once there is a date.
  await expect(dialog.getByRole('button', { name: 'Pick a time' })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Tomorrow' }).click();
  await expect(dialog.getByLabel('All day')).toBeChecked();
  await dialog.getByRole('button', { name: /^3\s?PM$/ }).click();
  await expect(dialog.getByLabel('All day')).not.toBeChecked();
  await expect(dialog.getByLabel('Due')).toHaveValue(/T15:00$/);

  await dialog.getByRole('radio', { name: 'Start & end' }).click();
  await dialog.getByRole('button', { name: '45 min' }).click();
  await dialog.getByRole('button', { name: /^9\s?AM$/ }).click();
  await expect(dialog.getByLabel('Start')).toHaveValue(/T09:00$/);
  await expect(dialog.getByLabel('Duration (min)')).toHaveValue('45');

  await dialog.locator('input[type="time"][aria-hidden="true"]').fill('10:15');
  await expect(dialog.getByLabel('Start')).toHaveValue(/T10:15$/);
  await expect(dialog.getByRole('button', { name: /10:15/, pressed: true })).toBeVisible();

  const saved = page.waitForResponse((r) => r.url().endsWith('/api/data') && r.request().method() === 'POST' && r.ok());
  await dialog.getByRole('button', { name: 'Create task' }).click();
  await saved;
  const body = await (await page.request.get('/api/data')).json();
  const task = body.tasks.find((x) => x.title === 'Pay rent');
  expect(new Date(task.startAt).getHours()).toBe(10);
  expect(task.dueAt - task.startAt).toBe(45 * 60_000);
});
