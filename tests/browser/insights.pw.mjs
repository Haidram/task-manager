import { expect, test } from '@playwright/test';

const HOUR = 3600_000;
const SHOTS = process.env.INSIGHTS_SHOTS;

async function signIn(page, email) {
  await page.goto('/login');
  await page.locator('[data-ready="true"]').waitFor();
  await page.getByLabel('Name').fill('Ada Lovelace');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL(/\/app/);
}

let seq = 0;
function task(over) {
  seq++;
  return {
    id: `ins${Date.now().toString(36)}${seq}`,
    seq,
    title: `Task ${seq}`,
    description: '',
    status: 'todo',
    priority: 'medium',
    type: 'one_time',
    categoryId: null,
    assigneeId: 'me',
    creatorId: 'me',
    startAt: null,
    dueAt: null,
    allDay: false,
    reminderMinutes: null,
    recurrence: null,
    dependsOn: [],
    subtasks: [],
    plannedFor: null,
    estimateMin: null,
    position: seq,
    updatedAt: Date.now(),
    completedAt: null,
    deletedAt: null,
    completions: [],
    source: null,
    ...over,
  };
}

/** A week shaped like the Figma frame: 15 created, 12 completed (9 the week before), 10 deadlines (7 on time, 2 late, 1 overdue). */
function figmaWeek() {
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  const at = (daysAgo, h) => midnight.getTime() - daysAgo * 24 * HOUR + h * HOUR;
  const created = [2, 1, 1, 4, 3, 2, 2];
  const completed = [1, 1, 0, 3, 2, 3, 2];
  const tasks = [];
  created.forEach((n, i) => {
    const daysAgo = 6 - i;
    for (let k = 0; k < Math.max(n, completed[i]); k++) {
      const done = k < completed[i];
      // More completions than new tasks that day (Wed 16): the extra one was created the week before.
      const createdAt = k < n ? at(daysAgo, 8 + k * 0.25) : at(10, 9);
      tasks.push(task({ createdAt, status: done ? 'done' : 'todo', completedAt: done ? at(daysAgo, 11) : null, _daysAgo: daysAgo }));
    }
  });
  // Deadlines on tasks done before today: 7 met, 2 missed; plus one open task overdue since yesterday.
  const past = tasks.filter((t) => t.status === 'done' && t._daysAgo > 0);
  past.slice(0, 7).forEach((t) => {
    t.dueAt = t.completedAt + HOUR;
  });
  past.slice(7, 9).forEach((t) => {
    t.dueAt = t.completedAt - 2 * HOUR;
  });
  const open = tasks.find((t) => t.status !== 'done');
  open.dueAt = at(1, 9);
  for (let k = 0; k < 9; k++) tasks.push(task({ createdAt: at(10, 9), status: 'done', completedAt: at(9, 12) }));
  return tasks.map(({ _daysAgo, ...t }) => t);
}

async function seedWorkspace(page) {
  // Task history (reschedules) is recorded once the app has saved the new workspace.
  await expect.poll(async () => (await (await page.request.get('/api/data')).json()).state != null).toBe(true);
  const origin = new URL(page.url()).origin;
  return async (upserts) => {
    const res = await page.request.post('/api/data', { data: { upserts }, headers: { origin } });
    expect(res.ok(), await res.text()).toBe(true);
  };
}

const card = (page, name) => page.locator('section').filter({ has: page.getByRole('heading', { name, exact: true }) });

