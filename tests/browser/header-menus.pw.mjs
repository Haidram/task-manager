import { expect, test } from '@playwright/test';

const LONG_NAME = 'Maximiliana Alexandra Featherstonehaugh-Montgomery';
const LONG_TITLE = 'Prepare the quarterly cross-functional planning document with every appendix and stakeholder sign-off';

async function signIn(page, viewport = { width: 1366, height: 768 }) {
  await page.setViewportSize(viewport);
  await page.goto('/login');
  await page.locator('[data-ready="true"]').waitFor();
  await page.getByLabel('Name').fill(LONG_NAME);
  await page.getByLabel('Email').fill(`header-menus-with-a-very-long-address-${Date.now()}@subdomain.example.com`);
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

async function expectInViewport(page, locator) {
  const box = await locator.boundingBox();
  const vp = page.viewportSize();
  expect(box).not.toBeNull();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(vp.width + 0.5);
  expect(box.y + box.height).toBeLessThanOrEqual(vp.height + 0.5);
  return box;
}

test('profile popover shows identity, sync status and actions; only one header popover is open', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await signIn(page);

  const account = page.getByRole('button', { name: 'Account menu' });
  await account.click();
  const menu = page.getByRole('menu', { name: 'Account' });
  await expect(menu).toBeVisible();
  await expect(menu.getByText(LONG_NAME)).toBeVisible();
  await expect(menu.getByRole('status')).toContainText(/All changes saved|Saving/);
  for (const name of ['View profile', 'Settings', 'Keyboard shortcuts', 'Sign out']) await expect(menu.getByRole('menuitem', { name })).toBeVisible();
  const box = await expectInViewport(page, menu);
  expect(box.width).toBeGreaterThanOrEqual(310);
  expect(box.width).toBeLessThanOrEqual(330);
  // Long text truncates instead of widening the panel.
  expect(await menu.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  // Anchored below its trigger.
  const trig = await account.boundingBox();
  expect(box.y).toBeGreaterThan(trig.y + trig.height - 1);

  // Arrow keys move through the items; Escape closes and returns focus.
  await expect(menu.getByRole('menuitem', { name: 'View profile' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitem', { name: 'Settings' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(account).toBeFocused();

  // Keyboard shortcuts opens the existing dialog.
  await account.click();
  await page.getByRole('menuitem', { name: 'Keyboard shortcuts' }).click();
  await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
  await page.keyboard.press('Escape');

  // Opening notifications closes the profile popover.
  await account.click();
  await expect(menu).toBeVisible();
  await page.getByRole('button', { name: /^Notifications/ }).click();
  await expect(menu).toBeHidden();
  await expect(page.getByRole('dialog', { name: 'Notifications' })).toBeVisible();
  // Outside click closes it.
  await page.mouse.click(20, 400);
  await expect(page.getByRole('dialog', { name: 'Notifications' })).toBeHidden();
  expect(errors).toEqual([]);
});

test('notifications group by task, offer inline actions, and clear with undo', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await signIn(page);
  const bell = page.getByRole('button', { name: /^Notifications/ });

  // A new account has a welcome note; removing it leaves the empty state.
  await bell.click();
  let panel = page.getByRole('dialog', { name: 'Notifications' });
  await expect(panel.getByRole('tab', { name: 'All' })).toBeFocused();
  await panel.getByRole('button', { name: 'More actions for Welcome to Task Manager' }).click();
  await page.getByRole('menuitem', { name: 'Remove notification' }).click();
  await expect(panel.getByText('You’re all caught up')).toBeVisible();
  await expect(panel.getByRole('tab', { name: 'Unread (0)' })).toBeVisible();
  await expect(panel.getByRole('tab', { name: 'All' })).toHaveAttribute('aria-selected', 'true');
  // The removed row's focus moves to a control that still exists.
  await expect(panel.getByRole('button', { name: 'Close notifications' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(bell).toBeFocused();

  // Two overdue tasks produce overdue alerts on the next reminder check (on page load).
  await addTask(page, 'Send resume yesterday 9am', 'Send resume');
  await addTask(page, `${LONG_TITLE} yesterday 10am`, LONG_TITLE);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Notifications, 2 unread' })).toBeVisible();

  await page.getByRole('button', { name: 'Notifications, 2 unread' }).click();
  panel = page.getByRole('dialog', { name: 'Notifications' });
  await expect(panel.getByRole('tab', { name: 'Unread (2)' })).toBeVisible();
  const box = await expectInViewport(page, panel);
  expect(box.width).toBeGreaterThanOrEqual(400);
  expect(box.width).toBeLessThanOrEqual(440);
  // One scroll area: the panel itself never scrolls horizontally or vertically.
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)).toBe(true);

  const row = panel.getByRole('listitem').filter({ hasText: 'Send resume' });
  await expect(row).toContainText('Overdue');
  await row.getByRole('button', { name: 'Mark done' }).click();
  await expect(row).toContainText('Completed');
  await expect(row.getByRole('button', { name: 'Mark done' })).toHaveCount(0);
  await expect(panel.getByRole('tab', { name: 'Unread (1)' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Notifications, 1 unread' })).toBeVisible();

  // Reschedule via the nested menu; the outer panel stays open.
  const long = panel.getByRole('listitem').filter({ hasText: LONG_TITLE });
  await long.getByRole('button', { name: 'Reschedule' }).click();
  await page.getByRole('menuitem', { name: /Tomorrow/ }).click();
  await expect(panel).toBeVisible();
  await expect(long).toContainText('Rescheduled');
  await expect(panel.getByRole('tab', { name: 'Unread (0)' })).toBeVisible();

  // Row menu: mark unread again.
  await long.getByRole('button', { name: `More actions for ${LONG_TITLE}` }).click();
  await page.getByRole('menuitem', { name: 'Mark as unread' }).click();
  await expect(panel.getByRole('tab', { name: 'Unread (1)' })).toBeVisible();

  // Unread tab filters.
  await panel.getByRole('tab', { name: 'Unread (1)' }).click();
  await expect(panel.getByRole('listitem').filter({ hasText: 'Send resume' })).toHaveCount(0);
  await panel.getByRole('tab', { name: 'All' }).click();

  // Clear all lives in the overflow menu and can be undone.
  await panel.getByRole('button', { name: 'More notification actions' }).click();
  await page.getByRole('menuitem', { name: 'Clear all' }).click();
  await expect(panel.getByText('You’re all caught up')).toBeVisible();
  await page.locator('div.animate-pop-in').filter({ hasText: /^Cleared \d+ notifications/ }).getByRole('button', { name: 'Undo' }).click();
  await expect(panel.getByRole('listitem').filter({ hasText: 'Send resume' })).toBeVisible();

  // Mark all as read syncs the header badge.
  await panel.getByRole('button', { name: 'Mark all as read' }).click();
  await expect(page.getByRole('button', { name: 'Notifications', exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test('on a small phone the popovers open as bottom sheets inside the viewport', async ({ page }) => {
  await signIn(page, { width: 375, height: 667 });
  await page.getByRole('button', { name: /^Notifications/ }).click();
  const panel = page.getByRole('dialog', { name: 'Notifications' });
  await page.waitForTimeout(300); // let the slide-in finish
  const box = await expectInViewport(page, panel);
  expect(Math.round(box.width)).toBe(375);
  expect(Math.round(box.y + box.height)).toBe(667);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Account menu' }).click();
  const menu = page.getByRole('menu', { name: 'Account' });
  await page.waitForTimeout(300);
  const mbox = await expectInViewport(page, menu);
  expect(Math.round(mbox.y + mbox.height)).toBe(667);
});
