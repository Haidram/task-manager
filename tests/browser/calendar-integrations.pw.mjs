import { expect, test } from '@playwright/test';

test.use({ timezoneId: 'Asia/Kolkata', viewport: { width: 1440, height: 1000 } });
async function setup(page, multi = false) {
  await page.goto('/login');
  const response = await page.request.post('/api/auth/dev-login', {
    data: { name: 'Calendar Tester', email: `calendar-${Date.now()}@example.com` },
    headers: { origin: new URL(page.url()).origin },
  });
  const { user } = await response.json();
  const accounts = (multi ? ['google', 'google', 'microsoft', 'microsoft'] : ['google', 'microsoft']).map((provider, i) => ({
    id: `a${i}`,
    provider,
    email: `${provider}${i}${multi ? '-long-address'.repeat(4) : ''}@example.com`,
    calendarEnabled: true,
    calendarAuthorized: true,
    emailEnabled: true,
    filterMode: 'starred',
    filterValue: '',
    lastSyncAt: null,
    lastError: null,
    createdAt: 1,
  }));
  await page
    .context()
    .route('**/api/integrations', (route) => route.fulfill({ json: { user, accounts, available: { google: true, microsoft: true } } }));
  let calls = 0;
  await page.context().route('**/api/calendar?*', (route) => {
    calls++;
    const account = accounts.find((a) => a.id === new URL(route.request().url()).searchParams.get('account'));
    return route.fulfill({
      json: {
        userId: user.id,
        partial: false,
        calendars: [
          ...(multi ? [{ id: 'empty', name: 'Family and birthdays '.repeat(5), events: [] }] : []),
          {
            id: 'main',
            name: 'Main',
            events: [
              {
                accountId: account.id,
                provider: account.provider,
                calendarId: 'main',
                id: 'series_occurrence_1',
                title: `${account.provider} review`,
                description: '<img src=x onerror=alert(1)> Notes',
                start: '2027-01-04T04:30:00Z',
                end: '2027-01-04T05:30:00Z',
                allDay: false,
                timeZone: 'UTC',
              },
            ],
          },
        ],
      },
    });
  });
  await page.goto('/app/calendar?view=day&date=2027-01-04');
  await expect(page.getByRole('status').filter({ hasText: 'Last synchronized' })).toBeVisible();
  return { user, calls: () => calls };
}

test('multiple providers, cache hit, source filter, task prefill and linked indicator', async ({ page }) => {
  const data = await setup(page);
  expect(data.calls()).toBe(2);
  await page.reload();
  await expect(page.getByRole('status').filter({ hasText: 'Last synchronized' })).toBeVisible();
  expect(data.calls()).toBe(2);
  await page.getByRole('button', { name: /^Calendars/ }).click();
  await page.getByRole('checkbox', { name: 'Google Calendar', exact: true }).uncheck();
  await expect(page.locator('[data-block]').filter({ hasText: 'google review' })).toHaveCount(0);
  await page.getByRole('checkbox', { name: 'Google Calendar', exact: true }).check();
  await page.keyboard.press('Escape');
  await page.locator('[data-block]').filter({ hasText: 'google review' }).click();
  const event = page.getByRole('dialog', { name: 'google review' });
  await expect(event.getByText('<img src=x onerror=alert(1)> Notes')).toBeVisible();
  await expect(event.locator('img')).toHaveCount(0);
  await event.getByRole('button', { name: 'Create Task' }).click();
  const form = page.getByRole('dialog', { name: 'Add task' });
  await expect(form.getByLabel(/^Title/)).toHaveValue('google review');
  await form.getByLabel(/^Title/).fill('Independent task');
  await form.getByRole('button', { name: 'Create task', exact: true }).click();
  await expect(form).toBeHidden();
  await expect(page.locator('[data-block]').filter({ hasText: 'google review' })).toContainText('Linked task');
  await page.locator('[data-block]').filter({ hasText: 'google review' }).click();
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Linked task' })).toBeVisible();
  const saved = await page.request.get('/api/data');
  // Wait for the existing task outbox, rather than introducing a new calendar-specific task API.
  await expect
    .poll(async () =>
      (await (await page.request.get('/api/data')).json()).tasks.some((t) => t.title === 'Independent task' && t.source?.startsWith('calendar:')),
    )
    .toBe(true);
  expect(saved.status()).toBe(200);
});

test('stale cache survives API failure; logout invalidates another tab', async ({ page, context }) => {
  await setup(page);
  await page.evaluate(() => {
    for (const key of Object.keys(localStorage).filter((k) => k.startsWith('tm:calendar:v1:'))) {
      const value = JSON.parse(localStorage.getItem(key));
      value.at -= 16 * 60 * 1000;
      localStorage.setItem(key, JSON.stringify(value));
    }
  });
  await context.unroute('**/api/calendar?*');
  await context.route('**/api/calendar?*', (route) => route.fulfill({ status: 502, json: { error: 'Provider unavailable' } }));
  await page.reload();
  await expect(page.getByText('Showing stale calendar data.')).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: 'Provider unavailable' }).first()).toBeVisible();
  await page.getByRole('button', { name: /^Calendars/ }).click();
  await expect(page.getByRole('link', { name: 'Reconnect calendar' }).first()).toHaveAttribute('href', /purpose=calendar&account=a0/);
  await page.keyboard.press('Escape');
  const second = await context.newPage();
  await second.goto('/app/calendar?view=day&date=2027-01-04');
  await expect(second.locator('[data-block]').filter({ hasText: 'google review' })).toBeVisible();
  await page.goto('/login');
  await expect.poll(() => second.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('tm:calendar:v1:')).length)).toBe(0);
  await expect(second.locator('[data-block]').filter({ hasText: 'google review' })).toHaveCount(0);
});

