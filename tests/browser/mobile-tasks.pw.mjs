import { expect, test } from '@playwright/test';

// Mobile UI v4: Tasks list (10), Kanban (11) and the filter sheet (12) on phones.
const PHONE = { width: 390, height: 844 };
const NARROW = { width: 320, height: 640 };
const SHOTS = process.env.MOBILE_SHOTS; // Optional folder for visual-comparison screenshots.

test.use({ locale: 'en-US' });

async function signIn(page, prefix) {
  await page.setViewportSize(PHONE);
  await page.clock.setFixedTime(new Date(2026, 11, 17, 9, 0));
  await page.goto('/login');
  await page.locator('[data-ready="true"]').waitFor();
  await page.getByLabel('Name').fill('Ada Lovelace');
  await page.getByLabel('Email').fill(`${prefix}-${Date.now()}@example.com`);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL(/\/app/);
}

async function addTask(page, text, title) {
  await page.locator('[data-mobile-actions]').getByRole('button', { name: 'Add task' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add task' });
  await dialog.getByLabel('Task').fill(text);
  await expect(dialog.getByText(title, { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Create task' }).click();
  await expect(dialog).toBeHidden();
}

async function noHorizontalOverflow(page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

async function shot(page, name) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

const LONG = 'Prepare the quarterly planning document with every stakeholder comment folded in for the board';
const rows = (page) => page.locator('[data-task-list]').first().locator('[data-task-row]');
const row = (page, title) => page.locator('[data-task-row]').filter({ has: page.getByRole('button', { name: new RegExp(`^${title}`) }) });

async function seed(page) {
  await page.goto('/app/tasks');
  await addTask(page, 'Finish client proposal today 11am #work !high', 'Finish client proposal');
  await addTask(page, 'Review requirements today 2pm !medium', 'Review requirements');
  await addTask(page, `${LONG} dec 18 #work !medium`, LONG);
  await addTask(page, 'Book dentist visit dec 19 #personal !low', 'Book dentist visit');
}

test('list: tabs, controls, compact rows, completion with undo and the Completed row (frame 10)', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await signIn(page, 'm-tasks-list');
  await seed(page);

  await expect(page.getByRole('radio', { name: 'List' })).toHaveAttribute('aria-checked', 'true');
  // Filters and the sort are equal-width controls.
  const filters = page.getByRole('button', { name: /^Filters/ });
  const sortBtn = page.getByRole('button', { name: /^Sort by due date/ });
  await expect(sortBtn).toHaveText('Due date ↑');
  const [fb, sb] = [await filters.boundingBox(), await sortBtn.boundingBox()];
  expect(Math.abs((fb?.width ?? 0) - (sb?.width ?? 0))).toBeLessThan(1);

  await expect(page.getByRole('heading', { level: 2, name: /^Open/ })).toContainText('4');
  await expect(rows(page)).toHaveCount(4);
  // Due date order, compact meta: priority · due · category. Task ID and assignee stay reachable.
  await expect(rows(page).first()).toContainText('Finish client proposal');
  await expect(rows(page).first()).toContainText(/High.*11\sAM.*Work/s);
  await expect(row(page, 'Finish client proposal').getByRole('button', { name: /TM-\d+, assigned to Me/ })).toBeVisible();
  // Long titles wrap instead of overflowing.
  await noHorizontalOverflow(page);

  // One inline rectangular Add task (no draggable +, no pill), with Completed on the left.
  const bar = page.locator('[data-mobile-actions]');
  await expect(page.locator('[data-home-fab]')).toHaveCount(0);
  const add = bar.getByRole('button', { name: 'Add task' });
  const ab = await add.boundingBox();
  expect(Math.round(ab?.width ?? 0)).toBeGreaterThanOrEqual(174);
  expect(Math.round(ab?.height ?? 0)).toBe(44);
  expect(Math.round(PHONE.width - ((ab?.x ?? 0) + (ab?.width ?? 0)))).toBe(18);
  const completed = bar.getByRole('button', { name: /^Completed/ });
  await expect(completed).toHaveText(/Completed\s*·\s*,?\s*0/);
  await expect(completed).toBeDisabled();
  await shot(page, '10-list');

  // Completing moves the task to Completed; Undo puts it back.
  await row(page, 'Review requirements').getByRole('checkbox', { name: 'Complete “Review requirements”' }).click();
  await expect(rows(page)).toHaveCount(3);
  await expect(completed).toContainText('1');
  await page.getByRole('button', { name: 'Undo' }).last().click();
  await expect(rows(page)).toHaveCount(4);
  await expect(completed).toContainText('0');

  await row(page, 'Book dentist visit').getByRole('checkbox', { name: 'Complete “Book dentist visit”' }).click();
  await expect(completed).toContainText('1');
  await completed.click();
  await expect(completed).toHaveAttribute('aria-expanded', 'true');
  const doneSection = page.getByRole('region', { name: /Completed/ });
  await expect(doneSection.locator('[data-task-row]')).toHaveCount(1);
  await expect(page).toHaveURL(/completed=1/);
  // Expanded state survives reload.
  await page.reload();
  await expect(page.getByRole('region', { name: /Completed/ }).locator('[data-task-row]')).toHaveCount(1);

  // Narrow phone: still no sideways scroll, and the bar fits.
  await page.setViewportSize(NARROW);
  await noHorizontalOverflow(page);
  const nb = await page.locator('[data-mobile-actions]').getByRole('button', { name: 'Add task' }).boundingBox();
  expect((nb?.x ?? 0) + (nb?.width ?? 0)).toBeLessThanOrEqual(NARROW.width);
  await shot(page, '10-list-320');
  expect(errors).toEqual([]);
});

test('list: bulk selection stays separate from completion (frame 10)', async ({ page }) => {
  await signIn(page, 'm-tasks-bulk');
  await seed(page);

  await page.getByRole('button', { name: 'Select tasks' }).click();
  // Selection uses square checkboxes; no completion controls and no Add task while selecting.
  await expect(page.getByRole('checkbox', { name: /^Complete/ })).toHaveCount(0);
  await expect(page.locator('[data-mobile-actions]')).toHaveCount(0);
  const bulk = page.getByRole('toolbar', { name: 'Bulk actions' });
  await expect(bulk.getByRole('button', { name: 'Complete' })).toBeDisabled();

  await page.getByRole('checkbox', { name: 'Select “Finish client proposal”' }).check();
  await row(page, 'Review requirements').getByRole('button', { name: /^Review requirements/ }).click(); // Row tap selects.
  await expect(bulk).toContainText('2 selected');
  // Selecting completed nothing.
  await expect(rows(page)).toHaveCount(4);
  await shot(page, '10-bulk');

  await bulk.getByRole('button', { name: 'Complete' }).click();
  await expect(rows(page)).toHaveCount(2);
  await expect(bulk).toContainText('0 selected');
  await page.getByRole('button', { name: 'Undo' }).last().click();
  await expect(rows(page)).toHaveCount(4);

  await bulk.getByRole('button', { name: 'Done' }).click();
  await expect(bulk).toHaveCount(0);
  await expect(page.locator('[data-mobile-actions]')).toBeVisible();
});

test('kanban: status tabs with counts, one column, Move to picker, and List agrees after reload (frame 11)', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await signIn(page, 'm-tasks-board');
  await seed(page);

  await page.getByRole('radio', { name: 'Kanban' }).click();
  await expect(page).toHaveURL(/view=kanban/);
  await expect(page.getByRole('radio', { name: 'To do 4' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('radio', { name: 'Doing 0' })).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Done 0' })).toBeVisible();
  const cards = page.locator('[data-board-card]');
  await expect(cards).toHaveCount(4);
  await expect(cards.first()).toContainText('Work');
  await expect(cards.first()).toContainText('High');
  await expect(page.locator('[data-home-fab]')).toHaveCount(0);
  await expect(page.locator('[data-mobile-actions]').getByRole('button', { name: 'Add task' })).toBeVisible();
  await noHorizontalOverflow(page);
  await shot(page, '11-kanban');

  // Tap-based move.
  const card = cards.filter({ hasText: 'Finish client proposal' });
  await card.getByRole('button', { name: 'Move to' }).click();
  const picker = page.getByRole('menu', { name: 'Move “Finish client proposal” to' });
  await expect(picker.getByRole('menuitemradio', { name: 'To do' })).toHaveAttribute('aria-checked', 'true');
  await picker.getByRole('menuitemradio', { name: 'In progress' }).click();
  await expect(page.getByRole('radio', { name: 'To do 3' })).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Doing 1' })).toBeVisible();
  await expect(cards).toHaveCount(3);

  await page.getByRole('radio', { name: 'Doing 1' }).click();
  await expect(cards).toHaveCount(1);
  await expect(page).toHaveURL(/col=in_progress/);

  // The move survives reload and the List shows it as open.
  await page.reload();
  await expect(page.getByRole('radio', { name: 'Doing 1' })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('radio', { name: 'List' }).click();
  await expect(rows(page)).toHaveCount(4);
  await page.getByRole('radio', { name: 'Kanban' }).click();
  await page.getByRole('radio', { name: /^Doing/ }).click();
  await expect(cards).toHaveCount(1);

  await page.setViewportSize(NARROW);
  await noHorizontalOverflow(page);
  await shot(page, '11-kanban-320');
  expect(errors).toEqual([]);
});

test('filters: staged sheet, live count, cancel, reset, no matches and shared between views (frame 12)', async ({ page }) => {
  await signIn(page, 'm-tasks-filters');
  await seed(page);

  const openSheet = async () => {
    await page.getByRole('button', { name: /^Filters/ }).click();
    const sheet = page.getByRole('dialog', { name: 'Task filters' });
    await expect(sheet).toBeVisible();
    return sheet;
  };

  let sheet = await openSheet();
  for (const name of ['Status', 'Priority', 'Category', 'Assignee', 'Due date']) await expect(sheet.getByLabel(name)).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Show 4 tasks' })).toBeVisible();
  await shot(page, '12-filters');

  // Staged: the count follows the draft, the page doesn't change until Show.
  await sheet.getByLabel('Priority').selectOption('high');
  await expect(sheet.getByRole('button', { name: 'Show 1 task' })).toBeVisible();
  await expect(rows(page)).toHaveCount(4);
  // Escape cancels and drops the draft.
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(page.getByRole('button', { name: /^Filters/ })).toBeFocused();
  sheet = await openSheet();
  await expect(sheet.getByLabel('Priority')).toHaveValue('any');
  // Close (X) also cancels.
  await sheet.getByLabel('Priority').selectOption('low');
  await sheet.getByRole('button', { name: 'Close' }).click();
  await expect(rows(page)).toHaveCount(4);

  // No matches.
  sheet = await openSheet();
  await sheet.getByLabel('Priority').selectOption('urgent');
  await expect(sheet.getByRole('button', { name: 'Show 0 tasks' })).toBeVisible();
  await expect(sheet).toContainText('No tasks match these filters.');
  // Reset all clears the draft.
  await sheet.getByRole('button', { name: 'Reset all' }).click();
  await expect(sheet.getByLabel('Priority')).toHaveValue('any');
  await expect(sheet.getByRole('button', { name: 'Show 4 tasks' })).toBeVisible();

  // Apply: Open + Work.
  await sheet.getByLabel('Status').selectOption('open');
  await sheet.getByLabel('Category').selectOption({ label: 'Work' });
  await sheet.getByRole('button', { name: 'Show 2 tasks' }).click();
  await expect(sheet).toBeHidden();
  await expect(rows(page)).toHaveCount(2);
  await expect(page.getByRole('button', { name: /^Filters\s*2 active/ })).toBeVisible();
  await expect(page).toHaveURL(/status=open/);

  // Preserved in Kanban (Done is hidden by the Open status).
  await page.getByRole('radio', { name: 'Kanban' }).click();
  await expect(page.getByRole('radio', { name: 'To do 2' })).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Done 0' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Filters\s*2 active/ })).toBeVisible();
  await page.getByRole('radio', { name: 'List' }).click();

  // Back closes the sheet and keeps the applied filters.
  sheet = await openSheet();
  await page.goBack();
  await expect(sheet).toBeHidden();
  await expect(rows(page)).toHaveCount(2);
  await expect(page).toHaveURL(/status=open/);

  // Reset all from the sheet, then apply.
  sheet = await openSheet();
  await sheet.getByRole('button', { name: 'Reset all' }).click();
  await sheet.getByRole('button', { name: 'Show 4 tasks' }).click();
  await expect(rows(page)).toHaveCount(4);
  await expect(page.getByRole('button', { name: 'Filters' })).toBeVisible();

  await page.setViewportSize(NARROW);
  sheet = await openSheet();
  await noHorizontalOverflow(page);
  await shot(page, '12-filters-320');
});

test('tablet and desktop keep the table layout', async ({ page }) => {
  await signIn(page, 'm-tasks-wide');
  await seed(page);
  await page.setViewportSize({ width: 768, height: 1024 });
  await expect(page.locator('[data-mobile-tasks]')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Tasks', level: 1 })).toBeVisible();
  await page.setViewportSize({ width: 1366, height: 768 });
  await expect(page.getByRole('table')).toBeVisible();
});
