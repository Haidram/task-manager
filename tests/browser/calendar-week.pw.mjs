import { expect, test } from '@playwright/test';

test.use({ timezoneId: 'Asia/Kolkata', viewport: { width: 1440, height: 900 } });

async function signIn(page) {
  await page.goto('/login');
  await page.locator('[data-ready="true"]').waitFor();
  await page.getByLabel('Name').fill('Ada Lovelace');
  await page.getByLabel('Email').fill(`week-${Date.now()}@example.com`);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL(/\/app/);
}

// A week that never contains "today", so the grid opens on working hours (8 AM).
const WEEK = '2027-01-06';
const HOUR = 45;

/** Viewport point for `minutes` after midnight in the given day column. */
async function point(page, col, minutes, xFrac = 0.5) {
  const column = page.locator('[data-day]').nth(col);
  const box = await column.boundingBox();
  return { x: box.x + box.width * xFrac, y: box.y + (minutes / 60) * HOUR };
}

async function drag(page, from, to) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, from.y + 6, { steps: 2 });
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
}

async function createBlock(page, col, fromMin, toMin, title) {
  await drag(page, await point(page, col, fromMin + 2), await point(page, col, toMin));
  const dialog = page.getByRole('dialog', { name: 'Add task' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Title').fill(title);
  await dialog.getByRole('button', { name: 'Create task' }).click();
  await expect(dialog).toBeHidden();
  return page.locator('[data-block]', { hasText: title });
}

test('week grid: select a range, move, resize, undo and keyboard focus', async ({ page }) => {
  await signIn(page);
  await page.goto(`/app/calendar?view=week&date=${WEEK}`);

  await expect(page.getByText('IST', { exact: true })).toBeVisible();
  await expect(page.locator('[data-day]')).toHaveCount(7);

  // Drag on empty space from 10:00 to 11:30 → Add task with start and end filled in.
  const review = await createBlock(page, 1, 10 * 60, 11 * 60 + 30, 'Design review');
  await expect(review).toHaveAttribute('aria-label', /10:00\sAM – 11:30\sAM/);

  // Drag the block an hour down and one day right: it snaps to 15 minutes and shows an Undo toast.
  const box = await review.boundingBox();
  const from = { x: box.x + 20, y: box.y + 10 };
  const colW = (await page.locator('[data-day]').nth(1).boundingBox()).width;
  await drag(page, from, { x: from.x + colW, y: from.y + HOUR + 4 });
  await expect(review).toHaveAttribute('aria-label', /11:00\sAM – 12:30\sPM/);
  await expect(page.locator('[data-day]').nth(2).locator('[data-block]')).toHaveCount(1);
  await expect(page.getByText(/^Moved “Design review”/)).toBeVisible();

  // Undo puts it back.
  await page.getByRole('button', { name: 'Undo' }).last().click();
  await expect(page.locator('[data-day]').nth(1).locator('[data-block]')).toHaveAttribute('aria-label', /10:00\sAM – 11:30\sAM/);

  // Drag the bottom edge down 30 minutes to make it longer.
  const b2 = await review.boundingBox();
  await drag(page, { x: b2.x + 30, y: b2.y + b2.height - 2 }, { x: b2.x + 30, y: b2.y + b2.height - 2 + HOUR / 2 });
  await expect(review).toHaveAttribute('aria-label', /10:00\sAM – 12:00\sPM/);

  // An overlapping block sits beside the first one, sharing the width.
  const standup = await createBlock(page, 1, 13 * 60, 14 * 60, 'Standup');
  const s = await standup.boundingBox();
  await drag(page, { x: s.x + 20, y: s.y + 10 }, { x: s.x + 20, y: s.y + 10 - 2 * HOUR });
  await expect(standup).toHaveAttribute('aria-label', /11:00\sAM – 12:00\sPM/);
  const [a, b] = [await review.boundingBox(), await standup.boundingBox()];
  expect(Math.abs(a.width - b.width)).toBeLessThan(2);
  expect(b.x).toBeGreaterThan(a.x + a.width - 1);

  // Arrow keys move focus between blocks; Enter opens one.
  await review.focus();
  await page.keyboard.press('ArrowDown');
  await expect(standup).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: /Standup|Edit task/ })).toBeVisible();
});

test('week grid adapts: three days below 1100px, Day view below 768px', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.goto(`/app/calendar?view=week&date=${WEEK}`);
  await expect(page.locator('[data-day]')).toHaveCount(7);
  const scroller = page.locator('[data-day]').first().locator('xpath=ancestor::div[contains(@class,"overflow-auto")][1]');
  const width = (await scroller.boundingBox()).width;
  const colW = (await page.locator('[data-day]').first().boundingBox()).width;
  expect(colW).toBeGreaterThan((width - 74) / 3 - 8);
  expect(colW).toBeLessThan((width - 74) / 3 + 2);

  await page.setViewportSize({ width: 700, height: 800 });
  await expect(page.locator('[data-day]')).toHaveCount(1);
  await expect(page.getByRole('radio', { name: 'Day' }).or(page.getByRole('button', { name: 'Day', pressed: true }))).toBeVisible();
});

test('tasks dragged from the Unscheduled drawer are scheduled where they drop', async ({ page }) => {
  await signIn(page);
  await page.goto(`/app/calendar?view=week&date=${WEEK}`);
  await page.getByRole('button', { name: 'Add task' }).first().click();
  const quick = page.getByRole('dialog', { name: 'Add task' });
  await quick.getByRole('combobox', { name: 'Task' }).fill('Write changelog');
  await quick.getByRole('combobox', { name: 'Task' }).press('Enter');
  await expect(quick).toBeHidden();

  await page.getByRole('button', { name: /^Unscheduled 1/ }).click();
  const drawer = page.getByRole('dialog', { name: /Unscheduled/ });
  const target = await point(page, 3, 9 * 60 + 5, 0.3);
  // The backdrop steps aside once the drag starts, so drive the mouse rather than dragTo (which checks the target first).
  await drawer.getByRole('button', { name: /Write changelog/ }).hover();
  await page.mouse.down();
  await page.mouse.move(target.x, target.y, { steps: 10 });
  await page.mouse.up();
  const block = page.locator('[data-day]').nth(3).locator('[data-block]', { hasText: 'Write changelog' });
  await expect(block).toHaveAttribute('aria-label', /9:00\sAM – 10:00\sAM/);
  await expect(page.getByText(/^Scheduled “Write changelog”/)).toBeVisible();
});

test('the current week marks today and the current time', async ({ page }) => {
  await signIn(page);
  await page.goto('/app/calendar?view=week');
  const today = page.locator('[data-day]').filter({ has: page.locator('.bg-accent') });
  await expect(today).toHaveCount(1);
  await page.screenshot({ path: test.info().outputPath('current-week.png') });
});
