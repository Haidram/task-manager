import { expect, test } from '@playwright/test';

test.use({ viewport: { width: 1366, height: 768 } });
const SHOTS = process.env.FILTER_SHOTS;

async function signIn(page) {
  await page.goto('/login');
  await page.locator('[data-ready="true"]').waitFor();
  await page.getByLabel('Name').fill('Ada Lovelace');
  await page.getByLabel('Email').fill(`tasks-filters-${Date.now()}@example.com`);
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

/** Pick an option from one of the popover's listbox selects. */
async function choose(dialog, field, option) {
  await dialog.getByRole('button', { name: new RegExp(`^${field} `) }).click();
  await dialog.getByRole('listbox', { name: field }).getByRole('option', { name: option }).click();
}

const taskButton = (page, title) => page.getByRole('button', { name: title, exact: true });

test('the Filters popover stages edits, applies them to the URL and shows chips', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await signIn(page);
  await page.goto('/app/tasks');
  await addTask(page, 'Alpha review tomorrow 11am #work !high', 'Alpha review');
  await addTask(page, 'Beta plan friday 9am #personal !low', 'Beta plan');
  await addTask(page, 'Gamma notes !high', 'Gamma notes');

  const trigger = page.getByRole('button', { name: /^Filters/ });
  await expect(trigger).toHaveAttribute('aria-haspopup', 'dialog');
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Filters' });
  await expect(dialog).toBeVisible();
  // Focus moves into the dialog, onto the first field.
  await expect(dialog.getByRole('button', { name: 'Priority Any' })).toBeFocused();
  await expect(dialog.getByRole('button', { name: 'Show 3 tasks' })).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/filters-open.png` });

  // Staged: the count is live, the list is not filtered yet.
  await choose(dialog, 'Priority', 'High');
  await expect(dialog.getByRole('button', { name: 'Show 2 tasks' })).toBeVisible();
  await expect(taskButton(page, 'Beta plan')).toBeVisible();

  // Escape on an open listbox closes only the listbox; a second Escape discards the edits and refocuses the trigger.
  await dialog.getByRole('button', { name: /^Category / }).click();
  await page.keyboard.press('Escape');
  await expect(dialog.getByRole('listbox')).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(page).not.toHaveURL(/priority=/);

  // Reopened, the discarded edit is gone. Focus is trapped.
  await trigger.click();
  await expect(dialog.getByRole('button', { name: 'Priority Any' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Show 3 tasks' }).focus();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: 'Reset all' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: 'Show 3 tasks' })).toBeFocused();

  await choose(dialog, 'Priority', 'High');
  await choose(dialog, 'Category', /work/i);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/filters-staged.png` });
  await dialog.getByRole('button', { name: 'Show 1 task' }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/priority=high/);
  await expect(page).toHaveURL(/category=/);
  await expect(trigger).toHaveText(/Filters\s*·\s*2/);
  await expect(taskButton(page, 'Alpha review')).toBeVisible();
  await expect(taskButton(page, 'Gamma notes')).toHaveCount(0);
  const chips = page.getByRole('list', { name: 'Active filters' });
  await expect(chips.getByRole('button')).toHaveText(['Priority: High', /Category: work/i]);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/filters-applied.png` });

  // Survives a reload.
  await page.reload();
  await expect(chips.getByRole('button')).toHaveCount(2);
  await expect(taskButton(page, 'Gamma notes')).toHaveCount(0);

  // Clicking outside discards staged edits.
  await trigger.click();
  await choose(dialog, 'Priority', 'Low');
  await page.getByRole('heading', { name: 'Tasks', level: 1 }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/priority=high/);

  // Removing a chip widens the results.
  await chips.getByRole('button', { name: /Remove filter Category/ }).click();
  await expect(taskButton(page, 'Gamma notes')).toBeVisible();
  await expect(trigger).toHaveText(/Filters\s*·\s*1/);
  await expect(page).not.toHaveURL(/category=/);

  // The same filters drive the Kanban board.
  await page.getByRole('radio', { name: 'Kanban' }).click();
  await expect(page.getByText('Alpha review')).toBeVisible();
  await expect(page.getByText('Gamma notes')).toBeVisible();
  await expect(page.getByText('Beta plan')).toHaveCount(0);
  await trigger.click();
  await dialog.getByRole('button', { name: 'Reset all' }).click();
  await dialog.getByRole('button', { name: 'Show 3 tasks' }).click();
  await expect(page.getByText('Beta plan')).toBeVisible();
  await expect(trigger).toHaveText(/^Filters\s*$/);
  await expect(chips).toHaveCount(0);

  // Custom due range.
  await trigger.click();
  await choose(dialog, 'Due date', 'Custom range');
  await expect(dialog.getByLabel('From')).toBeVisible();
  await dialog.getByRole('button', { name: /^Show 1 task|^Show \d tasks/ }).click();
  await expect(page).toHaveURL(/due=custom/);
  await expect(page.getByRole('button', { name: 'Remove filter Due: Custom range' })).toBeVisible();

  expect(errors).toEqual([]);
});
