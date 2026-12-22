import { expect, test } from '@playwright/test';

// Mobile UI v4, frame 04: the Inbox queue on a phone. Mail accounts can't be connected in tests, so the inbox API
// is answered from fixtures; the app's own requests and state handling are what's under test.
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

const NOW = Date.now();
const ACCOUNTS = [
  { id: 'acc-g', provider: 'google', email: 'ada@gmail.example', filterMode: 'starred', filterValue: '', lastSyncAt: NOW - 5_000, lastError: null, createdAt: NOW - 86_400_000 },
  { id: 'acc-o', provider: 'microsoft', email: 'ada@outlook.example', filterMode: 'starred', filterValue: '', lastSyncAt: NOW - 3_600_000, lastError: 'Access was revoked. Reconnect to keep syncing.', createdAt: NOW - 86_400_000 },
];
const SENDERS = ['Maya Patel', 'Search Console', 'Daniel Roy', 'Nina Shah', 'Microsoft', 'Aisha Khan', 'Omar Ali', 'Lena Park', 'Ravi Mehta'];
const LONG_SUBJECT = 'Quarterly cross-functional planning review with every appendix, stakeholder sign-off and the revised budget attached';

function fixtures() {
  const make = (i, status) => ({
    id: `${status}-${i}`,
    accountId: i % 3 === 2 ? 'acc-o' : 'acc-g',
    provider: i % 3 === 2 ? 'microsoft' : 'google',
    accountEmail: i % 3 === 2 ? 'ada@outlook.example' : 'ada@gmail.example',
    fromName: SENDERS[i % SENDERS.length],
    fromEmail: `sender${i}@example.com`,
    subject: i === 1 ? LONG_SUBJECT : `Message ${i + 1} (${status})`,
    snippet: `Body of message ${i + 1}`,
    // The second message is long enough to scroll; the first has an attachment.
    bodyText: i === 1 ? Array.from({ length: 60 }, (_, n) => `Paragraph ${n + 1} of a long message.`).join('\n\n') : `Body of message ${i + 1}`,
    attachments: i === 0 ? [{ id: 'att-1', filename: 'Client proposal.pdf', downloadUrl: '/api/inbox/attachments/att-1' }] : undefined,
    webUrl: 'https://mail.example/message',
    receivedAt: NOW - i * 3_600_000,
    status,
    taskId: null,
    unread: i === 0,
  });
  return {
    new: Array.from({ length: 9 }, (_, i) => make(i, 'new')),
    converted: Array.from({ length: 2 }, (_, i) => make(i, 'converted')),
    archived: [],
  };
}

/** Answers the inbox endpoints from fixtures. Returns counters for the requests that matter. */
async function mockInbox(page, { fail = false } = {}) {
  const data = fixtures();
  const calls = { sync: 0, list: 0, patches: [] };
  await page.route('**/api/integrations', (route) => route.fulfill({ json: { accounts: ACCOUNTS, available: { google: true, microsoft: true } } }));
  await page.route('**/api/inbox/sync', async (route) => {
    calls.sync++;
    await new Promise((r) => setTimeout(r, 300));
    await route.fulfill({ json: { synced: 1, added: 0, errors: [] } });
  });
  await page.route(/\/api\/inbox\/[^/?]+$/, async (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    const id = route.request().url().split('/').pop();
    const body = route.request().postDataJSON();
    calls.patches.push({ id, ...body });
    for (const status of ['new', 'converted', 'archived']) {
      const at = data[status].findIndex((item) => item.id === id);
      if (at >= 0) {
        const [item] = data[status].splice(at, 1);
        data[body.status].unshift({ ...item, status: body.status, taskId: body.taskId ?? null });
      }
    }
    await route.fulfill({ json: { ok: true } });
  });
  await page.route(/\/api\/inbox\?/, (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('counts')) return route.fulfill({ json: { counts: { new: data.new.length } } });
    calls.list++;
    if (fail) return route.fulfill({ status: 500, json: { error: 'The inbox is unavailable right now.' } });
    const status = url.searchParams.get('status') ?? 'new';
    return route.fulfill({ json: { items: data[status] ?? [], counts: { new: data.new.length } } });
  });
  return calls;
}

