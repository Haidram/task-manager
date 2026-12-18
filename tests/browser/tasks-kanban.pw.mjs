import { expect, test } from '@playwright/test';

test.use({ viewport: { width: 1366, height: 768 } });

async function signIn(page) {
  await page.goto('/login');
  await page.locator('[data-ready="true"]').waitFor();
  await page.getByLabel('Name').fill('Ada Lovelace');
  await page.getByLabel('Email').fill(`tasks-kanban-${Date.now()}@example.com`);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL(/\/app/);
}

async function addTask(page, text, title) {
  await page.getByRole('button', { name: 'Add task', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add task' });
  await dialog.getByLabel('Task').fill(text);
  await expect(dialog.getByText(title, { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Create task' }).click();
  await expect(dialog).toBeHidden();
}

const column = (page, name) => page.getByRole('region', { name, exact: true });
const card = (page, title) => page.getByRole('article', { name: title, exact: true });
const titles = (col) => col.getByRole('article').locator('h3');

test('the Kanban board matches the frame and moves cards by keyboard, pointer and menu', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await signIn(page);
  await page.goto('/app/tasks?view=kanban');
  await addTask(page, 'Send resume tomorrow 5pm #work !high', 'Send resume');
  await addTask(page, 'Prepare weekly report in 3 days #work', 'Prepare weekly report');
  await addTask(page, 'Book dentist appointment in 5 days #personal !low', 'Book dentist appointment');

  const todo = column(page, 'To do');
  const progress = column(page, 'In progress');
  const done = column(page, 'Done');
  await expect(todo).toContainText('3 tasks');
  await expect(progress).toContainText('0 tasks');
  // Shared toolbar, no Select tasks; the sort defaults to due date like the list.
  await expect(page.getByRole('button', { name: 'Select tasks' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Sort by due date, ascending/ })).toBeVisible();
  await expect(titles(todo)).toHaveText(['Send resume', 'Prepare weekly report', 'Book dentist appointment']);

  // Geometry from frame 08 at 1366×768.
  const colBox = await todo.boundingBox();
  const nextBox = await progress.boundingBox();
  expect(Math.round(colBox?.width ?? 0)).toBe(344);
  expect(Math.round((nextBox?.x ?? 0) - (colBox?.x ?? 0) - (colBox?.width ?? 0))).toBe(15);
  expect(Math.abs((colBox?.height ?? 0) - 505)).toBeLessThanOrEqual(6);
  const resume = card(page, 'Send resume');
  const cardBox = await resume.boundingBox();
  expect(Math.round(cardBox?.width ?? 0)).toBe(320);
  expect(Math.round(cardBox?.height ?? 0)).toBe(132);
  await expect(resume).toContainText('Work');
  await expect(resume).toContainText('High');
  await expect(resume).toContainText('Assigned to Me');

  // Keyboard: pick up, move right, drop. Status changes and focus stays on the card.
  await resume.focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowRight');
  await expect(progress.getByRole('article', { name: 'Send resume' })).toBeVisible();
  await page.keyboard.press('Space');
  await expect(page.getByText('Moved “Send resume” to In progress.')).toBeAttached();
  await expect(progress).toContainText('1 task');
  await expect(card(page, 'Send resume')).toBeFocused();

  // Escape cancels a keyboard move.
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Escape');
  await expect(progress.getByRole('article', { name: 'Send resume' })).toBeVisible();

  // Pointer drag into Done.
  await card(page, 'Prepare weekly report').dragTo(done);
  await expect(done.getByRole('article', { name: 'Prepare weekly report' })).toBeVisible();
  await expect(page.getByText('2 open · 1 done')).toBeVisible();

  // Card menu "Move to" is the other keyboard path.
  await card(page, 'Prepare weekly report').getByRole('button', { name: 'Actions for “Prepare weekly report”' }).click();
  await page.getByRole('menuitemradio', { name: 'To Do' }).click();
  await expect(todo.getByRole('article', { name: 'Prepare weekly report' })).toBeVisible();

  // Reordering a sorted column keeps that order and switches to manual order.
  await card(page, 'Book dentist appointment').dragTo(card(page, 'Prepare weekly report'), { targetPosition: { x: 40, y: 10 } });
  await expect(titles(todo)).toHaveText(['Book dentist appointment', 'Prepare weekly report']);
  await expect(page.getByRole('button', { name: /^Sorted in manual order/ })).toBeVisible();
  await expect(page).toHaveURL(/sort=manual/);
  // Keyboard reorder in manual order.
  await card(page, 'Book dentist appointment').focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Space');
  await expect(titles(todo)).toHaveText(['Prepare weekly report', 'Book dentist appointment']);
  await page.reload();
  await expect(titles(column(page, 'To do'))).toHaveText(['Prepare weekly report', 'Book dentist appointment']);

  // Search and status filter apply to the board.
  const search = page.getByRole('searchbox', { name: 'Find tasks' });
  await search.fill('dentist');
  await expect(card(page, 'Prepare weekly report')).toHaveCount(0);
  await expect(card(page, 'Book dentist appointment')).toBeVisible();
  await search.fill('');
  await page.getByRole('button', { name: 'Status: All statuses' }).click();
  await page.getByRole('menuitemradio', { name: 'Done' }).click();
  await expect(column(page, 'To do')).toContainText('Hidden by the status filter');
  await page.getByRole('button', { name: 'Clear filters' }).click();

  // Clicking a card opens the task; the column + opens quick add.
  await card(page, 'Book dentist appointment').locator('h3').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await column(page, 'In progress').getByRole('button', { name: 'Add task to In progress' }).click();
  await expect(page.getByRole('dialog', { name: 'Add task' })).toBeVisible();
  await page.keyboard.press('Escape');
  expect(errors).toEqual([]);
});

test('the Kanban board scrolls horizontally with snap under 1100px', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1000, height: 768 });
  await page.goto('/app/tasks?view=kanban');
  const board = page.getByRole('region', { name: 'To do', exact: true }).locator('..');
  const style = await board.evaluate((el) => ({ snap: getComputedStyle(el).scrollSnapType, overflow: getComputedStyle(el).overflowX, scroll: el.scrollWidth > el.clientWidth }));
  expect(style.snap).toContain('x');
  expect(style.overflow).toBe('auto');
  expect(style.scroll).toBe(true);
});
