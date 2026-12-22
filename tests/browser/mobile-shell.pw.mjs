import { expect, test } from '@playwright/test';

// Mobile UI v4: shared shell (00), Home (01), Plan my day (02) and the account sheet (03).
const PHONE = { width: 390, height: 844 };
const SHOTS = process.env.MOBILE_SHOTS; // Optional folder for visual-comparison screenshots.

async function signIn(page, prefix, viewport = PHONE, name = 'Ada Lovelace') {
  await page.setViewportSize(viewport);
  await page.goto('/login');
  await page.locator('[data-ready="true"]').waitFor();
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('Email').fill(`${prefix}-${Date.now()}@example.com`);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL(/\/app/);
}

async function loadSampleData(page) {
  await page.goto('/app/settings');
  await page.getByRole('button', { name: 'Load Sample Data' }).click();
  const saved = page.waitForResponse((r) => r.url().endsWith('/api/data') && r.request().method() === 'POST' && r.ok());
  await page.getByRole('dialog').getByRole('button', { name: 'Load Sample Data' }).click();
  await saved;
}

async function addTask(page, text) {
  await page.locator('[data-home-fab]').click();
  const dialog = page.getByRole('dialog', { name: 'Add task' });
  await dialog.getByLabel('Task').fill(text);
  await dialog.getByRole('button', { name: 'Create task' }).click();
  await expect(dialog).toBeHidden();
}

/** Pins the page clock to 9 AM today, so "today" tasks have time left in the day whenever the suite runs. */
async function morning(page) {
  const d = new Date();
  d.setHours(9, 0, 0, 0);
  await page.clock.setFixedTime(d);
}

