import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { expect, test } from '@playwright/test';

const axePath = createRequire(import.meta.url).resolve('axe-core/axe.min.js');
const shots = process.env.HOME_SHOTS;

async function addTask(page, title) {
  await page.locator('[data-home-add]').click();
  const dialog = page.getByRole('dialog', { name: 'Add task' });
  await dialog.getByLabel('Task').fill(title);
  await dialog.getByRole('button', { name: 'Create task' }).click();
  await expect(dialog).toBeHidden();
}

test('Home shares task progress, deep links, and the browser calendar cache across layouts', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const now = new Date();
  now.setDate(now.getDate() - ((now.getDay() + 5) % 7));
  now.setHours(9, 0, 0, 0);
  await page.clock.setFixedTime(now);
  await page.goto('/login');
  const origin = new URL(page.url()).origin;
  const login = await page.request.post('/api/auth/dev-login', {
    data: { name: 'Rameez Ahmed', email: `dashboard-${Date.now()}@example.com` },
    headers: { origin },
  });
  expect(login.ok()).toBe(true);
  const { user } = await login.json();
  await page.goto('/app');
  await expect(page.getByRole('heading', { name: 'Good morning, Rameez' })).toBeVisible();

  await addTask(page, 'Review project updates today 8am #Work !medium');
  await addTask(page, 'Prepare lecture notes today 12pm #Personal !high');
  await addTask(page, 'Team sync today 4pm #Work !low');
  const today = page.locator('section').filter({ has: page.getByRole('heading', { name: "Today's Tasks" }) });
  await today.getByRole('checkbox', { name: /Complete.*Review project updates/ }).click();
  await expect(today.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '33');
  await expect(today.locator('.line-through')).toHaveText('Review project updates');

  await addTask(page, 'Finalize presentation tomorrow 2pm #Work !urgent');
  await addTask(page, 'Send project report tomorrow 4pm #Work !high');
  await addTask(page, 'Project review tomorrow 11am #Work !medium');
  await addTask(page, 'Submit travel expenses yesterday 4pm #Personal !low');
  await expect(today.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '25');
  const focus = page.locator('section').filter({ has: page.getByRole('heading', { name: 'My Focus' }) });
  await expect(focus.getByRole('checkbox')).toHaveCount(2);
  await expect(focus.getByRole('button', { name: /Prepare lecture notes/ })).toHaveCount(0);

  const week = page.locator('section').filter({ has: page.getByRole('heading', { name: 'This Week' }) });
  await expect(week.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50');
  await expect(week.getByText('1 completed · 1 remaining')).toBeVisible();
  const metrics = page.locator('.home-metrics');
  await expect(metrics.getByRole('link', { name: 'This Week, 50%' })).toBeVisible();

  const eventStart = new Date(now);
  eventStart.setHours(10, 30, 0, 0);
  await page.evaluate(({ user, now, start }) => {
    const provider = 'google';
    const accountId = 'calendar-account';
    const calendarId = 'main';
    const event = {
      accountId, provider, calendarId, id: 'review-1', title: 'Client meeting', description: '',
      start: new Date(start).toISOString(), end: new Date(start + 60 * 60_000).toISOString(),
      allDay: false, timeZone: 'UTC',
    };
    for (const [from, to] of [[now - 86400000, now + 86400000], [now - 43200000, now + 3 * 86400000]]) {
      const key = (id) => `tm:calendar:v1:${JSON.stringify([user.id, accountId, provider, id, new Date(from).toISOString(), new Date(to).toISOString()])}`;
      localStorage.setItem(key('*'), JSON.stringify({ at: now, events: [], names: ['Studio'], calendarIds: [calendarId] }));
      localStorage.setItem(key(calendarId), JSON.stringify({ at: now, events: [event] }));
    }
    localStorage.setItem(`tm:calendar-display:${user.id}`, JSON.stringify({
      [JSON.stringify([provider, accountId, calendarId])]: { color: '#ad91fe', label: 'Client calendar' },
    }));
  }, { user, now: +now, start: +eventStart });
  await expect.poll(async () => {
    const response = await page.request.get('/api/data');
    return (await response.json()).tasks.length;
  }).toBe(7);
  const requests = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/api/')) requests.push(`${request.method()} ${url.pathname}`);
  });
  await page.reload();
  const schedule = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Upcoming', exact: true }) });
  await expect(schedule.getByRole('link', { name: /Client meeting.*Google Calendar.*Client calendar/ })).toHaveCount(1);
  await expect(schedule.locator('li').first()).toContainText('Client meeting');
  await expect(schedule.locator('li').nth(1)).toContainText('Prepare lecture notes');
  expect(requests).toContain('GET /api/data');
  expect(requests.every((request) => request.endsWith(' /api/data'))).toBe(true);

  const justTasks = await (await page.request.get('/api/data')).json();
  expect(justTasks.tasks.some((task) => task.title === 'Client meeting')).toBe(false);
  await expect(page.getByRole('link', { name: 'Home', exact: true })).toHaveAttribute('aria-current', 'page');
  await page.getByRole('button', { name: /Collapse sidebar/ }).click();
  await expect(page.getByRole('button', { name: /Expand sidebar/ })).toBeVisible();
  await page.getByRole('button', { name: /Expand sidebar/ }).click();

  await today.getByRole('button', { name: /Prepare lecture notes/ }).click();
  await expect(page.getByRole('dialog', { name: 'Edit task' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Plan My Day' }).click();
  await expect(page.getByRole('dialog', { name: /Plan My Day/i })).toBeVisible();
  await page.keyboard.press('Escape');
  const dismiss = page.getByRole('button', { name: 'Dismiss', exact: true });
  while (await dismiss.count()) await dismiss.first().click();
  await page.mouse.move(0, 0);
  await page.locator('#main').focus();
  await page.evaluate(() => window.scrollTo(0, 0));

  if (shots) await mkdir(shots, { recursive: true });
  for (const [width, height] of [[1280, 720], [1440, 900], [1920, 1080], [360, 800], [390, 844], [430, 932]]) {
    await page.setViewportSize({ width, height });
    await expect(page.getByRole('heading', { name: "Today's Tasks" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await expect(page.locator('[data-home-add]')).toHaveCount(1);
    if (shots) await page.screenshot({ path: `${shots}/dark-${width}x${height}.png` });
  }

  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const [theme, scheme, background] of [
      ['dark', 'light', width === 390 ? 'rgb(6, 27, 24)' : 'rgb(11, 20, 19)'],
      ['light', 'dark', 'rgb(243, 247, 245)'],
      ['system', 'dark', width === 390 ? 'rgb(6, 27, 24)' : 'rgb(11, 20, 19)'],
      ['system', 'light', 'rgb(243, 247, 245)'],
    ]) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.evaluate((theme) => {
        if (theme === 'system') document.documentElement.removeAttribute('data-theme');
        else document.documentElement.dataset.theme = theme;
      }, theme);
      await expect(page.locator('[data-home-shell]')).toHaveCSS('background-color', background);
      const dark = theme === 'dark' || (theme === 'system' && scheme === 'dark');
      await expect(page.locator('body')).toHaveCSS('color', dark ? 'rgb(240, 246, 243)' : 'rgb(17, 32, 26)');
      await page.addScriptTag({ path: axePath });
      const violations = await page.evaluate(async () => {
        const { violations } = await window.axe.run('[data-home-shell]', { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } });
        return violations.map(({ id, nodes }) => ({ id, nodes: nodes.map(({ target, failureSummary }) => ({ target, failureSummary })) }));
      });
      expect(violations, `Home accessibility at ${width}px, ${theme} theme, ${scheme} color scheme: ${JSON.stringify(violations)}`).toEqual([]);
      if (shots && theme === 'light') await page.screenshot({ path: `${shots}/light-${width}x900.png` });
    }
  }

  for (const [name, filter, task] of [
    [/^Today,/, /due=today-plan/, 'Review project updates'],
    [/^Upcoming,/, /due=custom/, 'Project review'],
    [/^Overdue,/, /due=overdue/, 'Submit travel expenses'],
    [/^This Week,/, /due=week/, 'Review project updates'],
    ['View focus tasks', /due=focus/, 'Finalize presentation'],
    ]) {
    await page.getByRole('link', { name }).click();
    await expect(page).toHaveURL(filter);
    await expect(page.getByRole('button', { name: new RegExp(`^${task}`) })).toBeVisible();
    await page.goto('/app');
  }
  await page.locator('.home-actions').getByRole('link', { name: 'Insights' }).click();
  await expect(page).toHaveURL(/\/app\/insights/);
  await page.goto('/app');
  await page.getByRole('link', { name: 'View calendar' }).click();
  await expect(page).toHaveURL(/\/app\/calendar/);
});