test('insights computes the dashboard from task data', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewportSize({ width: 1366, height: 1100 });
  await signIn(page, `insights-${Date.now()}@example.com`);
  const save = await seedWorkspace(page);
  const tasks = figmaWeek();
  await save(tasks);
  // Three due-date changes across two tasks; only a's second move has both dates, and it's later (postponed).
  const [a, b] = tasks.filter((t) => t.status !== 'done' && !t.dueAt);
  await save([{ ...a, title: 'Send resume', dueAt: Date.now() + 48 * HOUR, updatedAt: Date.now() + 1 }, { ...b, dueAt: Date.now() + 48 * HOUR, updatedAt: Date.now() + 1 }]);
  await save([{ ...a, title: 'Send resume', dueAt: Date.now() + 72 * HOUR, updatedAt: Date.now() + 2 }]);

  await page.goto('/app/insights');
  await expect(page.getByRole('heading', { name: 'Insights', level: 1 })).toBeVisible();

  // Summary leads with what's overdue now.
  const summary = page.getByRole('region', { name: 'Summary' });
  await expect(summary).toContainText('1 task is overdue');
  await expect(summary).toContainText('You made 3 schedule changes across 2 tasks.');
  await expect(summary.getByRole('link', { name: /Review 1 overdue task/ })).toHaveAttribute('href', '/app/tasks?due=overdue');

  // KPI cards with comparisons and definitions.
  await expect(card(page, 'Tasks completed')).toContainText('12');
  await expect(card(page, 'Tasks completed')).toContainText('3 vs. previous 7 days');
  await expect(card(page, 'Tasks completed').getByRole('link')).toHaveAttribute('href', '/app/tasks?status=done');
  await expect(card(page, 'Due tasks finished')).toContainText('90%');
  await expect(card(page, 'Due tasks finished')).toContainText('9 of 10 due tasks');
  await expect(card(page, 'On-time completion')).toContainText('70%');
  await expect(card(page, 'On-time completion')).toContainText('7 of 10 met their deadline');
  await expect(card(page, 'Still overdue')).toContainText('1 of 10 passed deadlines');
  await page.getByRole('button', { name: 'About On-time completion' }).focus();
  await expect(page.getByRole('tooltip').filter({ hasText: 'finished by the deadline' })).toBeVisible();

  // Activity legend totals; deadline breakdown lists the contributing tasks.
  await expect(card(page, 'Task activity')).toContainText('Created 15');
  await expect(card(page, 'Task activity')).toContainText('Completed 12');
  const deadlines = card(page, 'Deadline breakdown');
  await expect(deadlines).toContainText('10 deadlines passed in the last 7 days');
  await card(page, 'Still overdue').getByRole('button').last().click();
  await expect(deadlines.getByRole('button', { name: /Still overdue/ })).toHaveAttribute('aria-expanded', 'true');
  await expect(deadlines.locator('#deadline-tasks li')).toHaveCount(1);
  await deadlines.getByRole('button', { name: /On time/ }).click();
  await expect(deadlines.locator('#deadline-tasks li')).toHaveCount(6);
  await expect(deadlines.getByRole('button', { name: 'Show all 7' })).toBeVisible();

  // Upcoming workload links each day to the calendar; schedule changes come from the history.
  const workload = card(page, 'Upcoming workload');
  await expect(workload.getByRole('link').first()).toHaveAttribute('href', /\/app\/calendar\?view=day&date=\d{4}-\d{2}-\d{2}/);
  const changes = card(page, 'Schedule changes');
  await expect(changes).toContainText('3 due-date changes across 2 tasks, 1 postponed');
  await expect(changes.getByRole('listitem').first()).toContainText('Send resume');
  await expect(changes.getByRole('listitem').first()).toContainText('2 changes · 1 postponed, 1 other');
  await expect(changes.getByRole('button', { name: 'Reschedule Send resume' })).toBeVisible();

  await expect(card(page, 'Completed by priority')).toContainText('Medium');
  await expect(card(page, 'Completion patterns')).toContainText('Current streak');
  await expect(page.getByRole('heading', { name: 'More insights as you go' })).toHaveCount(0);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/insights-7d.png`, fullPage: true });

  // Chart tooltip on hover.
  const plot = page.getByRole('img', { name: /Bar chart of tasks created and completed/ });
  const box = await plot.boundingBox();
  await page.mouse.move(box.x + box.width * (3.5 / 7), box.y + box.height - 10);
  await expect(page.getByText(/^Created\s*4$/)).toBeVisible();

  // Changing the range recalculates and is kept in the URL.
  await page.getByRole('radio', { name: '30 days' }).click();
  await expect(page).toHaveURL(/range=30/);
  await expect(card(page, 'Tasks completed')).toContainText('21');

  // Filters: no medium-only data means "nothing matches", with a reset.
  await page.getByRole('button', { name: /^Filters/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Insights filters' });
  await dialog.getByLabel('Priority').selectOption('high');
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/priority=high/);
  await expect(page.getByRole('list', { name: 'Active filters' })).toContainText('High priority');
  await expect(page.getByText('No tasks match these filters')).toBeVisible();
  await page.getByRole('button', { name: 'Reset Filters', exact: true }).click();
  await expect(page).not.toHaveURL(/priority=/);
  await expect(card(page, 'Tasks completed')).toContainText('12');

  // Custom range: the last three days.
  await page.getByRole('button', { name: 'Custom' }).click();
  const range = page.getByRole('dialog', { name: 'Custom date range' });
  const key = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const today = new Date();
  await range.getByLabel('From').fill(key(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 2)));
  await range.getByLabel('To').fill(key(today));
  await expect(range).toContainText('3 days');
  await range.getByRole('button', { name: 'Apply' }).click();
  await expect(page).toHaveURL(/range=custom&from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}/);
  await expect(card(page, 'Tasks completed')).toContainText('vs. previous 3 days');
  await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toHaveCount(0);

  if (SHOTS) {
    await page.goto('/app/insights');
    await expect(card(page, 'Tasks completed')).toContainText('12');
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.screenshot({ path: `${SHOTS}/insights-1366.png` });
    await page.setViewportSize({ width: 390, height: 900 });
    await page.screenshot({ path: `${SHOTS}/insights-mobile.png`, fullPage: true });
  }
  expect(errors).toEqual([]);
});

test('limited activity shows what exists and one note for the rest', async ({ page }) => {
  await signIn(page, `insights-limited-${Date.now()}@example.com`);
  const save = await seedWorkspace(page);
  await save([task({ createdAt: Date.now() - HOUR, title: 'Only task' })]);
  await page.goto('/app/insights');
  await expect(card(page, 'Task activity')).toContainText('Created 1');
  await expect(card(page, 'Due tasks finished')).toContainText('No deadlines passed yet');
  await expect(card(page, 'Due tasks finished')).toContainText('—');
  await expect(page.getByRole('heading', { name: 'Deadline breakdown' })).toHaveCount(0);
  const note = page.locator('section').filter({ has: page.getByRole('heading', { name: 'More insights as you go' }) });
  await expect(note).toContainText('Deadline outcomes appear');
  await expect(note).toContainText('Category, priority and weekday trends appear');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/insights-limited.png`, fullPage: true });
  await note.getByRole('button', { name: /Explore last 30 days/ }).click();
  await expect(page).toHaveURL(/range=30/);
});