test('inbox queue on a phone: tabs, filters, sync, rows and no task button', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await signIn(page, 'mobile-inbox');
  const calls = await mockInbox(page);
  await page.goto('/app/inbox');

  const tabs = page.getByRole('tablist', { name: 'Inbox status' }).getByRole('tab');
  await expect(tabs).toHaveText(['New9', 'Converted', 'Archived']);
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
  for (const name of ['All sources', 'Sync now', 'Inbox options']) {
    const b = page.getByRole('button', { name, exact: true });
    await expect(b).toBeVisible();
    expect((await b.boundingBox()).height).toBeGreaterThanOrEqual(44);
  }
  await expect(page.getByText('Synced just now')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add inbox' })).toBeVisible();

  // Six rows first, then the rest on request. Rows name sender, subject and time.
  const rows = page.getByRole('list', { name: 'Inbox messages' }).getByRole('button');
  await expect(rows).toHaveCount(6);
  await expect(rows.first()).toHaveAccessibleName(/^Unread\. Maya Patel: Message 1 \(new\), /);
  await expect(page.getByText(LONG_SUBJECT)).toBeVisible();
  await page.getByRole('button', { name: 'View all 9 messages' }).click();
  await expect(rows).toHaveCount(9);

  // A mailbox that stopped syncing says so and offers Reconnect and Try again.
  const warning = page.getByRole('list', { name: 'Mailboxes that need attention' });
  await expect(warning).toContainText('ada@outlook.example');
  await expect(warning.getByRole('link', { name: 'Reconnect' })).toHaveAttribute('href', /\/api\/oauth\/microsoft\/start/);

  // No floating or inline Add task here.
  await expect(page.locator('[data-home-fab]')).toHaveCount(0);
  await expect(page.locator('[data-mobile-actions]')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/04-inbox-390.png` });

  // Sync now: one request per tap; the button is disabled while it runs.
  const before = calls.sync;
  const sync = page.getByRole('button', { name: 'Sync now' });
  await sync.click();
  await expect(page.getByRole('button', { name: 'Syncing…' })).toBeDisabled();
  await expect(sync).toBeEnabled();
  expect(calls.sync - before).toBe(1);

  // Filter by one mailbox (stored in the URL).
  await page.getByRole('button', { name: 'All sources' }).click();
  await page.getByRole('menuitemradio', { name: 'Outlook · ada@outlook.example' }).click();
  await expect(page).toHaveURL(/source=account%3Aacc-o/);
  await expect(rows).toHaveCount(3);
  await expect(page.getByRole('button', { name: 'ada@outlook.example' })).toBeVisible();

  // Converted tab, then a reload keeps tab and source.
  await tabs.nth(1).click();
  await expect(page).toHaveURL(/status=converted/);
  await expect(page.getByText('Nothing converted from ada@outlook.example')).toBeVisible();
  await page.reload();
  await expect(page.getByRole('tablist', { name: 'Inbox status' }).getByRole('tab').nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('button', { name: 'ada@outlook.example' })).toBeVisible();
  await page.getByRole('button', { name: 'Show all sources' }).click();
  await expect(rows).toHaveCount(2);

  // Narrow phones keep everything inside the screen.
  await page.setViewportSize({ width: 320, height: 640 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/04-inbox-320.png`, fullPage: true });
  expect(errors).toEqual([]);
});

test('opening a message and coming back restores the tab, source and scroll position', async ({ page }) => {
  await signIn(page, 'mobile-inbox-return');
  await mockInbox(page);
  await page.setViewportSize({ width: 390, height: 600 });
  await page.goto('/app/inbox');
  const rows = page.getByRole('list', { name: 'Inbox messages' }).getByRole('button');
  await page.getByRole('button', { name: 'View all 9 messages' }).click();
  await expect(rows).toHaveCount(9);
  // Scroll part-way, then open a row in the middle of the screen (clear of the header and tabs).
  await page.evaluate(() => window.scrollTo(0, 300));
  const y = await page.evaluate(() => window.scrollY);
  expect(y).toBe(300);
  let target = -1;
  for (let i = 0; i < 9 && target < 0; i++) {
    const box = await rows.nth(i).boundingBox();
    if (box.y > 120 && box.y + box.height < 480) target = i;
  }
  expect(target).toBeGreaterThanOrEqual(0);
  const subject = await rows.nth(target).evaluate((el) => el.querySelector('.line-clamp-2').textContent);

  await rows.nth(target).click();
  await expect(page.getByRole('heading', { name: subject })).toBeVisible();
  // The reader covers the queue, which stays where it was underneath.
  await expect(page.getByRole('dialog', { name: subject })).toBeVisible();

  // The phone's Back returns to the queue where it was.
  await page.goBack();
  await expect(rows).toHaveCount(9);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(y);
  await expect(page).toHaveURL(/\/app\/inbox$/);

  // So does the on-screen Back to inbox.
  await rows.nth(target).click();
  await page.getByRole('button', { name: 'Back to inbox' }).click();
  await expect(rows).toHaveCount(9);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(y);
});

