import { expect, test } from '@playwright/test';

// Mobile UI v4: Calendar month (07), week (08) and day (09) on phones.
const PHONE = { width: 390, height: 844 };
const NARROW = { width: 320, height: 640 };
const SHOTS = process.env.MOBILE_SHOTS; // Optional folder for visual-comparison screenshots.

test.use({ locale: 'en-US' });

async function signIn(page, prefix) {
  await page.setViewportSize(PHONE);
  // Hide Astro dev toolbar if the reused dev server was started without PLAYWRIGHT=1.
  await page.addInitScript(() => {
    const s = document.createElement('style');
    s.textContent = 'astro-dev-toolbar{display:none!important}';
    document.addEventListener('DOMContentLoaded', () => document.head.appendChild(s), { once: true });
  });
  // Thursday, December 17, 2026 at 9 AM local time, like the reference frames.
  await page.clock.setFixedTime(new Date(2026, 11, 17, 9, 0));
  await page.goto('/login');
  await page.locator('[data-ready="true"]').waitFor();
  await page.getByLabel('Name').fill('Ada Lovelace');
  await page.getByLabel('Email').fill(`${prefix}-${Date.now()}@example.com`);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL(/\/app/);
}

async function noHorizontalOverflow(page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

async function shot(page, name) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

const dayHeading = (page) => page.locator('#m-cal-day');
const agenda = (page) => page.locator('[data-agenda] > li');

async function scheduleFromFreeSlot(page, title) {
  await page.locator('[data-free-slot]').getByRole('button', { name: 'Schedule a task' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add task' });
  await dialog.getByLabel('Title').fill(title);
  await dialog.getByRole('button', { name: /Next/ }).click();
  await dialog.getByRole('button', { name: 'Create task' }).click();
  await expect(dialog).toBeHidden();
}

test('day: event count, total time, free slot and scheduling into it (frame 09)', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await signIn(page, 'm-cal-day');
  await page.goto('/app/calendar?view=day&date=2026-12-17');

  await expect(page.getByRole('radio', { name: 'Day' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('heading', { level: 2 })).toHaveText('Thu, Dec 17');
  // Empty day: no events, the whole remaining working day is free.
  await expect(dayHeading(page)).toHaveText('No events');
  await expect(page.locator('[data-free-slot]')).toContainText('Free from 9 AM to 6 PM');
  // Day schedules from its slot: no floating + and no Add task row.
  await expect(page.locator('[data-mobile-actions]')).toHaveCount(0);
  await expect(page.locator('[data-home-fab]')).toHaveCount(0);

  // The slot prefills start and end; the block lands in the agenda and the next free slot moves on.
  await scheduleFromFreeSlot(page, 'Client proposal');
  await expect(agenda(page)).toHaveCount(1);
  await expect(agenda(page).first()).toContainText('9:00');
  await expect(agenda(page).first()).toContainText('1 hr');
  await expect(dayHeading(page)).toHaveText('1 event · 1 hour');
  await expect(page.locator('[data-free-slot]')).toContainText('Free from 10 AM to 6 PM');

  await scheduleFromFreeSlot(page, 'Product review with a very long title that has to wrap onto several lines on a narrow phone');
  await expect(agenda(page)).toHaveCount(2);
  await expect(dayHeading(page)).toHaveText('2 events · 2 hours');
  await expect(page.locator('[data-free-slot]')).toContainText('Free from 11 AM to 6 PM');
  // Chronological rows with an overflow menu each.
  await expect(agenda(page).nth(0)).toContainText('Client proposal');
  await expect(agenda(page).nth(1).getByRole('button', { name: /^Actions for/ })).toBeVisible();
  await noHorizontalOverflow(page);
  await shot(page, '09-day');

  // A past day never claims free time, but still offers the scheduling flow.
  await page.getByRole('button', { name: 'Previous day' }).click();
  await expect(page).toHaveURL(/date=2026-12-16/);
  await expect(page.locator('[data-free-slot]')).toHaveAttribute('data-free-slot', 'none');
  await expect(page.locator('[data-free-slot]')).toContainText('No open time left');

  await page.setViewportSize(NARROW);
  await page.getByRole('button', { name: 'Today' }).click();
  await expect(dayHeading(page)).toHaveText('2 events · 2 hours');
  await noHorizontalOverflow(page);
  await shot(page, '09-day-320');
  expect(errors).toEqual([]);
});

test('week and month: shared toolbar, selected date, agenda and Add task row (frames 07, 08)', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await signIn(page, 'm-cal-week');
  await page.goto('/app/calendar?view=day&date=2026-12-17');
  await scheduleFromFreeSlot(page, 'Client proposal');

  // Week keeps the selected date.
  await page.getByRole('radio', { name: 'Week' }).click();
  await expect(page).toHaveURL(/view=week/);
  await expect(page.getByRole('heading', { level: 2 })).toHaveText(/Dec 1[34] – (19|20)/);
  await expect(dayHeading(page)).toHaveText('Thursday, Dec 17');
  const dates = page.locator('fieldset [data-date]');
  await expect(dates).toHaveCount(7);
  await expect(page.locator('[data-date="2026-12-17"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-date="2026-12-17"]')).toHaveAttribute('aria-current', 'date');
  await expect(page.locator('[data-date="2026-12-17"]')).toHaveAccessibleName(/1 event/);
  await expect(agenda(page)).toHaveCount(1);

  // The inline Add task button: about 174 × 44, 18px from the right, right of Unscheduled.
  const add = page.locator('[data-mobile-actions]').getByRole('button', { name: 'Add task' });
  const box = await add.boundingBox();
  expect(Math.round(box.width)).toBeGreaterThanOrEqual(172);
  expect(Math.round(box.width)).toBeLessThanOrEqual(180);
  expect(Math.round(box.height)).toBe(44);
  expect(Math.round(PHONE.width - (box.x + box.width))).toBe(18);
  await expect(page.locator('[data-mobile-actions]').getByRole('button', { name: /^Unscheduled/ })).toHaveText('Unscheduled 0');
  await expect(page.locator('[data-home-fab]')).toHaveCount(0);
  await shot(page, '08-week');

  // An empty day, then creation against it from the inline button.
  await page.locator('[data-date="2026-12-18"]').click();
  await expect(page).toHaveURL(/date=2026-12-18/);
  await expect(dayHeading(page)).toHaveText('Friday, Dec 18');
  await expect(page.getByText('Nothing scheduled.')).toBeVisible();
  await add.click();
  const quick = page.getByRole('dialog', { name: 'Add task' });
  await quick.getByLabel('Task').fill('Lunch break');
  await quick.getByRole('button', { name: 'Create task' }).click();
  await expect(quick).toBeHidden();
  await expect(agenda(page)).toHaveCount(1);
  await expect(agenda(page).first()).toContainText('Lunch break');
  await expect(agenda(page).first()).toContainText('All');
  await expect(page.locator('[data-date="2026-12-18"]')).toHaveAccessibleName(/1 event/);

  // Arrow keys move the selection.
  await page.locator('[data-date="2026-12-18"]').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page).toHaveURL(/date=2026-12-19/);
  await expect(page.locator('[data-date="2026-12-19"]')).toBeFocused();

  // Crossing the month and the year.
  await page.getByRole('button', { name: 'Next week' }).click();
  await page.getByRole('button', { name: 'Next week' }).click();
  await expect(page).toHaveURL(/date=2027-01-02/);
  await expect(page.getByRole('heading', { level: 2 })).toHaveText(/Dec 2[78], 2026 – Jan [23], 2027/);
  await page.getByRole('button', { name: 'Today' }).click();
  await expect(page).toHaveURL(/date=2026-12-17/);

  // Month: same toolbar and action row, complete month, selected-day agenda.
  await page.getByRole('radio', { name: 'Month' }).click();
  await expect(page.getByRole('heading', { level: 2 })).toHaveText('December 2026');
  await expect(page.locator('[data-weeks]')).toHaveAttribute('data-weeks', '5');
  await expect(page.locator('fieldset [data-date]')).toHaveCount(35);
  await expect(dayHeading(page)).toHaveText('Thu, Dec 17');
  await expect(agenda(page)).toHaveCount(1);
  await expect(page.locator('[data-mobile-actions]').getByRole('button', { name: 'Add task' })).toBeVisible();
  await noHorizontalOverflow(page);
  await shot(page, '07-month');

  // In Month view, clicking a date with 1 item shows it in the preview (View all appears when > 2).
  await expect(page.getByRole('button', { name: /^View all/ })).toHaveCount(0);
  await expect(page.locator('[data-date="2026-12-17"]')).toHaveAccessibleName(/1 task/);
  await expect(page.locator('[data-date="2026-12-17"]')).toHaveAttribute('aria-current', 'date');
  await expect(page.locator('[data-date="2026-12-17"]')).toHaveAttribute('aria-pressed', 'true');

  // A six-row month: August 2026 starts on a Saturday.
  for (let i = 0; i < 4; i++) await page.getByRole('button', { name: 'Previous month' }).click();
  await expect(page.getByRole('heading', { level: 2 })).toHaveText('August 2026');
  await expect(page.locator('[data-weeks]')).toHaveAttribute('data-weeks', '6');
  await expect(page.locator('fieldset [data-date]')).toHaveCount(42);
  // Tapping a date from the next month moves there.
  await page.locator('[data-date="2026-09-01"]').click();
  await expect(page.getByRole('heading', { level: 2 })).toHaveText('September 2026');

  // State survives a reload (view and date are in the URL).
  await page.reload();
  await expect(page.getByRole('radio', { name: 'Month' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('[data-date="2026-09-01"]')).toHaveAttribute('aria-pressed', 'true');

  // Unscheduled opens a sheet that closes with Escape and returns focus.
  const unscheduled = page.locator('[data-mobile-actions]').getByRole('button', { name: /^Unscheduled/ });
  await unscheduled.click();
  const sheet = page.getByRole('dialog', { name: /^Unscheduled/ });
  await expect(sheet).toBeVisible();
  await expect(page.locator('[data-mobile-actions]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(unscheduled).toBeFocused();

  await page.setViewportSize(NARROW);
  await noHorizontalOverflow(page);
  const narrowAdd = await page.locator('[data-mobile-actions]').getByRole('button', { name: 'Add task' }).boundingBox();
  expect(narrowAdd.x + narrowAdd.width).toBeLessThanOrEqual(NARROW.width - 17);
  await shot(page, '07-month-320');
  expect(errors).toEqual([]);
});

test('unscheduled tasks can be placed on the selected day without drag', async ({ page }) => {
  await signIn(page, 'm-cal-unscheduled');
  // Quick Add from Tasks creates an undated task.
  await page.goto('/app/tasks');
  await page.locator('[data-mobile-actions]').getByRole('button', { name: 'Add task' }).click();
  const quick = page.getByRole('dialog', { name: 'Add task' });
  await quick.getByLabel('Task').fill('Write release notes');
  await quick.getByRole('button', { name: 'Create task' }).click();
  await expect(quick).toBeHidden();

  await page.goto('/app/calendar?view=week&date=2026-12-18');
  const unscheduled = page.locator('[data-mobile-actions]').getByRole('button', { name: /^Unscheduled/ });
  await expect(unscheduled).toHaveText('Unscheduled 1');
  await unscheduled.click();
  const sheet = page.getByRole('dialog', { name: /^Unscheduled/ });
  await expect(sheet).toHaveAccessibleName('Unscheduled (1)');
  await sheet.getByRole('button', { name: /^Schedule “Write release notes” on/ }).click();
  await expect(sheet.getByText('Every open task has a date.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(unscheduled).toHaveText('Unscheduled 0');
  await expect(agenda(page)).toHaveCount(1);
  await expect(agenda(page).first()).toContainText('Write release notes');
});

test('month view, calendar visibility sheet, and day agenda sheet with multiple accounts and categories', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await signIn(page, 'm-cal-full');
  const origin = new URL(page.url()).origin;
  const userResp = await (await page.request.get('/api/me')).json();
  const user = userResp.user;

  // Seed categories and 5 tasks on Dec 21, 2026 (+ 1 external event = 6 items total, matching reference).
  await expect.poll(async () => (await (await page.request.get('/api/data')).json()).state != null).toBe(true);
  const { state } = await (await page.request.get('/api/data')).json();
  state.categories = [
    { id: 'cat-work', name: 'Work', color: 'blue' },
    { id: 'cat-prod', name: 'Product', color: 'violet' },
    { id: 'cat-mkt', name: 'Marketing', color: 'pink' },
    { id: 'cat-pers', name: 'Personal', color: 'amber' },
    { id: 'cat-hlth', name: 'Health', color: 'teal' },
  ];
  const makeTask = (id, seq, title, categoryId, hour, allDay = false) => {
    const start = new Date(2026, 11, 21, hour, 0, 0, 0).getTime();
    return {
      id,
      seq,
      title,
      description: '',
      status: 'todo',
      priority: 'medium',
      type: 'one_time',
      categoryId,
      assigneeId: 'me',
      creatorId: 'me',
      startAt: null,
      dueAt: start,
      allDay,
      reminderMinutes: null,
      recurrence: null,
      dependsOn: [],
      subtasks: [],
      plannedFor: null,
      estimateMin: null,
      position: seq,
      createdAt: start - 1000,
      updatedAt: Date.now(),
      completedAt: null,
      deletedAt: null,
      completions: [],
      source: null,
    };
  };
  const upserts = [
    makeTask('t1', 1, 'Send weekly report', 'cat-work', 11),
    makeTask('t2', 2, 'Review mobile design', 'cat-prod', 13),
    makeTask('t3', 3, 'Publish launch post', 'cat-mkt', 15),
    makeTask('t4', 4, 'Pick up groceries', 'cat-pers', 17),
    makeTask('t5', 5, '30-min run', 'cat-hlth', 18),
    makeTask('t6', 6, 'Quick uncategorised note', null, 9, true),
    makeTask('t-other', 7, 'Prepare slides', 'cat-work', 10),
  ];
  upserts[6].startAt = null;
  upserts[6].dueAt = new Date(2026, 11, 22, 10, 0, 0, 0).getTime();
  const saveRes = await page.request.post('/api/data', { data: { state, upserts }, headers: { origin } });
  expect(saveRes.ok(), await saveRes.text()).toBe(true);

  // Two Google + two Outlook accounts, including duplicate calendar names ("Home") and custom account labels.
  const extAccounts = [
    { id: 'g1', provider: 'google', email: 'me@gmail.com', label: 'Personal' },
    { id: 'g2', provider: 'google', email: 'design@gmail.com', label: 'Design studio' },
    { id: 'm1', provider: 'microsoft', email: 'rs@outlook.com', label: 'Work' },
    { id: 'm2', provider: 'microsoft', email: 'rs@example.org', label: 'Consulting' },
  ].map((a) => ({
    ...a,
    calendarEnabled: true,
    calendarAuthorized: true,
    emailEnabled: true,
    filterMode: 'starred',
    filterValue: '',
    lastSyncAt: null,
    lastError: null,
    createdAt: 1,
  }));

  let syncCalls = 0;
  let shouldFail = false;
  await page.context().route('**/api/integrations', (route) =>
    route.fulfill({ json: { user, accounts: extAccounts, available: { google: true, microsoft: true } } }),
  );
  await page.context().route('**/api/calendar?*', (route) => {
    syncCalls++;
    if (shouldFail) return route.fulfill({ status: 502, json: { error: 'Provider temporarily down' } });
    const id = new URL(route.request().url()).searchParams.get('account');
    const acc = extAccounts.find((a) => a.id === id);
    const s10 = new Date(2026, 11, 21, 10, 0, 0, 0).toISOString();
    const e11 = new Date(2026, 11, 21, 11, 0, 0, 0).toISOString();
    const calendarsByAccount = {
      g1: [
        {
          id: 'home',
          name: 'Home',
          events: [
            { accountId: 'g1', provider: 'google', calendarId: 'home', id: 'ev-design', title: 'Design sync', description: 'Weekly design review', start: s10, end: e11, allDay: false, timeZone: 'UTC', link: 'https://calendar.google.com/calendar/event?eid=1' },
          ],
        },
        { id: 'birthdays', name: 'Birthdays', events: [] },
      ],
      g2: [
        {
          id: 'home',
          name: 'Home',
          events: [
            { accountId: 'g2', provider: 'google', calendarId: 'home', id: 'ev-studio-allday', title: 'Studio offsite', description: 'All day retreat', start: '2026-12-23', end: '2026-12-24', allDay: true, timeZone: 'UTC' },
          ],
        },
      ],
      m1: [{ id: 'company', name: 'Company', events: [] }],
      m2: [{ id: 'client', name: 'Client', events: [] }],
    };
    return route.fulfill({ json: { userId: user.id, partial: false, calendars: calendarsByAccount[acc.id] ?? [] } });
  });

  await page.goto('/app/calendar?view=month&date=2026-12-21');
  await expect(page.getByRole('button', { name: /^Calendars/ })).toContainText('5');
  await expect(page.getByRole('status').filter({ hasText: 'Last synchronized' })).toBeVisible();
  const initialCalls = syncCalls;
  expect(initialCalls).toBe(4);

  // Today (Dec 17) vs Selected (Dec 21) are distinct; dot count capped at 3; full accessible label.
  await expect(page.locator('[data-date="2026-12-17"]')).toHaveAttribute('data-today', 'true');
  await expect(page.locator('[data-date="2026-12-17"]')).not.toHaveAttribute('data-selected');
  await expect(page.locator('[data-date="2026-12-21"]')).toHaveAttribute('data-selected', 'true');
  await expect(page.locator('[data-date="2026-12-21"]')).not.toHaveAttribute('data-today');
  await expect(page.locator('[data-date="2026-12-21"]')).toHaveAccessibleName(/Monday, December 21.*6 tasks.*1 event/);
  await expect(page.locator('[data-date="2026-12-21"] span[style*="background-color"]')).toHaveCount(3);

  // Preview shows first 2 items and View all 7.
  await expect(agenda(page)).toHaveCount(2);
  await expect(agenda(page).first()).toContainText('Design sync');
  await expect(agenda(page).first()).toContainText('Google Calendar · Home');
  const viewAll = page.getByRole('button', { name: 'View all 7' });
  await expect(viewAll).toBeVisible();
  await noHorizontalOverflow(page);
  await shot(page, 'cal-01-month-390');

  // Changing date inside the cached month causes zero extra sync calls.
  await page.locator('[data-date="2026-12-22"]').click();
  await expect(dayHeading(page)).toHaveText('Tue, Dec 22');
  await expect(agenda(page)).toHaveCount(1);
  await page.locator('[data-date="2026-12-21"]').click();
  expect(syncCalls).toBe(initialCalls);

  // 02 Calendar visibility bottom sheet.
  const trigger = page.getByRole('button', { name: /^Calendars/ });
  await trigger.click();
  const vis = page.getByRole('dialog', { name: 'Calendar visibility' });
  await expect(vis).toBeVisible();
  await expect(vis.getByText('Google Calendar', { exact: true })).toBeVisible();
  await expect(vis.getByText('Outlook Calendar', { exact: true })).toBeVisible();
  await expect(vis.getByText('Personal · me@gmail.com')).toBeVisible();
  await expect(vis.getByText('Design studio · design@gmail.com')).toBeVisible();
  await expect(vis.getByRole('link', { name: 'Manage connected accounts' })).toHaveAttribute('href', '/app/settings');
  await expect(vis.getByRole('button', { name: 'Done' })).toBeVisible();
  await vis.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  await noHorizontalOverflow(page);
  await shot(page, 'cal-02-sources-390');

  // Expand My tasks -> verify real categories and hide one category; then "Only" on one external calendar preserves task filter.
  await vis.getByRole('button', { name: 'Expand or collapse Categories' }).click();
  await vis.getByRole('checkbox', { name: 'Health' }).uncheck();
  await vis.getByRole('button', { name: 'Only' }).nth(6).click(); // First external calendar (g1/home)
  await expect(trigger).toContainText('1');
  await expect(vis.getByRole('checkbox', { name: 'Health' })).not.toBeChecked();
  // Second account's identically named "Home" calendar stays independent and unchecked.
  await expect(vis.getByRole('checkbox', { name: 'Home' }).nth(0)).toBeChecked();
  await expect(vis.getByRole('checkbox', { name: 'Home' }).nth(1)).not.toBeChecked();

  // Show all restores full selection, Done closes sheet preserving selected date & focus.
  await vis.getByRole('button', { name: 'Show all' }).click();
  await expect(trigger).toContainText('5');
  await vis.getByRole('button', { name: 'Done' }).click();
  await expect(vis).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(page).toHaveURL(/date=2026-12-21/);
  expect(syncCalls).toBe(initialCalls);

  // 03 Selected-day agenda bottom sheet.
  await viewAll.click();
  const sheet = page.locator('.cal-agenda-sheet');
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('heading', { name: 'Monday, December 21' })).toBeVisible();
  await expect(sheet.getByText('6 tasks · 1 event')).toBeVisible();
  await expect(sheet.getByRole('link', { name: /Open in Google/ })).toHaveAttribute('href', 'https://calendar.google.com/calendar/event?eid=1');
  await expect(sheet.getByRole('button', { name: 'Add task for Dec 21' })).toBeVisible();
  await sheet.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  const addForDayBox = await sheet.getByRole('button', { name: 'Add task for Dec 21' }).boundingBox();
  expect(addForDayBox.y + addForDayBox.height).toBeLessThanOrEqual(PHONE.height);
  await noHorizontalOverflow(page);
  await shot(page, 'cal-03-agenda-390');

  // Category filter applies only to internal tasks (external event stays visible).
  await sheet.getByRole('button', { name: 'All categories' }).click();
  await page.getByRole('menuitemradio', { name: 'Uncategorised' }).click();
  await expect(sheet.getByText('1 task · 1 event')).toBeVisible();
  await expect(sheet.getByText('Design sync')).toBeVisible();
  await expect(sheet.getByText('Quick uncategorised note')).toBeVisible();
  await sheet.getByRole('button', { name: 'Uncategorised', exact: true }).click();
  await page.getByRole('menuitemradio', { name: 'All categories' }).click();
  await expect(sheet.getByText('6 tasks · 1 event')).toBeVisible();

  // Completing an internal task works inside the sheet.
  await sheet.getByRole('checkbox', { name: 'Complete Send weekly report' }).click();
  await expect(sheet.getByRole('checkbox', { name: 'Reopen Send weekly report' })).toBeChecked();

  // Event -> Create task prefills form without saving until confirmation, then prevents duplicates.
  await sheet.getByRole('button', { name: 'Create task' }).click();
  const editor = page.getByRole('dialog', { name: 'Add task' });
  await expect(editor).toBeVisible();
  await expect(editor.getByLabel(/^Task title/)).toHaveValue('Design sync');
  await expect(editor.getByLabel('Description')).toHaveValue('Weekly design review');
  await editor.getByRole('button', { name: /Next/ }).click();
  await editor.getByRole('button', { name: 'Create task', exact: true }).click();
  await expect(editor).toBeHidden();
  await expect(sheet.getByRole('button', { name: 'Linked task' })).toBeVisible();

  await sheet.getByRole('button', { name: 'Close day agenda' }).click();
  await expect(sheet).toBeHidden();
  expect(syncCalls).toBe(initialCalls);

  // Check 320px and 430px have no horizontal overflow, plus desktop 1366px.
  for (const vp of [{ width: 320, height: 640 }, { width: 430, height: 932 }]) {
    await page.setViewportSize(vp);
    await noHorizontalOverflow(page);
  }
  await page.setViewportSize({ width: 1366, height: 900 });
  await expect(page.locator('[data-mobile-calendar]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Calendars/ })).toBeVisible();
  await noHorizontalOverflow(page);

  // Check Retry button on failed refresh while keeping last successful sync.
  await page.setViewportSize(PHONE);
  shouldFail = true;
  await page.evaluate(() => {
    for (const key of Object.keys(localStorage).filter((k) => k.startsWith('tm:calendar:v1:'))) {
      const value = JSON.parse(localStorage.getItem(key));
      value.at -= 16 * 60 * 1000;
      localStorage.setItem(key, JSON.stringify(value));
    }
  });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Retry' }).first()).toBeVisible();
  await expect(page.getByText('Showing stale calendar data.')).toBeVisible();
  expect(errors).toEqual([]);
});
