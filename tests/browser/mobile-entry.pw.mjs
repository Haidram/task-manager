import { expect, test } from '@playwright/test';

async function start(page, width) {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 640 });
  await page.goto('/login');
  await page.locator('[data-ready="true"]').waitFor();
  await page.getByLabel('Name').fill('Ada Lovelace');
  await page.getByLabel('Email').fill(`entry-${Date.now()}@example.com`);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL(/\/app/);
  await page.locator('[data-home-fab]').click();
  return page.getByRole('dialog', { name: 'Add task' });
}

async function pickDate(dialog, label, value) {
  await dialog.getByRole('button', { name: new RegExp(`^${label} `) }).click();
  const sheet = dialog.getByRole('dialog', { name: label });
  await sheet.getByRole('button', { name: 'Today' }).click();
  await sheet.getByLabel('Hour').fill(String(value % 12 || 12));
  await sheet.getByLabel('Minute').fill('00');
  await sheet.getByRole('button', { name: 'PM', exact: true }).click();
  if (process.env.MOBILE_SHOTS) await dialog.page().screenshot({ path: `${process.env.MOBILE_SHOTS}/date-${dialog.page().viewportSize().width}.png` });
  await sheet.getByRole('button', { name: 'Done' }).click();
}

async function checkFrame(page, frame) {
  const width = page.viewportSize().width;
  const dialog = page.locator('dialog[open]');
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(true);
  await expect(dialog.getByRole('button', { name: /Create task|Next/ })).toBeInViewport({ ratio: 1 });
  if (process.env.MOBILE_SHOTS) await page.screenshot({ path: `${process.env.MOBILE_SHOTS}/entry-${width}-${frame}.png` });
}

for (const width of [390, 320]) {
  test(`mobile entry ${width} preserves fields and validates dates`, async ({ page }) => {
    const dialog = await start(page, width);
    const input = dialog.getByLabel('Task', { exact: true });
    await expect(input).toBeFocused();
    await expect(dialog.getByRole('button', { name: 'Create task' })).toBeDisabled();
    await input.fill('Review budget Friday 2pm #work !high @me');
    await dialog.getByText('Check the detected details').click();
    await checkFrame(page, 13);
    await dialog.getByRole('button', { name: /Remove assignee/ }).click();
    await expect(input).toHaveValue('Review budget Friday 2pm #work !high');
    await dialog.getByText('Add details').click();
    await expect(dialog.getByLabel('Task title')).toHaveValue('Review budget');
    await dialog.getByLabel('Description').fill('Check vendor costs against the December forecast.');
    await checkFrame(page, 14);
    await dialog.getByLabel('Description').fill('Long description '.repeat(80));
    await dialog.getByRole('button', { name: /subtask/i }).click();
    await dialog.getByPlaceholder('Subtask').fill('Review costs');
    await dialog.getByText(/Next/).click();
    await pickDate(dialog, 'Start', 13);
    await pickDate(dialog, 'Due', 12);
    await dialog.getByRole('button', { name: 'Create task' }).click();
    await expect(dialog.getByRole('alert')).toContainText('after');
    await pickDate(dialog, 'Due', 14);
    await checkFrame(page, 15);
    await dialog.getByText('Back', { exact: true }).click();
    await expect(dialog.getByPlaceholder('Subtask')).toHaveValue('Review costs');
    await dialog.getByRole('button', { name: 'Close' }).click();
    await dialog.getByText('Keep Editing').click();
    await dialog.getByText(/Next/).click();
    await dialog.getByRole('button', { name: 'Create task' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.locator('[data-home-fab]')).toBeVisible();
  });
}

test('Back keeps the draft, category, all-day dates and dependency controls', async ({ page }) => {
  const dialog = await start(page, 390);
  await dialog.getByLabel('Task', { exact: true }).fill('Review Friday #accounting');
  await dialog.getByText('Add details').click();
  await expect(dialog.getByRole('button', { name: 'Category Accounting' })).toBeVisible();
  await dialog.getByLabel('Description').fill('Retain me');
  await dialog.getByText(/Next/).click();
  await expect(dialog.getByLabel('All day')).toBeChecked();
  const due = dialog.getByRole('button', { name: /^Due / });
  await due.click();
  const picker = dialog.getByRole('dialog', { name: 'Due' });
  await expect(picker.getByLabel('Hour')).toHaveCount(0);
  await picker.getByRole('button', { name: 'Next month' }).click();
  const day = picker.locator('[data-date]').nth(13);
  await day.click();
  await expect(day).toHaveAttribute('aria-pressed', 'true');
  await picker.getByRole('button', { name: 'Done' }).click();
  const date = await due.innerText();
  await page.goBack();
  await expect(dialog.getByLabel('Description')).toHaveValue('Retain me');
  await page.goBack();
  await expect(dialog.getByRole('button', { name: /Remove date/ })).toBeVisible();
  await dialog.getByText('Add details').click();
  await expect(dialog.getByLabel('Description')).toHaveValue('Retain me');
  await dialog.getByRole('button', { name: /dependency/i }).click();
  await expect(page.getByPlaceholder('Search tasks…')).toBeVisible();
  await page.keyboard.press('Escape');
  await dialog.getByText(/Next/).click();
  expect(await due.innerText()).toBe(date);
  await dialog.getByRole('button', { name: 'Create task' }).click();
  await expect(dialog).toBeHidden();
});

for (const detailed of [false, true]) {
  test(`failed local create retains draft and retry submits once (details ${detailed})`, async ({ page }) => {
    const dialog = await start(page, 390);
    await dialog.getByLabel('Task', { exact: true }).fill('Retain unscheduled draft');
    if (detailed) {
      await dialog.getByText('Add details').click();
      await dialog.getByText(/Next/).click();
      await expect(dialog.getByRole('button', { name: /^Reminder/ })).toBeDisabled();
    }
    // Fail the store's local snapshot once, before any write.
    await page.evaluate(() => {
      const clone = window.structuredClone;
      window.structuredClone = (value, options) => {
        if (Array.isArray(value?.tasks)) {
          window.structuredClone = clone;
          throw new Error('Snapshot failed');
        }
        return clone(value, options);
      };
    });
    await dialog.getByRole('button', { name: 'Create task' }).click();
    await expect(dialog.getByRole('alert')).toContainText('Could not create');
    await dialog.getByRole('button', { name: 'Create task' }).evaluate((button) => {
      button.click();
      button.click();
    });
    await expect(dialog).toBeHidden();
    await page.getByRole('link', { name: 'Tasks', exact: true }).last().click();
    await expect(page.locator('[data-task-list]').first().locator('[data-task-row]').filter({ hasText: 'Retain unscheduled draft' })).toHaveCount(1);
  });
}

test('ambiguous date can be inspected and removed above a reduced viewport', async ({ page }) => {
  const dialog = await start(page, 390);
  const input = dialog.getByLabel('Task', { exact: true });
  await input.fill('Plan 03/04/2030');
  await page.setViewportSize({ width: 390, height: 380 });
  await expect(dialog.getByRole('button', { name: /^Date: .*Change date/ })).toBeVisible();
  await checkFrame(page, 'keyboard');
  await dialog.getByRole('button', { name: /Remove date/ }).click();
  await expect(input).toHaveValue('Plan');
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-home-fab]')).toBeFocused();
});