async function noHorizontalOverflow(page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

async function shot(page, name) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

test('phone shell: five labelled bottom tabs, compact header, one action policy', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await signIn(page, 'mobile-shell');

  const tabs = page.getByRole('navigation', { name: 'Main' }).getByRole('link');
  await expect(tabs).toHaveText(['Home', 'Inbox', 'Calendar', 'Tasks', 'Insights']);
  await expect(page.getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page');
  // The sidebar and drawer button are replaced on phones.
  await expect(page.getByRole('button', { name: 'Open navigation' })).toBeHidden();
  await expect(page.getByRole('complementary', { name: 'Sidebar' })).toBeHidden();
  for (const name of ['Search tasks and commands', /^Notifications/, 'Account menu']) {
    const b = page.getByRole('button', { name }).first();
    await expect(b).toBeVisible();
    const box = await b.boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
  const bar = await page.locator('nav[data-tabbar]').boundingBox();
  expect(Math.round(bar.y + bar.height)).toBe(PHONE.height);

  // Home: exactly one draggable round +, no inline button.
  const fab = page.locator('[data-home-fab]');
  await expect(fab).toBeVisible();
  const f = await fab.boundingBox();
  expect(Math.round(f.width)).toBe(56);
  expect(Math.round(PHONE.width - (f.x + f.width))).toBe(18);
  expect(Math.round(bar.y - (f.y + f.height))).toBe(16);
  await expect(page.locator('[data-mobile-actions]')).toHaveCount(0);
  await noHorizontalOverflow(page);

  // Tasks and Calendar share the inline rectangular button; Inbox and Insights have no task button.
  for (const path of ['/app/tasks', '/app/calendar']) {
    await page.goto(path);
    await expect(page.locator('[data-home-fab]')).toHaveCount(0);
    const add = page.locator('[data-mobile-actions]').getByRole('button', { name: 'Add task' });
    await expect(add).toBeVisible();
    const a = await add.boundingBox();
    expect(Math.round(a.height)).toBe(44);
    expect(a.width).toBeGreaterThanOrEqual(174);
    expect(Math.round(PHONE.width - (a.x + a.width))).toBe(18);
    expect(a.y + a.height).toBeLessThanOrEqual(bar.y);
  }
  await expect(page.getByRole('link', { name: 'Calendar' })).toHaveAttribute('aria-current', 'page');
  for (const path of ['/app/inbox', '/app/insights']) {
    await page.goto(path);
    await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
    await expect(page.locator('[data-home-fab]')).toHaveCount(0);
    await expect(page.locator('[data-mobile-actions]')).toHaveCount(0);
  }
  expect(errors).toEqual([]);
});

test('tablet and desktop keep the sidebar layout without bottom tabs', async ({ page }) => {
  await signIn(page, 'mobile-desktop', { width: 1366, height: 768 });
  await expect(page.locator('nav[data-tabbar]')).toHaveCount(0);
  await expect(page.locator('[data-home-fab]')).toHaveCount(0);
  await expect(page.getByRole('complementary', { name: 'Sidebar' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Daily progress' })).toBeVisible();
  await page.setViewportSize({ width: 768, height: 1024 });
  await expect(page.getByRole('button', { name: 'Open navigation' })).toBeVisible();
  await expect(page.locator('nav[data-tabbar]')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Daily progress' })).toBeVisible();
});

test('home on a phone: ordered sections, Up next actions, progress and an empty day', async ({ page }) => {
  await morning(page);
  await signIn(page, 'mobile-home');
  // An empty day never divides by zero.
  await expect(page.getByText('No tasks for today yet')).toBeVisible();
  await expect(page.getByRole('progressbar', { name: 'Today’s tasks completed' })).toHaveAttribute('aria-valuenow', '0');
  await expect(page.getByText('0%')).toBeVisible();

  await addTask(page, 'Finish client proposal today 11am !high');
  await addTask(page, 'Review requirements today 2pm');
  await addTask(page, 'Archive old notes today 5pm !low');

  const order = await page.locator('main').evaluate((main) => {
    const pick = (sel) => {
      const el = main.querySelector(sel);
      return el ? el.getBoundingClientRect().top : -1;
    };
    return [pick('h1'), pick('button:not([role])'), pick('[aria-label="Today’s progress"]'), pick('#m-today-heading'), pick('#m-schedule-heading')];
  });
  expect([...order].sort((a, b) => a - b)).toEqual(order);
  await expect(page.locator('main button').filter({ hasText: 'Plan my day' })).toBeVisible();

  const upNext = page.locator('li').filter({ hasText: 'UP NEXT' });
  await expect(upNext).toContainText('Finish client proposal');
  await expect(upNext).toContainText('High');
  await expect(page.getByText('0 of 3 tasks done')).toBeVisible();
  await shot(page, '01-home-390');

  // Start task, then complete it from the ring: progress updates.
  await upNext.getByRole('button', { name: 'Start task' }).click();
  await expect(upNext.getByRole('button', { name: 'Mark done' })).toBeVisible();
  await page.getByRole('checkbox', { name: 'Complete “Review requirements”' }).click();
  await expect(page.getByText('1 of 3 tasks done')).toBeVisible();
  await expect(page.getByText('33%')).toBeVisible();

  // Reschedule opens a sheet of targets.
  await upNext.getByRole('button', { name: /^Reschedule/ }).click();
  await expect(page.getByRole('menu', { name: 'Reschedule' })).toBeVisible();
  await page.keyboard.press('Escape');

  // Overflow and links stay functional.
  await page.getByRole('button', { name: 'Actions for “Finish client proposal”' }).click();
  await expect(page.getByRole('menuitem', { name: 'Open' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('link', { name: 'View all' })).toHaveAttribute('href', '/app/tasks');
  await expect(page.getByRole('link', { name: 'Calendar', exact: true }).first()).toHaveAttribute('href', '/app/calendar');
  await noHorizontalOverflow(page);

  await page.setViewportSize({ width: 320, height: 640 });
  await noHorizontalOverflow(page);
  await shot(page, '01-home-320');
});

test('home + : tap opens Quick Add, long press drags and snaps, position persists, side switch without drag', async ({ page }) => {
  await signIn(page, 'mobile-fab');
  const fab = page.locator('[data-home-fab]');
  await expect(fab).toHaveAttribute('data-side', 'right');

  // Tap.
  await fab.click();
  const dialog = page.getByRole('dialog', { name: 'Add task' });
  await expect(dialog).toBeVisible();
  // Underlying actions hide while a form is open.
  await expect(fab).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  // A quick drag (no long press) is not a move and not a tap.
  const b = await fab.boundingBox();
  await page.mouse.move(b.x + 28, b.y + 28);
  await page.mouse.down();
  await page.mouse.move(b.x - 120, b.y - 100, { steps: 4 });
  await page.mouse.up();
  await expect(fab).toHaveAttribute('data-side', 'right');

  // Long press, drag to the left half, release: snaps left and doesn't open Quick Add.
  await page.mouse.move(b.x + 28, b.y + 28);
  await page.mouse.down();
  await page.waitForTimeout(500);
  await page.mouse.move(120, 400, { steps: 8 });
  await page.mouse.move(100, 420, { steps: 2 });
  await page.mouse.up();
  await expect(fab).toHaveAttribute('data-side', 'left');
  await expect(dialog).toBeHidden();
  // It eases into place after the drop.
  await expect.poll(async () => Math.round((await fab.boundingBox()).x)).toBe(18);
  const moved = await fab.boundingBox();
  expect(moved.y).toBeLessThan(b.y - 100);

  // Survives a reload.
  await page.reload();
  await expect(fab).toHaveAttribute('data-side', 'left');
  const after = await fab.boundingBox();
  expect(Math.abs(after.y - moved.y)).toBeLessThanOrEqual(2);

  // Clamped when the viewport shrinks.
  await page.setViewportSize({ width: 360, height: 560 });
  const small = await fab.boundingBox();
  const bar = await page.locator('nav[data-tabbar]').boundingBox();
  expect(small.y + small.height).toBeLessThanOrEqual(bar.y - 15);
  await page.setViewportSize(PHONE);

  // Side switch without dragging: arrow keys, and the Settings control.
  await fab.focus();
  await page.keyboard.press('ArrowRight');
  await expect(fab).toHaveAttribute('data-side', 'right');
  await page.goto('/app/settings');
  await page.getByRole('link', { name: 'Appearance' }).click();
  await page.getByRole('radio', { name: 'Left' }).click();
  await page.goto('/app');
  await expect(fab).toHaveAttribute('data-side', 'left');

  // Content can scroll clear of the button.
  const pad = await page.locator('main').evaluate((el) => Number.parseFloat(getComputedStyle(el).paddingBottom));
  const fb = await fab.boundingBox();
  expect(pad).toBeGreaterThanOrEqual(PHONE.height - fb.y);
});

test('plan my day opens as a bottom sheet; Cancel and Back leave the schedule unchanged; Apply runs once', async ({ page }) => {
  await morning(page);
  await signIn(page, 'mobile-plan');
  await loadSampleData(page);
  await page.goto('/app');
  await page.waitForLoadState('networkidle');
  // Wait until the sample tasks have reached the server before taking the baseline.
  let before;
  await expect
    .poll(async () => {
      before = await (await page.request.get('/api/data')).json();
      return before.tasks.length;
    })
    .toBeGreaterThan(0);
  const starts = (data) => Object.fromEntries(data.tasks.map((t) => [t.id, t.startAt ?? null]));

  const open = page.locator('main button').filter({ hasText: 'Plan my day' });
  await open.click();
  const sheet = page.getByRole('dialog', { name: 'Plan my day' });
  await expect(sheet).toBeVisible();
  await sheet.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  const box = await sheet.boundingBox();
  expect(Math.round(box.width)).toBe(PHONE.width);
  expect(Math.round(box.y + box.height)).toBe(PHONE.height);
  // Task count, total duration and the date (the dialog's description repeats it for assistive tech).
  await expect(sheet.getByText(/\d+ tasks? · .+ · \w+, \w+ \d+/).last()).toBeVisible();
  for (const name of ['Cancel', 'Regenerate', 'Apply plan']) await expect(sheet.getByRole('button', { name, exact: true })).toBeInViewport();
  // The page behind doesn't scroll.
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).overflow)).toBe('hidden');
  await shot(page, '02-plan-390');

  // The mouse wheel scrolls the schedule inside the sheet.
  const body = sheet.locator('.overflow-y-auto').first();
  const scrollable = await body.evaluate((el) => el.scrollHeight > el.clientHeight);
  if (scrollable) {
    const t = await sheet.getByText('Suggested schedule').boundingBox();
    await page.mouse.move(t.x + 40, t.y + 150);
    await page.mouse.wheel(0, 300);
    await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await body.evaluate((el) => el.scrollTo(0, 0));
  }

  // Back closes the sheet and keeps the page.
  await page.goBack();
  await expect(sheet).toBeHidden();
  await expect(page).toHaveURL(/\/app$/);
  await expect(open).toBeFocused();

  await open.click();
  await sheet.getByRole('button', { name: 'Cancel' }).click();
  await expect(sheet).toBeHidden();
  await page.waitForLoadState('networkidle');
  expect(starts(await (await page.request.get('/api/data')).json())).toEqual(starts(before));

  // Apply: a burst of taps applies the plan once.
  await open.click();
  const apply = sheet.getByRole('button', { name: 'Apply plan' });
  await expect(apply).toBeEnabled();
  // Three taps in the same frame.
  await apply.evaluate((el) => {
    for (let i = 0; i < 3; i++) el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await expect(sheet).toBeHidden();
  await expect(page.getByText('Plan applied')).toHaveCount(1);
});

test('account sheet: identity, rows, Sign out apart, focus return, Back and navigation close it', async ({ page }) => {
  const LONG = 'Maximiliana Alexandra Featherstonehaugh-Montgomery';
  await signIn(page, 'mobile-account-with-a-very-long-address-for-wrapping', PHONE, LONG);
  const avatar = page.getByRole('button', { name: 'Account menu' });
  await expect(avatar).toHaveText('MF');
  await avatar.click();
  const sheet = page.getByRole('menu', { name: 'Account' });
  await expect(sheet).toBeVisible();
  await page.waitForTimeout(300);
  await expect(sheet.getByRole('heading', { name: 'Your account' })).toBeVisible();
  await expect(sheet.getByText(LONG)).toBeVisible();
  await expect(sheet.getByRole('status')).toContainText(/All changes saved|Saving/);
  await expect(sheet.getByRole('menuitem')).toHaveText(['View profile', 'Settings', 'Keyboard shortcuts', 'Trash', 'Sign out']);
  const box = await sheet.boundingBox();
  expect(Math.round(box.width)).toBe(PHONE.width);
  expect(Math.round(box.y + box.height)).toBe(PHONE.height);
  expect(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).overflow)).toBe('hidden');
  await shot(page, '03-account-390');

  // Escape closes and returns focus to the avatar.
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(avatar).toBeFocused();

  // The close button and Back both dismiss without leaving the page.
  await avatar.click();
  await sheet.getByRole('button', { name: 'Close account menu' }).click();
  await expect(sheet).toBeHidden();
  await expect(avatar).toBeFocused();
  await avatar.click();
  await page.goBack();
  await expect(sheet).toBeHidden();
  await expect(page).toHaveURL(/\/app$/);

  // Navigating closes it, and Back returns to the page it was opened on.
  await avatar.click();
  await sheet.getByRole('menuitem', { name: 'Trash' }).click();
  await expect(page).toHaveURL(/\/app\/trash$/);
  await expect(page.getByRole('menu', { name: 'Account' })).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(/\/app$/);
  await expect(page.getByRole('menu', { name: 'Account' })).toHaveCount(0);

  await page.setViewportSize({ width: 320, height: 640 });
  await avatar.click();
  await expect(sheet).toBeVisible();
  expect(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await shot(page, '03-account-320');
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

test('plan my day: swiping the sheet down closes it, a short drag springs back, content still scrolls', async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: PHONE });
  const page = await context.newPage();
  await morning(page);
  await signIn(page, 'mobile-plan-swipe');
  await loadSampleData(page);
  await page.goto('/app');
  const open = page.locator('main button').filter({ hasText: 'Plan my day' });
  const sheet = page.getByRole('dialog', { name: 'Plan my day' });
  const settle = () => sheet.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));

  // A short drag on the title springs back.
  await open.click();
  await settle();
  const title = await sheet.getByRole('heading', { name: 'Plan my day' }).last().boundingBox();
  await touchDrag(page, title.x + 40, title.y + 10, title.y + 50);
  await page.waitForTimeout(300);
  await expect(sheet).toBeVisible();
  expect(await sheet.evaluate((el) => el.style.transform)).toBe('');

  // When the schedule is scrolled down, a downward swipe scrolls it back instead of closing the sheet.
  const body = sheet.locator('.overflow-y-auto').first();
  if (await body.evaluate((el) => el.scrollHeight > el.clientHeight)) {
    await body.evaluate((el) => el.scrollTo(0, 60));
    const list = await sheet.getByText('Suggested schedule').boundingBox();
    await touchDrag(page, list.x + 40, list.y + 120, list.y + 360);
    await page.waitForTimeout(300);
    await expect(sheet).toBeVisible();
    await body.evaluate((el) => el.scrollTo(0, 0));
  }

  // A long swipe down closes it, like Cancel: the saved schedule is untouched.
  await touchDrag(page, title.x + 40, title.y + 10, title.y + 400);
  await expect(sheet).toBeHidden();
  await expect(page).toHaveURL(/\/app$/);
  await expect(page.getByText('Plan applied')).toHaveCount(0);
  await context.close();
});

test('plan edits ranges and deadlines for proposed and undated tasks only on Apply', async ({ page }) => {
  test.setTimeout(90000);
  await morning(page);
  await signIn(page, 'plan-edit', { width: 320, height: 640 });
  await addTask(page, 'Draft proposal today 4pm');
  await addTask(page, 'Review notes');
  await addTask(page, 'Send report');
  const open = page.locator('main button').filter({ hasText: 'Plan my day' });
  const plan = page.getByRole('dialog', { name: 'Plan my day' });
  const edit = page.getByRole('dialog', { name: 'Edit times' });
  const startEditing = async () => {
    await open.click();
    await plan.getByRole('button', { name: 'Edit times' }).click();
  };
  const setTime = async (label, hour) => {
    await edit.getByRole('button', { name: new RegExp(`^${label} `) }).click();
    const picker = edit.getByRole('dialog', { name: label, exact: true });
    await picker.getByRole('button', { name: 'Today' }).click();
    await picker.getByLabel('Hour').fill(String(hour));
    await picker.getByLabel('Minute').fill('00');
    await picker.getByRole('button', { name: 'PM', exact: true }).click();
    await picker.getByRole('button', { name: 'Done' }).click();
    await expect(picker).toBeHidden();
  };
  const save = edit.getByRole('button', { name: 'Save times' });
  const tasks = async () => (await (await page.request.get('/api/data')).json()).tasks;
  await expect.poll(async () => (await tasks()).length).toBe(3);
  await startEditing();
  await plan.getByRole('button', { name: 'Edit times for Draft proposal' }).click();
  await edit.getByRole('radio', { name: 'Deadline' }).click();
  await setTime('Deadline', 5);
  await save.click();
  await plan.getByRole('button', { name: 'Cancel' }).click();
  expect(new Date((await tasks()).find((t) => t.title === 'Draft proposal').dueAt).getHours()).toBe(16);

  await startEditing();
  await plan.getByRole('button', { name: 'Edit times for Draft proposal' }).click();
  await setTime('Start', 1);
  await expect(save).toBeDisabled();
  await setTime('End', 2);
  await shot(page, '02-edit-range');
  await save.click();
  await plan.getByRole('button', { name: 'Set time for Review notes' }).click();
  await setTime('Start', 3);
  await setTime('End', 4);
  await save.click();
  await plan.getByRole('button', { name: 'Set time for Send report' }).click();
  await edit.getByRole('radio', { name: 'Deadline' }).click();
  await setTime('Deadline', 5);
  await save.click();
  await plan.getByRole('button', { name: 'Done editing' }).click();
  await shot(page, '02-staged');
  await plan.getByRole('button', { name: 'Apply plan' }).click();
  await expect.poll(async () => Object.fromEntries((await tasks()).map((t) => [
    t.title, [t.startAt == null ? null : new Date(t.startAt).getHours(), new Date(t.dueAt).getHours()],
  ]))).toEqual({ 'Draft proposal': [13, 14], 'Review notes': [15, 16], 'Send report': [null, 17] });
  await startEditing();
  await plan.getByRole('button', { name: 'Edit times for Draft proposal' }).click();
  await expect(edit.getByRole('button', { name: /^Start / })).toContainText('1:00 PM');
  await expect(edit.getByRole('button', { name: /^End / })).toContainText('2:00 PM');
  await page.goBack();
  await expect(edit).toBeHidden();
  await expect(plan).toBeVisible();
});