test('mobile events keep source labels and open the existing task form without overflow', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await setup(page);
  await page.getByRole('button', { name: /google review/ }).click();
  await page.getByRole('dialog', { name: 'google review' }).getByRole('button', { name: 'Create Task' }).click();
  await expect(page.getByRole('dialog', { name: 'Add task' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('calendar visibility is scoped to each account and survives reload without sync', async ({ page }) => {
  const data = await setup(page, true);
  await page.goto('/app/calendar?view=month&date=2027-01-04');
  const trigger = page.getByRole('button', { name: /^Calendars/ });
  await expect(trigger).toContainText('8');
  const calls = data.calls();
  await trigger.click();
  const panel = page.getByRole('dialog', { name: 'Calendar visibility' });
  await panel.getByRole('checkbox', { name: 'Main' }).first().uncheck();
  await expect(trigger).toContainText('7');
  await expect(panel.getByRole('checkbox', { name: 'Google Calendar' })).toHaveJSProperty('indeterminate', true);
  await panel.getByRole('button', { name: 'Customize Main' }).nth(1).click();
  await panel.getByLabel('Display label').fill('Studio');
  await panel.getByLabel('Calendar color').fill('#ee5555');
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await page.reload();
  await expect(trigger).toContainText('7');
  await trigger.click();
  await expect(panel.getByRole('checkbox', { name: 'Studio' })).toBeChecked();
  await expect(panel.getByRole('checkbox', { name: 'Main' }).first()).not.toBeChecked();
  await panel.getByRole('button', { name: 'Only' }).nth(3).click();
  await expect(trigger).toContainText('1');
  await panel.getByRole('button', { name: 'Show all' }).click();
  await page.mouse.click(2, 2);
  await expect(panel).toBeHidden();
  await page.locator('[data-more-trigger]').first().click();
  await expect(page.locator('.cal-drawer')).toContainText('4 events');
  await expect(page.locator('.cal-drawer').getByText('Create task')).toHaveCount(4);
  await page.keyboard.press('Escape');
  expect(data.calls()).toBe(calls);
  for (const width of [320, 390, 768, 1366, 1920]) {
    await page.setViewportSize({ width, height: width < 768 ? 740 : 900 });
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
      await trigger.click();
      await expect(panel).toBeVisible();
      await expect
        .poll(async () =>
          panel.evaluate((el) => {
            const r = el.getBoundingClientRect();
            return r.left >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 && r.top >= 0;
          }),
        )
        .toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (process.env.CALENDAR_SHOTS) await page.screenshot({ path: `${process.env.CALENDAR_SHOTS}/cal-${width}-${theme}.png` });
      await page.keyboard.press('Escape');
      await expect(panel).toBeHidden();
    }
  }
});

test('duplicate colors and missing categories stay independent in a six-row month', async ({ page }) => {
  await setup(page);
  const origin = new URL(page.url()).origin;
  await expect.poll(async () => (await (await page.request.get('/api/data')).json()).state != null).toBe(true);
  const { state } = await (await page.request.get('/api/data')).json();
  state.categories = [
    { id: 'alpha', name: 'Creative studio', color: 'blue' },
    { id: 'beta', name: 'Client work', color: 'blue' },
  ];
  const dueAt = Date.parse('2025-03-03T04:00:00Z');
  const upserts = ['alpha', 'beta', null, 'deleted'].map((categoryId, i) => ({
    id: `task${i}`,
    seq: i + 1,
    title: i === 0 ? 'Review the new typography and accessibility notes '.repeat(4) : `Draft ${i}`,
    description: 'Meeting notes for the team',
    status: i === 1 ? 'done' : 'todo',
    priority: 'medium',
    type: 'one_time',
    categoryId,
    assigneeId: 'me',
    creatorId: 'me',
    startAt: null,
    dueAt,
    allDay: false,
    reminderMinutes: null,
    recurrence: null,
    dependsOn: [],
    subtasks: [],
    plannedFor: null,
    estimateMin: null,
    position: i,
    createdAt: dueAt - 10000,
    updatedAt: Date.now(),
    completedAt: i === 1 ? dueAt : null,
    deletedAt: null,
    completions: [],
    source: null,
  }));
  const response = await page.request.post('/api/data', { data: { state, upserts }, headers: { origin } });
  expect(response.ok(), await response.text()).toBe(true);
  await page.goto('/app/calendar?view=month&date=2025-03-03');
  await page.locator('[data-more-trigger="2025-03-03"]').click();
  const drawer = page.locator('.cal-drawer');
  await expect(drawer.getByText('Uncategorised')).toHaveCount(2);
  await expect(drawer.getByTitle('Overdue')).toHaveCount(3);
  await expect(drawer.getByRole('checkbox', { name: 'Reopen Draft 1' })).toBeChecked();
  await drawer.getByRole('checkbox', { name: /Complete Review/ }).click();
  await expect(drawer.getByRole('checkbox', { name: /Reopen Review/ })).toBeChecked();
  if (process.env.CALENDAR_SHOTS) await page.screenshot({ path: `${process.env.CALENDAR_SHOTS}/cal-drawer.png` });
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /^Calendars/ }).click();
  await page.getByRole('button', { name: /collapse Categories/ }).click();
  await page.getByRole('checkbox', { name: 'Creative studio' }).uncheck();
  await page.keyboard.press('Escape');
  await page.locator('[data-more-trigger="2025-03-03"]').click();
  await expect(drawer.getByText('Creative studio')).toHaveCount(0);
  await expect(drawer.getByText('Client work')).toBeVisible();
  await drawer.getByRole('button', { name: 'Add task' }).click();
  await expect(page.getByRole('dialog', { name: 'Add task' })).toBeVisible();
});