test('mobile pickers select values, restore focus and cancel staged dates', async ({ page }) => {
  const dialog = await start(page, 390);
  await dialog.getByLabel('Task', { exact: true }).fill('Review Friday 2pm');
  await dialog.getByText('Add details').click();
  const priority = dialog.getByRole('button', { name: /^Priority/ });
  await priority.click();
  const picker = dialog.getByRole('dialog', { name: 'Priority' });
  await expect(picker.getByRole('button', { name: 'Medium' })).toHaveAttribute('aria-pressed', 'true');
  expect((await picker.boundingBox()).height).toBeLessThan(360);
  if (process.env.MOBILE_SHOTS) await page.screenshot({ path: `${process.env.MOBILE_SHOTS}/priority.png` });
  await picker.getByRole('button', { name: 'High' }).click();
  await expect(priority).toHaveText(/High/);
  await expect(priority).toBeFocused();
  await dialog.getByRole('button', { name: /^Assignee/ }).click();
  await page.keyboard.press('Escape');
  await dialog.getByText(/Next/).click();
  await dialog.getByRole('button', { name: /^Reminder/ }).click();
  await dialog.getByRole('button', { name: /10 min/ }).click();
  const before = await dialog.getByRole('button', { name: /^Due / }).innerText();
  await dialog.getByRole('button', { name: /^Due / }).click();
  const sheet = dialog.getByRole('dialog', { name: 'Due' });
  await sheet.getByRole('button', { name: 'Next month' }).click();
  await sheet.getByLabel('Hour').fill('13');
  await expect(sheet.getByRole('button', { name: 'Done' })).toBeDisabled();
  await sheet.getByRole('button', { name: 'Close' }).click();
  expect(await dialog.getByRole('button', { name: /^Due / }).innerText()).toBe(before);
});

test('Quick Add date, time and duration options have separate touch targets', async ({ page }) => {
  const dialog = await start(page, 320);
  await dialog.getByLabel('Task', { exact: true }).fill('Review Friday 2pm');
  const picker = dialog.getByRole('menu', { name: 'Date and time' });
  for (const width of [320, 360, 390, 430]) {
    await page.setViewportSize({ width, height: width === 320 ? 640 : 844 });
    await dialog.getByRole('button', { name: /^Date:/ }).click();
    await expect(picker).toBeVisible();
    if (process.env.MOBILE_SHOTS) await page.screenshot({ path: `${process.env.MOBILE_SHOTS}/quick-picker-${width}.png`, animations: 'disabled' });
    const overflow = await picker.locator('button').evaluateAll((buttons) =>
      buttons.filter((button) => button.scrollWidth > button.clientWidth || button.scrollHeight > button.clientHeight).map((button) => button.textContent));
    expect(overflow).toEqual([]);
    expect(await picker.evaluate((panel) => panel.scrollWidth <= panel.clientWidth)).toBe(true);
    if (width === 430) {
      await picker.getByRole('menuitemradio', { name: 'Tomorrow' }).click();
      await picker.getByRole('menuitemradio', { name: '3 PM' }).click();
      await picker.getByRole('menuitemradio', { name: '30 min' }).click();
      await expect(picker).toBeHidden();
      await expect(dialog.getByRole('button', { name: /^Date:/ })).toContainText('3:30');
      break;
    }
    await picker.getByRole('menuitem', { name: 'Done' }).click();
    await expect(picker).toBeHidden();
  }
});
