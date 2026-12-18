import { expect, test } from '@playwright/test';

async function signIn(page) {
  await page.goto('/login');
  await page.locator('[data-ready="true"]').waitFor();
  await page.getByLabel('Name').fill('Ada Lovelace');
  await page.getByLabel('Email').fill(`quick-${Date.now()}@example.com`);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL(/\/app/);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
}

const dialog = (page) => page.getByRole('dialog', { name: 'Add task' });

test('quick entry parses, edits chips, creates with undo toast', async ({ page }) => {
  await signIn(page);
  await page.goto('/app/insights');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

  // Keyboard shortcut opens it on any page; the input is focused.
  await page.keyboard.press('n');
  const input = dialog(page).getByRole('combobox', { name: 'Task' });
  await expect(input).toBeFocused();
  const create = dialog(page).getByRole('button', { name: 'Create task' });
  await expect(create).toBeDisabled();

  await input.fill('Review budget Friday 2pm #work !high @me');
  const chips = dialog(page).getByRole('list', { name: 'Detected details' });
  await expect(dialog(page).getByText('Review budget', { exact: true })).toBeVisible();
  await expect(chips.getByRole('listitem')).toHaveCount(3);
  await expect(dialog(page).getByRole('button', { name: /^Date: Fri/ })).toBeVisible();
  await expect(chips).toContainText('High');
  await expect(chips).toContainText('Me');

  // Removing a chip strips that token from the input.
  await chips.getByRole('button', { name: /Remove priority/ }).click();
  await expect(input).toHaveValue('Review budget Friday 2pm #work @me');
  await expect(chips.getByRole('listitem')).toHaveCount(2);

  // Enter creates; the modal closes and an Undo toast appears.
  await input.press('Enter');
  await expect(dialog(page)).toBeHidden();
  await expect(page.getByText('Task created')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Undo' })).toBeVisible();

  await page.goto('/app/tasks');
  await expect(page.getByText('Review budget').first()).toBeVisible();
});

test('format hints stay visible while typing until each detail is detected', async ({ page }) => {
  await signIn(page);
  await page.getByRole('button', { name: 'Add task' }).first().click();
  const input = dialog(page).getByRole('combobox', { name: 'Task' });
  const hint = (name) => dialog(page).getByRole('button', { name: new RegExp(`^${name},`) });

  // Empty: all four hints show.
  for (const name of ['Date', '#Category', '!Priority', '@Assignee']) await expect(hint(name)).toBeVisible();

  // The format helper under the field appears once typing starts.
  const format = dialog(page).locator('#quick-add-format');
  await expect(format).toHaveCSS('opacity', '0');
  await input.fill('Review budget');
  await expect(format).toHaveCSS('opacity', '1');
  await expect(input).toHaveAttribute('aria-describedby', 'quick-add-format');

  // Typing a title alone keeps every hint.
  for (const name of ['Date', '#Category', '!Priority', '@Assignee']) await expect(hint(name)).toBeVisible();

  // A detected detail replaces its hint; the others remain.
  await input.fill('Review budget #work');
  await expect(hint('#Category')).toHaveCount(0);
  await expect(hint('!Priority')).toBeVisible();

  // Clicking a hint starts the token and keeps focus in the input.
  await hint('!Priority').click();
  await expect(input).toHaveValue('Review budget #work !');
  await expect(input).toBeFocused();
  await page.keyboard.type('high');
  await expect(hint('!Priority')).toHaveCount(0);
  await expect(dialog(page).getByRole('list', { name: 'Detected details' })).toContainText('High');
});

test('Escape cancels and the top bar button opens it', async ({ page }) => {
  await signIn(page);
  await page.getByRole('button', { name: 'Add task' }).first().click();
  await expect(dialog(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
  await page.keyboard.press('Control+Shift+A');
  await expect(dialog(page)).toBeVisible();
});

test('Kanban column "+" pre-sets the status', async ({ page }) => {
  await signIn(page);
  await page.goto('/app/tasks?view=kanban');
  await page.getByRole('button', { name: 'Add task to In Progress' }).click();
  await dialog(page).getByRole('combobox', { name: 'Task' }).fill('Draft spec');
  await dialog(page).getByRole('button', { name: 'Create task' }).click();
  await expect(dialog(page)).toBeHidden();
  // The task syncs in the background; poll until it lands.
  await expect.poll(async () => {
    const body = await (await page.request.get('/api/data')).json();
    return body.tasks.find((t) => t.title === 'Draft spec')?.status;
  }, { timeout: 15000 }).toBe('in_progress');
});

test('typing a token shows suggestions that can be picked from the keyboard', async ({ page }) => {
  await signIn(page);
  await page.getByRole('button', { name: 'Add task' }).first().click();
  const input = dialog(page).getByRole('combobox', { name: 'Task' });
  const list = (name) => dialog(page).getByRole('listbox', { name });

  // "#": categories, first one pre-selected; Enter accepts it and keeps typing flow.
  await input.pressSequentially('Plan launch #w');
  await expect(list('Category suggestions')).toBeVisible();
  await expect(list('Category suggestions').getByRole('option', { name: /Work/ })).toHaveAttribute('aria-selected', 'true');
  await input.press('Enter');
  await expect(input).toHaveValue('Plan launch #work ');
  await expect(dialog(page)).toBeVisible();

  // "!": Tab accepts.
  await input.pressSequentially('!h');
  await expect(list('Priority suggestions').getByRole('option')).toHaveCount(1);
  await input.press('Tab');
  await expect(input).toHaveValue('Plan launch #work !high ');
  await expect(input).toBeFocused();

  // Escape closes only the list, a second Escape closes the modal.
  await input.pressSequentially('@');
  await expect(list('Assignee suggestions')).toBeVisible();
  await input.press('Escape');
  await expect(list('Assignee suggestions')).toBeHidden();
  await expect(dialog(page)).toBeVisible();
  await input.press('Backspace');

  // Date words are suggested but not pre-selected; arrow down then Enter picks one.
  await input.pressSequentially('tom');
  await expect(list('Date suggestions')).toBeVisible();
  await expect(input).not.toHaveAttribute('aria-activedescendant');
  await input.press('ArrowDown');
  await input.press('Enter');
  await expect(input).toHaveValue('Plan launch #work !high tomorrow ');

  // Clicking an option works too.
  await input.pressSequentially('@');
  await list('Assignee suggestions').getByRole('option', { name: /Me/ }).click();
  await expect(input).toHaveValue('Plan launch #work !high tomorrow @me ');
  await expect(dialog(page).getByRole('list', { name: 'Detected details' }).getByRole('listitem')).toHaveCount(3);
  await expect(dialog(page).getByRole('button', { name: /^Date: / })).toBeVisible();

  await input.press('Escape');
  await expect(dialog(page)).toBeHidden();
});

test('Enter on a completed token creates the task instead of re-picking it', async ({ page }) => {
  await signIn(page);
  await page.getByRole('button', { name: 'Add task' }).first().click();
  const input = dialog(page).getByRole('combobox', { name: 'Task' });
  await input.pressSequentially('Review budget #work !high @me');
  await input.press('Enter');
  await expect(dialog(page)).toBeHidden();
  await expect(page.getByText('Task created')).toBeVisible();
});

test('the date picker sets a day, then a time, and rewrites the text', async ({ page }) => {
  await signIn(page);
  await page.keyboard.press('n');
  const input = dialog(page).getByRole('combobox', { name: 'Task' });
  await input.fill('Pay rent #work');

  await dialog(page).getByRole('button', { name: 'Date, pick a day and time' }).click();
  const panel = page.getByRole('menu', { name: 'Date and time' });
  await expect(panel.getByRole('menuitemradio', { name: 'Pick a date' })).toBeVisible();
  await expect(panel.getByText('Time')).toHaveCount(0);

  // Picking a day keeps the panel open for the time.
  await panel.getByRole('menuitemradio', { name: 'Tomorrow' }).click();
  await expect(input).toHaveValue('Pay rent #work tomorrow');
  await expect(panel.getByRole('menuitemradio', { name: 'Tomorrow' })).toHaveAttribute('aria-checked', 'true');
  await expect(panel.getByRole('menuitemradio', { name: 'All day' })).toHaveAttribute('aria-checked', 'true');

  // Picking a time keeps the panel open for a duration; None is a plain due time.
  await panel.getByRole('menuitemradio', { name: /^3\s?PM$/ }).click();
  await expect(input).toHaveValue('Pay rent #work tomorrow at 3pm');
  await expect(panel.getByRole('menuitemradio', { name: 'None' })).toHaveAttribute('aria-checked', 'true');

  // A duration turns it into a start and end, and closes the panel.
  await panel.getByRole('menuitemradio', { name: '45 min' }).click();
  await expect(panel).toBeHidden();
  await expect(input).toHaveValue('Pay rent #work tomorrow from 3pm to 3:45pm');
  await expect(dialog(page).getByRole('button', { name: /^Date: .*3.*–.*3:45/ })).toBeVisible();

  // Changing the day or start keeps the duration.
  await dialog(page).getByRole('button', { name: /^Date: / }).click();
  await expect(panel.getByRole('menuitemradio', { name: '45 min' })).toHaveAttribute('aria-checked', 'true');
  await panel.locator('input[type="date"]').fill('2027-01-04');
  await expect(input).toHaveValue('Pay rent #work Jan 4 2027 from 3pm to 3:45pm');
  await panel.locator('input[type="time"]').first().fill('10:15');
  await expect(input).toHaveValue('Pay rent #work Jan 4 2027 from 10:15am to 11am');

  // Or pick the end time directly.
  await panel.locator('input[type="time"]').nth(1).fill('12:30');
  await expect(panel).toBeHidden();
  await expect(input).toHaveValue('Pay rent #work Jan 4 2027 from 10:15am to 12:30pm');
  await dialog(page).getByRole('button', { name: /^Date: / }).click();
  await expect(panel.getByRole('menuitemradio', { name: /Until 12:30/ })).toHaveAttribute('aria-checked', 'true');
  await panel.getByRole('menuitemradio', { name: 'None' }).click();
  await expect(input).toHaveValue('Pay rent #work Jan 4 2027 at 10:15am');

  // Escape closes only the picker.
  await dialog(page).getByRole('button', { name: /^Date: / }).click();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(dialog(page)).toBeVisible();

  await dialog(page).getByRole('button', { name: /^Date: / }).click();
  await panel.getByRole('menuitem', { name: 'Remove date' }).click();
  await expect(input).toHaveValue('Pay rent #work');
});

test('a duration picked in quick entry creates a task with a start and end', async ({ page }) => {
  await signIn(page);
  await page.keyboard.press('n');
  const input = dialog(page).getByRole('combobox', { name: 'Task' });
  await input.fill('Standup');
  await dialog(page).getByRole('button', { name: 'Date, pick a day and time' }).click();
  const panel = page.getByRole('menu', { name: 'Date and time' });
  await panel.getByRole('menuitemradio', { name: 'Tomorrow' }).click();
  await panel.getByRole('menuitemradio', { name: /^9\s?AM$/ }).click();
  await panel.getByRole('menuitemradio', { name: '15 min' }).click();
  await expect(input).toHaveValue('Standup tomorrow from 9am to 9:15am');

  const saved = page.waitForResponse((r) => r.url().endsWith('/api/data') && r.request().method() === 'POST' && r.ok());
  await input.press('Enter');
  await saved;
  const body = await (await page.request.get('/api/data')).json();
  const task = body.tasks.find((t) => t.title === 'Standup');
  expect(new Date(task.startAt).getHours()).toBe(9);
  expect(task.dueAt - task.startAt).toBe(15 * 60_000);
});
