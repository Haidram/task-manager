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

test('insights computes the cards from task data', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 1100 });
  await signIn(page, `insights-${Date.now()}@example.com`);
  // Task history (reschedules) is recorded once the app has saved the new workspace.
  await expect.poll(async () => (await (await page.request.get('/api/data')).json()).state != null).toBe(true);
  const tasks = figmaWeek();
  const origin = new URL(page.url()).origin;
  const save = async (upserts) => {
    const res = await page.request.post('/api/data', { data: { upserts }, headers: { origin } });
    expect(res.ok(), await res.text()).toBe(true);
  };
  await save(tasks);
  // Three reschedules across two tasks.
  const [a, b] = tasks.filter((t) => t.status !== 'done' && !t.dueAt);
  await save([{ ...a, dueAt: Date.now() + 48 * HOUR, updatedAt: Date.now() + 1 }, { ...b, dueAt: Date.now() + 48 * HOUR, updatedAt: Date.now() + 1 }]);
  await save([{ ...a, dueAt: Date.now() + 72 * HOUR, updatedAt: Date.now() + 2 }]);

  await page.goto('/app/insights');
  await expect(page.getByRole('heading', { name: 'Insights', level: 1 })).toBeVisible();
  const card = (name) => page.locator('section').filter({ has: page.getByRole('heading', { name, exact: true }) });
  await expect(card('Created')).toContainText('15');
  await expect(card('Created')).toContainText('New tasks this week');
  await expect(card('Completed')).toContainText('12');
  await expect(card('Completed')).toContainText('3 more than last week');
  await expect(card('Due tasks completed')).toContainText('90%');
  await expect(card('Due tasks completed')).toContainText('9 of 10 due tasks finished');
  await expect(card('On time')).toContainText('7 of 10 finished by deadline');
  await expect(card('Deadline breakdown')).toContainText('10 deadlines passed this week');
  await expect(page.getByText('Across 2 tasks')).toBeVisible();
  await expect(page.getByRole('link', { name: /Review overdue task/ })).toHaveAttribute('href', '/app/tasks?due=overdue');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/insights-7d.png`, fullPage: true });

  // Changing the range recalculates and is kept in the URL.
  await page.getByRole('radio', { name: '30 days' }).click();
  await expect(page).toHaveURL(/range=30/);
  await expect(card('Completed')).toContainText('21');
  await expect(card('Created')).toContainText('New tasks in the last 30 days');

  // Tooltip on hover.
  await page.getByRole('radio', { name: '7 days' }).click();
  const plot = page.getByRole('img', { name: /Bar chart of tasks created and completed/ });
  const box = await plot.boundingBox();
  await page.mouse.move(box.x + box.width * (3.5 / 7), box.y + box.height - 10);
  await expect(page.getByText(/^Created\s*4$/)).toBeVisible();
  if (SHOTS) {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.screenshot({ path: `${SHOTS}/insights-hover.png` });
    await page.setViewportSize({ width: 390, height: 900 });
    await page.screenshot({ path: `${SHOTS}/insights-mobile.png`, fullPage: true });
  }
});

test('a new account sees the empty state', async ({ page }) => {
  await signIn(page, `insights-empty-${Date.now()}@example.com`);
  await page.goto('/app/insights');
  await expect(page.getByText('No insights yet')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add Task', exact: true })).toBeVisible();
});