test('a new account sees the onboarding without a request', async ({ page }) => {
  await signIn(page, `insights-empty-${Date.now()}@example.com`);
  const requests = [];
  page.on('request', (r) => r.url().includes('/api/analytics') && requests.push(r.url()));
  await page.goto('/app/insights');
  await expect(page.getByRole('heading', { name: 'Your insights start with your first task' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add Task', exact: true })).toBeVisible();
  expect(requests).toEqual([]);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/insights-empty.png`, fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('button', { name: 'Add Task', exact: true })).toHaveCount(0);
});

async function checkPhones(page, name) {
  await expect(page.getByText('Updating…', { exact: true })).toHaveCount(0);
  for (const width of [390, 430, 360, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.locator('.phone-insights')).toBeVisible();
    await expect(page.locator('[data-mobile-actions]')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    if (SHOTS) {
      const options = { style: 'astro-dev-toolbar { display: none !important; }', animations: 'disabled' };
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ ...options, path: `${SHOTS}/${name}-${width}.png`, fullPage: name === 'expanded' });
      if (name === 'active') {
        await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        await page.screenshot({ ...options, path: `${SHOTS}/patterns-${width}.png` });
        await page.evaluate(() => window.scrollTo(0, 0));
      }
    }
  }
}

test('mobile insights distinguishes failed, missing and zero figures', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, `insights-phone-low-${Date.now()}@example.com`);
  const save = await seedWorkspace(page);
  await save([task({ createdAt: Date.now() - HOUR })]);
  await page.route('**/api/analytics?*', route => route.fulfill({ status: 503, json: { error: 'Unavailable' } }), { times: 1 });
  await page.goto('/app/insights');
  await expect(page.getByText('Insights couldn’t load')).toBeVisible();
  await expect(page.locator('.insight-metrics')).toHaveCount(0);
  await page.getByRole('button', { name: 'Try Again' }).click();
  await expect(page.locator('.insight-metrics strong')).toHaveText(['0', '0', '—', '—']);
  await expect(page.locator('.insight-bars')).toHaveCount(0);
  await expect(page.getByText('No schedule changes recorded in this period.')).toBeVisible();
  await checkPhones(page, 'limited');
  await page.getByRole('button', { name: /Explore last 30 days/ }).click();
  await expect(page).toHaveURL(/range=30/);
  await save([task({ createdAt: Date.now() - 48 * HOUR, dueAt: Date.now() - HOUR })]);
  await page.goto('/app/insights');
  await expect(page.locator('.insight-metrics strong')).toHaveText(['0', '1', '0%', '0%']);
  await expect(page.getByRole('link', { name: /Review overdue/ })).toHaveAttribute('href', '/app/tasks?due=overdue');
  await checkPhones(page, 'overdue');
});

test('mobile activity, drill-downs and upcoming days share the filtered dashboard', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await signIn(page, `insights-phone-${Date.now()}@example.com`);
  const save = await seedWorkspace(page);
  const tasks = figmaWeek();
  await save(tasks);
  const open = tasks.find(t => t.status !== 'done' && !t.dueAt);
  await save([{ ...open, dueAt: Date.now() + 48 * HOUR, updatedAt: Date.now() + 1 }]);
  await save([{ ...open, dueAt: Date.now() + 72 * HOUR, updatedAt: Date.now() + 2 }]);
  const requests = [];
  page.on('request', r => r.url().includes('/api/analytics') && requests.push(r.url()));
  await page.goto('/app/insights');
  await expect(page.locator('.insight-metrics strong')).toHaveText(['12', '1', '90%', '70%']);
  await expect(page.getByText('3 more tasks finished')).toBeVisible();
  await expect(page.locator('#schedule-changes')).toContainText('1 postponed, 1 other');
  await checkPhones(page, 'active');
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await checkPhones(page, 'light');
  await page.addStyleTag({ content: 'astro-dev-toolbar { display: none !important; }' });
  await page.locator('#schedule-changes summary').click();
  await expect(page.getByRole('button', { name: /^Reschedule / })).toBeVisible();
  await page.locator('#schedule-changes summary').click();
  await page.getByRole('button', { name: /Table/ }).click();
  const rows = page.locator('.insight-activity tbody tr');
  await expect(rows).toHaveCount(7);
  const group = page.getByRole('button', { name: /Group by/ });
  await group.click();
  const grouping = page.getByRole('dialog', { name: 'Group by' });
  await expect(grouping.getByRole('button', { name: 'Daily' })).toHaveAttribute('aria-pressed', 'true');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/group-by.png`, animations: 'disabled' });
  await grouping.getByRole('button', { name: 'Weekly' }).click();
  await expect(group).toHaveText(/Weekly/);
  await expect(rows).not.toHaveCount(7);
  await expect(page.locator('.insight-activity p')).toHaveText('15 created 12 completed');
  await group.click();
  await grouping.getByRole('button', { name: 'Daily' }).click();
  await expect(rows).toHaveCount(7);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/table.png`, animations: 'disabled' });
  for (const [i, n] of [15, 12].entries()) {
    expect((await rows.locator(`td:nth-child(${i + 2})`).allTextContents()).reduce((sum, x) => sum + Number(x), 0)).toBe(n);
  }
  await page.getByRole('button', { name: /Chart/ }).click();
  await page.getByRole('button', { name: /Still overdue/ }).click();
  await expect(page.locator('#deadline-tasks li')).toHaveCount(1);
  await page.getByText('Category and priority').click();
  await expect(page.getByRole('heading', { name: 'Completed by priority' })).toBeVisible();
  await page.getByText('Streaks and recurring tasks').click();
  await expect(page.getByText('Current streak')).toBeVisible();
  await expect(page.getByText('No recurring activity recorded.')).toBeVisible();
  await checkPhones(page, 'expanded');
  const links = page.locator('.insight-workload a');
  await expect(links).toHaveCount(7);
  const dates = () => links.evaluateAll(nodes => nodes.map(a => a.href));
  const upcoming = await dates();
  expect(requests).toHaveLength(1);
  const range = page.locator('.insight-controls button').first();
  await range.click();
  await expect(page.getByRole('button', { name: '7 days', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(range).toBeFocused();
  await range.click();
  await page.getByRole('button', { name: '30 days' }).click();
  await expect(page).toHaveURL(/range=30/);
  await expect(page.locator('.insight-metrics strong').first()).toHaveText('21');
  expect(await dates()).toEqual(upcoming);
  await range.click();
  const custom = page.getByRole('dialog', { name: 'Time range' });
  const yesterday = await page.evaluate(() => {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
  });
  await custom.getByLabel('From').fill(yesterday);
  await custom.getByLabel('To', { exact: true }).fill(yesterday);
  await custom.getByRole('button', { name: 'Apply' }).click();
  await expect(page.locator('.insight-metrics strong').first()).toHaveText('3');
  await expect(page.locator('.insight-bars > div')).toHaveCount(1);
  expect(await dates()).toEqual(upcoming);
  await page.getByRole('button', { name: /^Filters/ }).click();
  const filters = page.getByRole('dialog', { name: 'Insights filters' });
  await expect(filters.getByLabel('Category')).toHaveText('All categories');
  await expect(filters.getByLabel('Assignee')).toHaveText('Anyone');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/filters.png`, animations: 'disabled' });
  await filters.getByLabel('Priority').click();
  const priority = page.getByRole('dialog', { name: 'Priority' });
  await expect(priority.getByRole('button', { name: 'All priorities' })).toBeFocused();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/priority.png`, animations: 'disabled' });
  await page.keyboard.press('Escape');
  await expect(filters.getByLabel('Priority')).toBeFocused();
  await filters.getByLabel('Priority').click();
  await priority.getByRole('button', { name: 'High', exact: true }).click();
  await expect(filters.getByLabel('Priority')).toHaveText('High');
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(page.getByText('No tasks match these filters')).toBeVisible();
  await page.getByRole('button', { name: 'Reset Filters', exact: true }).click();
  await page.setViewportSize({ width: 768, height: 900 });
  await expect(card(page, 'Tasks completed')).toContainText('12');
});
