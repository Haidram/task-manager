import { expect, test } from '@playwright/test';

test.use({ viewport: { width: 1366, height: 768 } });

async function signIn(page) {
  await page.goto('/login');
  await page.locator('[data-ready="true"]').waitFor();
  await page.getByLabel('Name').fill('Ada Lovelace');
  await page.getByLabel('Email').fill(`tasks-list-${Date.now()}@example.com`);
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

const rowOf = (page, title) => page.getByRole('row').filter({ has: page.getByRole('button', { name: title, exact: true }) });

test('the Tasks list shows a sortable table with inline status, selection and filters', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await signIn(page);
  await page.goto('/app/tasks');
  await addTask(page, 'Alpha review tomorrow 11am #work !high', 'Alpha review');
  await addTask(page, 'Beta plan friday 9am #personal !low', 'Beta plan');

  await expect(page.getByRole('heading', { name: 'Tasks', level: 1 })).toBeVisible();
  await expect(page.getByText('2 open · 0 done')).toBeVisible();
  await expect(page.getByRole('radio', { name: 'List' })).toHaveAttribute('aria-checked', 'true');

  const table = page.getByRole('table');
  for (const name of ['Task', 'Status', 'Priority', 'Due', 'Category', 'Assignee']) {
    await expect(table.getByRole('columnheader', { name })).toBeVisible();
  }
  await expect(table.getByRole('columnheader', { name: 'Due' })).toHaveAttribute('aria-sort', 'ascending');

  const alpha = rowOf(page, 'Alpha review');
  await expect(alpha).toContainText('TM-');
  await expect(alpha).toContainText('High');
  await expect(alpha).toContainText('Work');
  await expect(alpha).toContainText('Me');
  await expect(alpha).toContainText(/Tomorrow, 11\sAM/i);
  const box = await alpha.boundingBox();
  expect(Math.round(box?.height ?? 0)).toBe(65);

  // Checking a task completes it and the status pill follows.
  await alpha.getByRole('checkbox', { name: 'Complete “Alpha review”' }).click();
  await expect(alpha.getByRole('button', { name: /^Status: Done/ })).toBeVisible();
  await expect(page.getByText('1 open · 1 done')).toBeVisible();

  // The status pill is a dropdown.
  const beta = rowOf(page, 'Beta plan');
  await beta.getByRole('button', { name: /^Status: To do/ }).click();
  await page.getByRole('menuitemradio', { name: 'In progress' }).click();
  await expect(beta.getByRole('button', { name: /^Status: In progress/ })).toBeVisible();

  // Column headers sort and flip direction.
  const priority = table.getByRole('columnheader', { name: 'Priority' });
  await priority.getByRole('button').click();
  await expect(priority).toHaveAttribute('aria-sort', 'ascending');
  await expect(page.getByRole('row').nth(1)).toContainText('Alpha review');
  await priority.getByRole('button').click();
  await expect(priority).toHaveAttribute('aria-sort', 'descending');
  await expect(page.getByRole('row').nth(1)).toContainText('Beta plan');
  await expect(page).toHaveURL(/sort=priority&dir=desc/);

  // Live search, empty state and Clear filters.
  const search = page.getByRole('searchbox', { name: 'Find tasks' });
  await search.fill('beta');
  await expect(rowOf(page, 'Alpha review')).toHaveCount(0);
  await expect(beta).toBeVisible();
  await search.fill('nothing like this');
  await expect(page.getByText('No tasks match')).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters' }).first().click();
  await expect(search).toHaveValue('');
  await expect(page.getByRole('row')).toHaveCount(3);

  // Status filter.
  await page.getByRole('button', { name: 'Status: All statuses' }).click();
  await page.getByRole('menuitemradio', { name: 'Done' }).click();
  await expect(page.getByRole('row')).toHaveCount(2);
  await page.getByRole('button', { name: 'Clear filters' }).click();

  // Row menu: duplicate, then multi-select and bulk delete.
  await beta.getByRole('button', { name: 'Actions for “Beta plan”' }).click();
  await page.getByRole('menuitem', { name: 'Duplicate' }).click();
  await expect(rowOf(page, 'Beta plan (copy)')).toBeVisible();

  await page.getByRole('button', { name: 'Select tasks' }).click();
  const bar = page.getByRole('toolbar', { name: 'Bulk actions' });
  await expect(bar).toBeVisible();
  await page.getByRole('checkbox', { name: 'Select “Beta plan (copy)”' }).check();
  await expect(bar).toContainText('1 selected');
  await bar.getByRole('button', { name: 'Delete' }).click();
  await expect(rowOf(page, 'Beta plan (copy)')).toHaveCount(0);

  // Clicking a row opens the task.
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await beta.locator('td').nth(3).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');

  // The view toggle persists in the URL.
  await page.getByRole('radio', { name: 'Kanban' }).click();
  await expect(page).toHaveURL(/view=kanban/);
  await page.reload();
  await expect(page.getByRole('radio', { name: 'Kanban' })).toHaveAttribute('aria-checked', 'true');
  expect(errors).toEqual([]);
});

test('the Tasks list drops columns and then stacks rows on narrow screens', async ({ page }) => {
  await signIn(page);
  await page.goto('/app/tasks');
  await addTask(page, 'Gamma notes tomorrow 9am #work', 'Gamma notes');

  await page.setViewportSize({ width: 1050, height: 768 });
  await expect(page.getByRole('columnheader', { name: 'Assignee' })).toBeHidden();
  await expect(page.getByRole('columnheader', { name: 'Category' })).toBeVisible();

  await page.setViewportSize({ width: 900, height: 768 });
  await expect(page.getByRole('columnheader', { name: 'Category' })).toBeHidden();

  // Small tablets stack the rows as cards with the status pill.
  await page.setViewportSize({ width: 700, height: 800 });
  await expect(page.getByRole('table')).toHaveCount(0);
  const card = page.getByRole('list', { name: 'Tasks' }).getByRole('listitem').filter({ hasText: 'Gamma notes' });
  await expect(card).toContainText('To do');
  await expect(card).toContainText('Work');

  // Phones use the compact frame 10 list (covered in mobile-tasks.pw.mjs).
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(page.locator('[data-task-row]').filter({ hasText: 'Gamma notes' })).toContainText('Work');
});