test('a failed load offers Try again', async ({ page }) => {
  await signIn(page, 'mobile-inbox-error');
  await mockInbox(page, { fail: true });
  await page.goto('/app/inbox');
  await expect(page.getByText('The inbox is unavailable right now.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
});

test('message reader: full screen, sender and source, attachments, actions above the safe area', async ({ page }) => {
  await signIn(page, 'mobile-reader');
  await mockInbox(page);
  await page.goto('/app/inbox');
  const rows = page.getByRole('list', { name: 'Inbox messages' }).getByRole('button');
  await rows.first().click();

  const reader = page.getByRole('dialog', { name: 'Message 1 (new)' });
  await expect(reader).toBeVisible();
  const box = await reader.boundingBox();
  expect(Math.round(box.width)).toBe(PHONE.width);
  expect(Math.round(box.height)).toBe(PHONE.height);
  await expect(reader.getByRole('heading', { name: 'Message 1 (new)' })).toBeFocused();
  await expect(reader.getByRole('link', { name: /Open in Gmail/ })).toHaveAttribute('href', 'https://mail.example/message');
  await expect(reader.getByRole('link', { name: /Open in Gmail/ })).toHaveAttribute('target', '_blank');
  await expect(reader.getByText('Maya Patel', { exact: true })).toBeVisible();
  await expect(reader.getByText(/via Gmail \(ada@gmail.example\)/)).toBeVisible();
  await expect(reader.getByRole('list', { name: 'Attachments' }).getByRole('link', { name: 'Client proposal.pdf' })).toHaveAttribute('download', 'Client proposal.pdf');
  for (const name of ['Archive', 'Convert to task']) await expect(reader.getByRole('button', { name })).toBeInViewport({ ratio: 1 });
  // The reader covers the bottom tabs (it's modal, so they can't be reached behind it either).
  expect(await page.evaluate(() => document.elementFromPoint(195, 830)?.closest('nav[data-tabbar]') == null)).toBe(true);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/05-reader-390.png` });

  // Escape returns to the queue and to the row that opened it.
  await page.keyboard.press('Escape');
  await expect(reader).toBeHidden();
  await expect(rows.first()).toBeFocused();

  // A long message scrolls inside the reader; the actions stay on screen.
  await rows.nth(1).click();
  const long = page.getByRole('dialog', { name: /Quarterly cross-functional/ });
  await expect(long).toBeVisible();
  const scroller = long.locator('.overflow-y-auto');
  expect(await scroller.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await long.getByText('Paragraph 60 of a long message.').scrollIntoViewIfNeeded();
  await expect(long.getByText('Paragraph 60 of a long message.')).toBeInViewport();
  await expect(long.getByRole('button', { name: 'Convert to task' })).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/05-reader-long-390.png` });
  await long.getByRole('button', { name: 'Back to inbox' }).click();
  await expect(long).toBeHidden();

  // 320px: nothing spills sideways.
  await page.setViewportSize({ width: 320, height: 640 });
  await rows.nth(1).click();
  expect(await long.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.goBack();
  await expect(long).toBeHidden();
});

test('reader: cancelling a conversion keeps the message; converting and archiving update the queue once', async ({ page }) => {
  await signIn(page, 'mobile-reader-convert');
  const calls = await mockInbox(page);
  await page.goto('/app/inbox');
  const rows = page.getByRole('list', { name: 'Inbox messages' }).getByRole('button');
  const newTab = page.getByRole('tablist', { name: 'Inbox status' }).getByRole('tab').first();
  await expect(newTab).toHaveText('New9');

  await rows.first().click();
  const reader = page.getByRole('dialog', { name: 'Message 1 (new)' });
  await reader.getByRole('button', { name: 'Convert to task' }).click();
  const quick = page.getByRole('dialog', { name: 'Add task' });
  await expect(quick).toBeVisible();
  await expect(quick.getByLabel('Task')).toHaveValue('Message 1 (new)');
  // While Quick Add is open for this message, Convert can't start a second conversion.
  await expect(reader.getByRole('button', { name: 'Convert to task' })).toBeDisabled();

  // Cancel: back to the same message, nothing changed.
  await page.keyboard.press('Escape');
  await expect(quick).toBeHidden();
  await expect(reader).toBeVisible();
  await expect(reader.getByRole('button', { name: 'Convert to task' })).toBeEnabled();
  expect(calls.patches).toEqual([]);

  // Convert: one update with the new task's id; the reader closes onto the queue.
  await reader.getByRole('button', { name: 'Convert to task' }).click();
  await quick.getByRole('button', { name: 'Create task' }).click();
  await expect(reader).toBeHidden();
  await expect.poll(() => calls.patches.length).toBe(1);
  expect(calls.patches[0]).toMatchObject({ id: 'new-0', status: 'converted' });
  expect(typeof calls.patches[0].taskId).toBe('string');
  await expect(newTab).toHaveText('New8');
  await expect(page).toHaveURL(/\/app\/inbox$/);
  // The new task keeps the link back to the message.
  await expect.poll(async () => (await (await page.request.get('/api/data')).json()).tasks.find((t) => t.title === 'Message 1 (new)')?.description ?? '').toContain('https://mail.example/message');

  // Archive: returns to the queue, with Undo.
  await rows.first().click();
  const next = page.getByRole('dialog');
  await next.getByRole('button', { name: 'Archive' }).click();
  await expect(next).toBeHidden();
  await expect.poll(() => calls.patches.length).toBe(2);
  expect(calls.patches[1]).toMatchObject({ status: 'archived' });
  await expect(newTab).toHaveText('New7');
  await page.locator('[data-toaster] div').filter({ hasText: /^Archived/ }).getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => calls.patches.length).toBe(3);
  expect(calls.patches[2]).toMatchObject({ status: 'new' });
  await expect(newTab).toHaveText('New8');
});

