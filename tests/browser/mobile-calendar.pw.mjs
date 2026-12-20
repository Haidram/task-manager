import { expect, test } from '@playwright/test';

// Mobile UI v4: Calendar month (07), week (08) and day (09) on phones.
const PHONE = { width: 390, height: 844 };
const NARROW = { width: 320, height: 640 };
const SHOTS = process.env.MOBILE_SHOTS; // Optional folder for visual-comparison screenshots.

test.use({ locale: 'en-US' });

async function signIn(page, prefix) {
  await page.setViewportSize(PHONE);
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

  // The events link opens the Day view on the selected date.
  await page.getByRole('button', { name: /^1 event/ }).click();
  await expect(page).toHaveURL(/view=day/);
  await expect(page).toHaveURL(/date=2026-12-17/);
  await page.getByRole('radio', { name: 'Month' }).click();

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
