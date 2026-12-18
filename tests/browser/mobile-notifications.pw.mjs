import { expect, test } from '@playwright/test';

// Mobile UI v4, frame 06: the Notifications bottom sheet on a phone, with real overdue alerts.
const PHONE = { width: 390, height: 844 };
const SHOTS = process.env.MOBILE_SHOTS;

async function signIn(page, prefix) {
  // A dev server started outside the test config shows Astro's toolbar over the bottom of the page.
  await page.addInitScript(() => {
    addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style');
      style.textContent = 'astro-dev-toolbar{display:none!important}';
      document.head.append(style);
    });
  });
  await page.setViewportSize(PHONE);
  await page.goto('/login');
  await page.locator('[data-ready="true"]').waitFor();
  await page.getByLabel('Name').fill('Ada Lovelace');
  await page.getByLabel('Email').fill(`${prefix}-${Date.now()}@example.com`);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL(/\/app/);
}

async function addTask(page, text) {
  await page.locator('[data-home-fab]').click();
  const dialog = page.getByRole('dialog', { name: 'Add task' });
  await dialog.getByLabel('Task').fill(text);
  await dialog.getByRole('button', { name: 'Create task' }).click();
  await expect(dialog).toBeHidden();
}

test('notifications sheet: one list, tabs with unread count, grouped alerts and valid actions only', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await signIn(page, 'mobile-notes');
  await addTask(page, 'Send resume yesterday 9am');
  await addTask(page, 'Cut nails yesterday 10am');
  // Overdue alerts are raised when the app checks reminders (on load and every 30 seconds).
  await page.reload();
  const bell = page.getByRole('button', { name: /^Notifications/ });
  // Two overdue alerts on top of whatever the account already had (a new account can start with a welcome note).
  await expect(bell).toHaveAccessibleName(/Notifications, \d+ unread/);
  const unreadOf = async () => Number((await bell.getAttribute('aria-label')).match(/(\d+) unread/)?.[1] ?? 0);
  const start = await unreadOf();
  expect(start).toBeGreaterThanOrEqual(2);

  await bell.click();
  const sheet = page.getByRole('dialog', { name: 'Notifications' });
  await expect(sheet).toBeVisible();
  await page.waitForTimeout(300);
  const box = await sheet.boundingBox();
  expect(Math.round(box.width)).toBe(PHONE.width);
  expect(Math.round(box.y + box.height)).toBe(PHONE.height);
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).overflow)).toBe('hidden');

  const tabs = sheet.getByRole('tablist', { name: 'Filter notifications' }).getByRole('tab');
  await expect(tabs).toHaveText(['All', `Unread ${start}`]);
  await expect(sheet.getByRole('button', { name: 'Mark all as read' })).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Notification settings' })).toBeVisible();
  // Exactly one scrolling area.
  const scrollers = await sheet.evaluate((el) => [...el.querySelectorAll('*')].filter((n) => ['auto', 'scroll'].includes(getComputedStyle(n).overflowY)).length);
  expect(scrollers).toBe(1);

  const row = sheet.getByRole('listitem').filter({ hasText: 'Send resume' });
  await expect(row).toContainText('Overdue');
  for (const name of ['Mark done', 'Reschedule', 'More actions for Send resume']) {
    const b = row.getByRole('button', { name, exact: true });
    await expect(b).toBeVisible();
    expect((await b.boundingBox()).height).toBeGreaterThanOrEqual(44);
  }
  expect(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/06-notifications-390.png` });

  // Mark done: the task is completed, the alert can no longer offer Mark done, and the counts agree with the bell.
  await row.getByRole('button', { name: 'Mark done' }).click();
  await expect(row).toContainText('Completed');
  await expect(row.getByRole('button', { name: 'Mark done' })).toHaveCount(0);
  await expect(tabs.nth(1)).toHaveText(`Unread ${start - 1}`);
  await expect(bell).toHaveAccessibleName(`Notifications, ${start - 1} unread`);

  // Unread tab, then Mark all as read.
  await tabs.nth(1).click();
  await expect(sheet.getByRole('listitem').filter({ hasText: 'Cut nails' })).toBeVisible();
  await sheet.getByRole('button', { name: 'Mark all as read' }).click();
  await expect(tabs.nth(1)).toHaveText('Unread 0');
  await expect(bell).toHaveAccessibleName('Notifications');

  // Escape closes and returns focus to the bell; Back closes too.
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(bell).toBeFocused();
  await bell.click();
  await page.goBack();
  await expect(sheet).toBeHidden();
  await expect(page).toHaveURL(/\/app$/);

  // Notification settings leaves the sheet, and Back returns to the page it was opened on.
  await bell.click();
  await sheet.getByRole('button', { name: 'Notification settings' }).click();
  await expect(page).toHaveURL(/\/app\/settings#notifications$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/app$/);
  await expect(page.getByRole('dialog', { name: 'Notifications' })).toHaveCount(0);

  await page.setViewportSize({ width: 320, height: 640 });
  await bell.click();
  await expect(sheet).toBeVisible();
  expect(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(errors).toEqual([]);
});

test('desktop keeps the anchored notifications popover', async ({ page }) => {
  await signIn(page, 'desktop-notes');
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.getByRole('button', { name: /^Notifications/ }).click();
  const panel = page.getByRole('dialog', { name: 'Notifications' });
  await expect(panel).toBeVisible();
  const box = await panel.boundingBox();
  // Anchored under the bell at its desktop width, not a full-width bottom sheet.
  expect(box.width).toBeGreaterThan(400);
  expect(box.width).toBeLessThanOrEqual(420);
  expect(box.y).toBeLessThan(120);
  await expect(panel.getByRole('tablist', { name: 'Filter notifications' }).getByRole('tab')).toHaveText(['All', /^Unread \(\d+\)$/]);
});

/** A one-finger touch drag through Chrome DevTools, so the page gets real touchstart/move/end events. */
async function touchDrag(page, x, y0, y1, steps = 8) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  await send('touchStart', y0);
  for (let i = 1; i <= steps; i++) await send('touchMove', y0 + ((y1 - y0) * i) / steps);
  await send('touchEnd', y1);
  await cdp.detach();
}

test('notifications and account sheets: swiping down closes them, a short drag springs back, the list still scrolls', async ({ browser }) => {
  test.setTimeout(90_000); // Creates several tasks before the gestures.
  const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: PHONE });
  const page = await context.newPage();
  await signIn(page, 'mobile-notes-swipe');
  for (let i = 1; i <= 6; i++) await addTask(page, `Overdue chore ${i} yesterday ${i}am`);
  await page.reload();
  const bell = page.getByRole('button', { name: /^Notifications/ });
  await expect(bell).toHaveAccessibleName(/\d+ unread/);
  const sheet = page.getByRole('dialog', { name: 'Notifications' });
  const settle = () => sheet.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));

  // A short drag on the title springs back.
  await bell.tap();
  await expect(sheet).toBeVisible();
  await settle();
  const title = await sheet.getByRole('heading', { name: 'Notifications' }).boundingBox();
  await touchDrag(page, title.x + 40, title.y + 10, title.y + 50);
  await page.waitForTimeout(300);
  await expect(sheet).toBeVisible();
  expect(await sheet.evaluate((el) => el.style.transform)).toBe('');

  // With the list scrolled down, a downward swipe on it scrolls it back instead of closing the sheet.
  const list = sheet.getByRole('tabpanel');
  if (await list.evaluate((el) => el.scrollHeight > el.clientHeight)) {
    await list.evaluate((el) => el.scrollTo(0, 80));
    const lb = await list.boundingBox();
    await touchDrag(page, lb.x + 40, lb.y + 40, lb.y + 300);
    await page.waitForTimeout(300);
    await expect(sheet).toBeVisible();
    await list.evaluate((el) => el.scrollTo(0, 0));
  }

  // A long swipe down closes it, leaves the page where it was, and returns focus to the bell.
  await touchDrag(page, title.x + 40, title.y + 10, title.y + 420);
  await expect(sheet).toBeHidden();
  await expect(page).toHaveURL(/\/app$/);
  await expect(bell).toBeFocused();
  // Nothing was marked read or removed by the gesture.
  await expect(bell).toHaveAccessibleName(/\d+ unread/);

  // The account sheet behaves the same way.
  await page.getByRole('button', { name: 'Account menu' }).tap();
  const account = page.getByRole('menu', { name: 'Account' });
  await expect(account).toBeVisible();
  await account.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  const heading = await account.getByRole('heading', { name: 'Your account' }).boundingBox();
  await touchDrag(page, heading.x + 40, heading.y + 10, heading.y + 400);
  await expect(account).toBeHidden();
  await expect(page).toHaveURL(/\/app$/);
  await context.close();
});