test('custom account categories appear in Settings, Inbox filters and reading pane', async ({ page }) => {
  await signIn(page, 'mobile-inbox-labels');
  const data = fixtures();
  const labeled = [
    { ...ACCOUNTS[0], label: 'Personal' },
    { ...ACCOUNTS[1], label: 'Work' },
  ];
  await page.route('**/api/integrations', (route) => route.fulfill({ json: { accounts: labeled, available: { google: true, microsoft: true } } }));
  await page.route('**/api/integrations/acc-g', async (route) => {
    const body = route.request().postDataJSON();
    labeled[0] = { ...labeled[0], label: body.label ?? labeled[0].label };
    await route.fulfill({ json: { account: labeled[0] } });
  });
  await page.route('**/api/inbox/sync', (route) => route.fulfill({ json: { synced: 1, added: 0, errors: [] } }));
  await page.route(/\/api\/inbox\?/, (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('counts')) return route.fulfill({ json: { counts: { new: data.new.length } } });
    return route.fulfill({ json: { items: data.new, counts: { new: data.new.length } } });
  });

  // Rename an account label in Settings using a preset chip and Save label.
  await page.goto('/app/settings#integrations');
  const google = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: 'Google' }) });
  await google.getByText('Account category · Personal').click();
  await expect(google.getByLabel('Label shown in Inbox and Calendar filters')).toHaveValue('Personal');
  await google.getByRole('button', { name: 'Home', exact: true }).click();
  await google.getByRole('button', { name: 'Save label' }).click();
  await expect(page.getByText('Saved label “Home”')).toBeVisible();

  // The new category appears in Inbox filters and filters messages.
  await page.goto('/app/inbox');
  await page.getByRole('button', { name: 'All sources' }).click();
  await page.getByRole('menuitemradio', { name: 'Home', exact: true }).click();
  await expect(page).toHaveURL(/source=label%3AHome/);
  const rows = page.getByRole('list', { name: 'Inbox messages' }).getByRole('button');
  await expect(rows).toHaveCount(6);
  await rows.first().click();
  await expect(page.getByRole('dialog').getByText(/via Gmail · Home/)).toBeVisible();
});
