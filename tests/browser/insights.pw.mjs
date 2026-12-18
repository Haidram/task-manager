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
});
