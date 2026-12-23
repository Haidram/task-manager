import { expect, test } from '@playwright/test';
import axe from 'axe-core';

test.setTimeout(90000);
test.use({ reducedMotion: 'reduce' });

async function signIn(page) {
  await page.goto('/login');
  const response = await page.request.post('/api/auth/dev-login', {
    data: { name: 'Settings Tester', email: `settings-${crypto.randomUUID()}@example.com` },
    headers: { origin: new URL(page.url()).origin },
  });
  expect(response.ok()).toBe(true);
  const { user } = await response.json();
  const initialized = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/data' && response.request().method() === 'POST' && response.ok());
  await page.goto('/app/settings');
  await initialized;
  return user;
}

const saved = (page) => expect(page.locator('.settings-page').getByRole('status').filter({ hasText: /^Saved$/ })).toBeVisible();
const dropdown = (page, label) => page.getByRole('button', { name: new RegExp(`^${label}( |$)`) });

async function chooseOption(page, label, option) {
  await dropdown(page, label).click();
  if (page.viewportSize().width < 640) {
    await page.getByRole('dialog', { name: label, exact: true }).getByRole('button', { name: option, exact: true }).click();
  } else {
    await page.getByRole('listbox', { name: label, exact: true }).getByRole('option', { name: option, exact: true }).click();
  }
}

async function auditAccessibility(page) {
  const violations = await page.evaluate(async () => {
    const results = await window.axe.run({ runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] });
    return results.violations.map(({ id, nodes }) => ({ id, nodes: nodes.map(({ target, failureSummary }) => ({ target, failureSummary })) }));
  });
  expect(violations).toEqual([]);
}

test('preferences and category changes persist across reloads and support keyboard navigation', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page);
  await page.emulateMedia({ colorScheme: 'dark' });
  const theme = page.getByRole('radiogroup', { name: 'Theme', exact: true });
  await theme.getByRole('radio', { name: 'Light' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await theme.getByRole('radio', { name: 'Light' }).press('ArrowRight');
  await expect(theme.getByRole('radio', { name: 'Dark' })).toBeFocused();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await saved(page);
  await page.reload();
  await expect(theme.getByRole('radio', { name: 'Dark' })).toBeChecked();
  await theme.getByRole('radio', { name: 'System' }).click();
  await expect(page.locator('html')).not.toHaveAttribute('data-theme');
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(11, 20, 19)');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(243, 247, 245)');
  await saved(page);
  await page.getByRole('link', { name: 'Planning' }).click();
  await expect(page.getByRole('heading', { name: 'Planning', exact: true })).toBeFocused();
  const capacity = dropdown(page, 'Daily planning capacity');
  await capacity.press('ArrowDown');
  const capacityOptions = page.getByRole('listbox', { name: 'Daily planning capacity' });
  await capacityOptions.press('End');
  await capacityOptions.press('Enter');
  await expect(capacity).toBeFocused();
  await chooseOption(page, 'Week starts on', 'Sunday');
  await saved(page);
  await page.reload();
  await expect(capacity).toHaveText('10 hours');
  await expect(dropdown(page, 'Week starts on')).toHaveText('Sunday');
  await page.getByRole('link', { name: 'Notifications' }).click();
  const reminders = page.getByRole('switch', { name: 'Reminders', exact: true });
  if (!(await reminders.isChecked())) await reminders.click();
  await chooseOption(page, 'Default reminder', '2h before');
  await saved(page);
  await page.reload();
  await expect(dropdown(page, 'Default reminder')).toHaveText('2h before');
  // Headless Chromium on the test runner blocks native notification permission.
  await page.addInitScript(() => Object.defineProperty(Notification, 'permission', { get: () => 'granted' }));
  await page.reload();
  await expect(page.getByText('Browser permission granted')).toBeVisible();
  const browserNotifications = page.getByRole('switch', { name: 'Browser notifications' });
  await browserNotifications.click();
  await expect(browserNotifications).toHaveAttribute('aria-checked', 'true');
  await saved(page);
  const overdueAlerts = page.getByRole('switch', { name: 'Overdue alerts' });
  const unblockedAlerts = page.getByRole('switch', { name: 'Unblocked tasks' });
  const overdueBefore = await overdueAlerts.isChecked();
  const unblockedBefore = await unblockedAlerts.isChecked();
  await overdueAlerts.click();
  await unblockedAlerts.click();
  await saved(page);
  await page.reload();
  await expect(browserNotifications).toBeChecked();
  await expect(overdueAlerts).toBeChecked({ checked: !overdueBefore });
  await expect(unblockedAlerts).toBeChecked({ checked: !unblockedBefore });
  await page.getByRole('link', { name: 'Categories', exact: true }).click();
  await page.getByRole('button', { name: 'Add Category' }).click();
  await page.getByLabel('Category name').fill('Accessibility');
  await page.getByRole('dialog').getByRole('button', { name: 'Add Category' }).click();
  const actions = page.getByRole('button', { name: 'Actions for Accessibility' });
  await actions.click();
  await page.keyboard.press('Escape');
  await expect(actions).toBeFocused();
  await actions.click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await page.getByLabel('Category name').fill('Release review');
  await page.getByRole('button', { name: 'Rename', exact: true }).click();
  await page.getByRole('button', { name: 'Actions for Release review' }).click();
  await page.getByRole('menuitem', { name: 'Change colour' }).click();
  await page.getByRole('menuitemradio', { name: 'Violet' }).click();
  await saved(page);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Change colour for Release review, currently Violet' })).toBeVisible();
  await page.getByRole('button', { name: 'Actions for Release review' }).click();
  await page.getByRole('menuitem', { name: /Delete/ }).click();
  await page.getByRole('button', { name: 'Delete Category' }).click();
  await saved(page);
  await page.reload();
  await expect(page.getByText('Release review', { exact: true })).toHaveCount(0);
});

