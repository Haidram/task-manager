import { expect, test } from '@playwright/test';

test.use({ timezoneId: 'Asia/Kolkata', viewport: { width: 1440, height: 900 } });

async function signIn(page) {
  await page.goto('/login');
  await page.locator('[data-ready="true"]').waitFor();
  await page.getByLabel('Name').fill('Ada Lovelace');
  await page.getByLabel('Email').fill(`day-${Date.now()}@example.com`);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL(/\/app/);
}

// A Thursday that is never "today", so the agenda is named after the weekday.
const DAY = '2027-01-07';
const HOUR = 45;

async function point(page, minutes, xFrac = 0.5) {
  const box = await page.locator('[data-day]').first().boundingBox();
  return { x: box.x + box.width * xFrac, y: box.y + (minutes / 60) * HOUR };
}

async function createBlock(page, fromMin, toMin, title) {
  const from = await point(page, fromMin + 2);
  const to = await point(page, toMin);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
  const dialog = page.getByRole('dialog', { name: 'Add task' });
  await dialog.getByLabel('Title').fill(title);
  await dialog.getByRole('button', { name: 'Create task' }).click();
  await expect(dialog).toBeHidden();
  return page.locator('[data-block]', { hasText: title });
}

test('day view: wide blocks, agenda summary and jump to block', async ({ page }) => {
  await signIn(page);
  await page.goto(`/app/calendar?view=day&date=${DAY}`);

  await expect(page.getByRole('heading', { name: 'Thursday, January 7' })).toBeVisible();
  await expect(page.locator('[data-day]')).toHaveCount(1);
  await expect(page.getByText('Thursday 7', { exact: true })).toBeVisible();
  const agenda = page.getByRole('region', { name: 'Thursday’s agenda' });
  await expect(agenda.getByText('Nothing scheduled')).toBeVisible();

  const review = await createBlock(page, 10 * 60, 11 * 60, 'Design review');
  await createBlock(page, 14 * 60, 15 * 60 + 30, 'Write spec');

  // Title on the left, range on the right, using the full column.
  await expect(review).toContainText('10:00 AM – 11:00 AM');
  const col = await page.locator('[data-day]').first().boundingBox();
  expect((await review.boundingBox()).width).toBeGreaterThan(col.width - 14);

  await expect(agenda.getByText('2 blocks · 2.5 hours scheduled')).toBeVisible();
  await expect(agenda.getByRole('listitem')).toHaveCount(2);
  await expect(agenda.getByRole('listitem').first()).toContainText('60 min');

  // Clicking an agenda item focuses and rings its block.
  await agenda.getByRole('button', { name: /^Write spec/ }).click();
  const spec = page.locator('[data-block]', { hasText: 'Write spec' });
  await expect(spec).toBeFocused();
  await expect(spec).toHaveClass(/ring-accent/);

  // ‹ › step one day.
  await page.getByRole('button', { name: 'Next day' }).click();
  await expect(page.getByRole('heading', { name: 'Friday, January 8' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Friday’s agenda' })).toBeVisible();

  // With nothing unscheduled, Schedule task opens Add task.
  await page.getByRole('button', { name: 'Schedule task' }).click();
  await expect(page.getByRole('dialog', { name: 'Add task' })).toBeVisible();
});

test('day agenda moves below the grid under 1100px and first under 768px', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.goto(`/app/calendar?view=day&date=${DAY}`);
  const grid = page.locator('[data-day]').first();
  const agenda = page.getByRole('region', { name: /agenda/ });
  expect((await agenda.boundingBox()).y).toBeGreaterThan((await grid.boundingBox()).y);

  // 640–767px (below 640 the phone calendar replaces the grid; see mobile-calendar.pw.mjs).
  await page.setViewportSize({ width: 700, height: 900 });
  await expect(page.getByRole('button', { name: 'Expand' })).toBeVisible();
  const scroller = grid.locator('xpath=ancestor::div[contains(@class,"overflow-auto")][1]');
  expect((await agenda.boundingBox()).y).toBeLessThan((await scroller.boundingBox()).y);
  const before = (await scroller.boundingBox()).height;
  await page.getByRole('button', { name: 'Expand' }).click();
  await expect(page.getByRole('button', { name: 'Collapse' })).toHaveAttribute('aria-expanded', 'true');
  expect((await scroller.boundingBox()).height).toBeGreaterThan(before);
});