test('connected account settings announce and persist changes without background discovery', async ({ page }) => {
  page.setDefaultTimeout(15000);
  await page.setViewportSize({ width: 320, height: 900 });
  await page.emulateMedia({ colorScheme: 'dark' });
  const user = await signIn(page);
  let account = {
    id: 'settings-google', provider: 'google', email: 'settings-fixture@example.com', emailEnabled: true,
    calendarEnabled: true, calendarAuthorized: true, filterMode: 'starred', filterValue: '',
    lastSyncAt: null, lastError: null, createdAt: 1,
  };
  const updates = [];
  let discoveries = 0;
  await page.route('**/api/integrations', (route) => route.fulfill({
    json: { user, accounts: account ? [account] : [], available: { google: true, microsoft: true } },
  }));
  await page.route('**/api/integrations/settings-google', (route) => {
    if (route.request().method() === 'DELETE') {
      account = null;
      return route.fulfill({ json: { ok: true } });
    }
    const patch = route.request().postDataJSON();
    updates.push(patch);
    account = { ...account, ...patch };
    return route.fulfill({ json: { account, added: 0, error: null } });
  });
  await page.route('**/api/calendar?*', (route) => {
    discoveries++;
    return route.fulfill({ json: { userId: user.id, calendars: [], partial: false } });
  });
  await page.getByRole('link', { name: 'Integrations' }).click();
  await expect(page.getByRole('heading', { name: 'Google' })).toBeVisible();
  await chooseOption(page, 'Import filter', 'Emails in a label');
  await page.getByLabel(/label name/).fill('Release');
  await page.getByRole('button', { name: 'Save Filter' }).click();
  const status = page.getByRole('status').filter({ hasText: 'Account settings saved.' });
  await expect(status).toBeVisible();
  const emailSync = page.getByRole('switch', { name: 'Email synchronization' });
  const calendarSync = page.getByRole('switch', { name: 'Calendar synchronization' });
  await emailSync.click();
  await expect(emailSync).toHaveAttribute('aria-checked', 'false');
  await expect(status).toBeVisible();
  await calendarSync.click();
  await expect(calendarSync).toHaveAttribute('aria-checked', 'false');
  await expect(status).toBeVisible();
  await page.getByText('Account category', { exact: true }).click();
  const accountLabel = page.getByLabel(/Label shown in Inbox/);
  await accountLabel.fill('Release mailbox');
  await accountLabel.press('Enter');
  await expect.poll(() => updates.at(-1)).toEqual({ label: 'Release mailbox' });
  await expect(page.getByText('Account category · Release mailbox')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel(/label name/)).toHaveValue('Release');
  await expect(page.getByText('Account category · Release mailbox')).toBeVisible();
  await expect(page.getByRole('switch', { name: 'Email synchronization' })).not.toBeChecked();
  await expect(page.getByRole('switch', { name: 'Calendar synchronization' })).not.toBeChecked();
  expect(updates).toEqual([
    { filterMode: 'label', filterValue: 'Release' }, { emailEnabled: false },
    { calendarEnabled: false }, { label: 'Release mailbox' },
  ]);
  expect(discoveries).toBe(0);
  await page.evaluate(axe.source);
  await auditAccessibility(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

  const actions = page.getByRole('button', { name: 'Actions for settings-fixture@example.com' });
  const confirmation = page.getByRole('dialog', { name: 'Disconnect settings-fixture@example.com?' });
  await actions.click();
  await page.getByRole('menuitem', { name: 'Disconnect' }).click();
  await expect(confirmation).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(confirmation).toBeHidden();
  await expect(actions).toBeFocused();
  expect(account).not.toBeNull();
  await actions.click();
  await page.getByRole('menuitem', { name: 'Disconnect' }).click();
  await confirmation.getByRole('button', { name: 'Disconnect' }).click();
  await expect(page.getByText(/No accounts connected/)).toBeVisible();
  expect(account).toBeNull();
});

test('data actions confirm, export locally, persist and recover tasks', async ({ page }) => {
  await signIn(page);
  await page.goto('/app/settings#data');
  const writes = [];
  page.on('request', (request) => {
    if (['POST', 'DELETE'].includes(request.method())) writes.push(new URL(request.url()).pathname);
  });
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export your data' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^task-manager-\d{4}-\d{2}-\d{2}\.json$/);
  const stream = await download.createReadStream();
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  expect(JSON.parse(Buffer.concat(chunks).toString())).toHaveProperty('tasks');

  const history = page.getByRole('button', { name: 'Clear History' });
  const remove = page.getByRole('button', { name: 'Delete All Tasks' });
  for (const action of [history, remove]) {
    await action.click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(action).toBeFocused();
  }
  expect(writes.filter((path) => path === '/api/history' || path === '/api/data')).toEqual([]);

  await page.getByRole('button', { name: 'Load Sample Data' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Load Sample Data' }).click();
  await saved(page);
  const readTasks = async () => (await (await page.request.get('/api/data')).json()).tasks;
  const sample = await readTasks();
  expect(sample.length).toBeGreaterThan(0);
  expect(sample.some((task) => task.subtasks.length)).toBe(true);
  await history.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Clear History' }).click();
  await expect(page.getByRole('status').filter({ hasText: /History cleared|already empty/ })).toBeVisible();
  expect(await readTasks()).toEqual(sample);
  expect(writes.filter((path) => path === '/api/history')).toHaveLength(1);

  await remove.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete All Tasks' }).click();
  await saved(page);
  expect(await readTasks()).toEqual([]);
  await page.getByText('Removed all tasks', { exact: true }).locator('..').getByRole('button', { name: 'Undo', exact: true }).click();
  await saved(page);
  expect((await readTasks()).map((task) => task.id).sort()).toEqual(sample.map((task) => task.id).sort());
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Danger Zone' })).toBeVisible();
});

for (const [width, colorScheme] of [[320, 'dark'], [820, 'light'], [1440, 'dark']]) {
  test(`Settings reflows at ${width}px in ${colorScheme} mode`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme });
    if (width === 1440) {
      await page.addInitScript(() => Object.defineProperty(window, 'Notification', { value: undefined, configurable: true }));
    }
    await signIn(page);
    await page.evaluate(axe.source);
    for (const [hash, heading] of [
      ['appearance', 'Appearance'], ['notifications', 'Notifications'], ['planning', 'Planning'],
      ['categories', 'Categories'], ['integrations', 'Integrations'], ['data', 'Data Management'],
    ]) {
      const sectionLink = page.getByRole('navigation', { name: 'Settings sections' }).getByRole('link', { name: heading, exact: true });
      await sectionLink.click();
      await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
      if (width >= 768) await expect(sectionLink).toHaveAttribute('aria-current', 'location');
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      if (width === 1440 && hash === 'notifications') {
        await expect(page.getByText('Browser notifications are unavailable on this device.')).toBeVisible();
        await expect(page.getByRole('switch', { name: 'Browser notifications' })).toBeDisabled();
      }
      await auditAccessibility(page);
      if (hash === 'planning') {
        const capacity = dropdown(page, 'Daily planning capacity');
        expect((await capacity.boundingBox()).height).toBeGreaterThanOrEqual(44);
        await page.keyboard.press('Tab');
        await expect(capacity).toBeFocused();
        await expect(capacity).toHaveCSS('outline-style', 'solid');
        if (width === 320) {
          await chooseOption(page, 'Daily planning capacity', '10 hours');
          await expect(capacity).toHaveText('10 hours');
          await chooseOption(page, 'Week starts on', 'Sunday');
          await expect(dropdown(page, 'Week starts on')).toHaveText('Sunday');
        }
      }
      if (width === 320 && hash === 'notifications') {
        await chooseOption(page, 'Default reminder', '2h before');
        await expect(dropdown(page, 'Default reminder')).toHaveText('2h before');
      }
      if (hash === 'data') {
        const action = page.getByRole('button', { name: 'Delete All Tasks' });
        const bounds = await action.boundingBox();
        expect(bounds.height).toBeGreaterThanOrEqual(44);
        const contrast = await action.evaluate((button) => {
          const context = document.createElement('canvas').getContext('2d');
          const luminance = (color) => {
            context.fillStyle = color;
            context.fillRect(0, 0, 1, 1);
            const rgb = [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
            const linear = rgb.map((byte) => {
              const channel = byte / 255;
              return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
            });
            return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
          };
          const background = luminance(getComputedStyle(document.querySelector('section[aria-labelledby="data"]')).backgroundColor);
          const ratio = (color) => {
            const foreground = luminance(color);
            return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
          };
          const style = getComputedStyle(button);
          return { text: ratio(style.color), border: ratio(style.borderTopColor) };
        });
        expect(contrast.text).toBeGreaterThanOrEqual(4.5);
        expect(contrast.border).toBeGreaterThanOrEqual(3);
        await action.click();
        await expect(page.getByRole('dialog')).toBeVisible();
        await auditAccessibility(page);
        await page.keyboard.press('Escape');
        await expect(action).toBeFocused();
      }
      if (width === 320) {
        await page.getByRole('link', { name: /All settings/ }).click();
        await expect(page.getByRole('navigation', { name: 'Settings sections' })).toBeVisible();
      } else {
        await expect(page).toHaveURL(new RegExp(`#${hash}$`));
      }
    }
  });
}
