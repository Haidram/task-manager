import { signal } from '@preact/signals';
import { userScopedKey } from './session';
import { toast } from './store';
import { calendarUser, invalidateCalendar, verifyCalendarUser } from './calendar-privacy';

export type MailProvider = 'google' | 'microsoft';
export type ItemStatus = 'new' | 'converted' | 'archived';

export interface MailAccount {
  emailEnabled: boolean;
  calendarEnabled: boolean;
  calendarAuthorized: boolean;
  id: string;
  provider: MailProvider;
  email: string;
  /** User-defined category/label (e.g. Home, Personal, Work). */
  label?: string;
  filterMode: 'starred' | 'label';
  filterValue: string;
  lastSyncAt: number | null;
  lastError: string | null;
  createdAt: number;
}

export interface InboxItem {
  id: string;
  accountId: string;
  provider: MailProvider;
  accountEmail: string;
  fromName: string;
  fromEmail: string;
  subject: string;
  snippet: string;
  webUrl: string;
  receivedAt: number;
  status: ItemStatus;
  taskId: string | null;
  /** Provider-supplied read state, when available. */
  unread?: boolean;
  /** Full body fields are optional until the provider adapter requests them. */
  bodyText?: string;
  bodyHtml?: string;
  attachments?: InboxAttachment[];
}

export interface InboxAttachment {
  id: string;
  filename: string;
  downloadUrl: string;
  sizeBytes?: number;
}

export const PROVIDER_LABEL: Record<MailProvider, string> = { google: 'Gmail', microsoft: 'Outlook' };

export const accounts = signal<MailAccount[]>([]);
export const available = signal<Record<MailProvider, boolean>>({ google: false, microsoft: false });
export const accountsLoaded = signal(false);
export const accountsError = signal<string | null>(null);
export const syncingAccount = signal<string | null>(null);
export const items = signal<InboxItem[]>([]);
export const counts = signal<Record<ItemStatus, number>>({ new: 0, converted: 0, archived: 0 });
export const inboxLoading = signal(false);
export const inboxError = signal<string | null>(null);
export const syncing = signal(false);

/** JSON request helper. Redirects to sign-in when the session has expired. */
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    credentials: 'same-origin',
    ...init,
    headers: { accept: 'application/json', ...(init.body ? { 'content-type': 'application/json' } : {}), ...init.headers },
  });
  if (res.status === 401) {
    invalidateCalendar();
    window.location.href = `/login?next=${encodeURIComponent(location.pathname + location.search)}`;
    throw new Error('Signed out.');
  }
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status}). Try again.`);
  return data;
}

export function connectUrl(provider: MailProvider, next = '/app/inbox'): string {
  return `/api/oauth/${provider}/start?purpose=connect&next=${encodeURIComponent(next)}`;
}

export async function loadAccounts() {
  accountsError.value = null;
  try {
    const data = await api<{ user: { id: string }; accounts: MailAccount[]; available: Record<MailProvider, boolean> }>('/api/integrations');
    if (data.user?.id) verifyCalendarUser(data.user.id);
    else calendarUser.value = null;
    accounts.value = data.accounts;
    available.value = data.available;
  } catch (err) {
    calendarUser.value = null;
    const message = err instanceof Error ? err.message : 'Could not load connected accounts.';
    inboxError.value = message;
    accountsError.value = message;
  } finally {
    accountsLoaded.value = true;
  }
}

/* ----- Badge cache: the sidebar count is fetched at most every BADGE_TTL_MS per tab, per account. ----- */

const BADGE_TTL_MS = 2 * 60 * 1000;
/** Minimum gap between automatic syncs when the Inbox page opens (the server skips fresher mailboxes anyway). */
const AUTO_SYNC_MS = 2 * 60 * 1000;

function readStamp<T>(prefix: string): { at: number; v: T } | null {
  const k = userScopedKey(prefix);
  try {
    return k ? (JSON.parse(sessionStorage.getItem(k) ?? 'null') as { at: number; v: T } | null) : null;
  } catch {
    return null;
  }
}
function writeStamp(prefix: string, v: unknown) {
  const k = userScopedKey(prefix);
  try {
    if (k) sessionStorage.setItem(k, JSON.stringify({ at: Date.now(), v }));
  } catch {
    /* storage unavailable: just no caching */
  }
}
function setNewCount(n: number) {
  counts.value = { ...counts.value, new: n };
  writeStamp('tm:inbox-badge', n);
}

/** The sidebar badge: a counts-only request, cached briefly in sessionStorage. */
export async function loadBadge(force = false) {
  const cached = readStamp<number>('tm:inbox-badge');
  if (!force && cached && Date.now() - cached.at < BADGE_TTL_MS && typeof cached.v === 'number') {
    counts.value = { ...counts.value, new: cached.v };
    return;
  }
  try {
    const data = await api<{ counts: { new: number } }>('/api/inbox?counts=1');
    setNewCount(data.counts.new);
  } catch {
    /* The badge is optional; the Inbox page shows errors. */
  }
}

export async function loadInbox(status: ItemStatus = 'new') {
  inboxLoading.value = true;
  inboxError.value = null;
  try {
    const data = await api<{ items: InboxItem[]; counts: { new: number } }>(`/api/inbox?status=${status}`);
    items.value = data.items;
    setNewCount(data.counts.new);
  } catch (err) {
    inboxError.value = err instanceof Error ? err.message : 'Could not load the inbox.';
  } finally {
    inboxLoading.value = false;
  }
}

/** Rounds of a resumable sync per click/page open. Each round stays within the server's subrequest budget. */
const MAX_SYNC_ROUNDS = 4;

/**
 * Fetch new mail. Without force, the server skips mailboxes synced in the last 2 minutes, and an automatic sync on
 * page open isn't sent at all within 2 minutes of the last one in this tab. When the server stops early (`more`),
 * the next round continues; only the first round is forced, so finished mailboxes aren't fetched again.
 */
export async function syncInbox(opts: { force?: boolean; status?: ItemStatus; quiet?: boolean; auto?: boolean; accountId?: string } = {}) {
  if (syncing.value) return;
  const last = readStamp<null>('tm:inbox-synced');
  if (opts.auto && last && Date.now() - last.at < AUTO_SYNC_MS) return;
  syncing.value = true;
  syncingAccount.value = opts.accountId ?? null;
  try {
    let added = 0;
    let synced = 0;
    let errors = 0;
    let more = false;
    for (let round = 0; round < MAX_SYNC_ROUNDS; round++) {
      const res = await api<{ synced: number; added: number; more?: boolean; errors: { email: string; error: string }[] }>('/api/inbox/sync', {
        method: 'POST',
        body: JSON.stringify({ force: !!opts.force && (round === 0 || !!opts.accountId), accountId: opts.accountId }),
      });
      for (const e of res.errors) toast(`${e.email}: ${e.error}`, { kind: 'error' });
      added += res.added;
      synced += res.synced;
      errors += res.errors.length;
      more = !!res.more;
      if (!more) break;
    }
    if (!opts.accountId) writeStamp('tm:inbox-synced', null);
    if (opts.accountId && more) toast('Email sync is incomplete. Use Sync Now to continue.');
    if (!opts.quiet && synced > 0 && !errors) toast(added ? `${added} new message${added === 1 ? '' : 's'} imported` : 'Inbox is up to date');
    await Promise.all([opts.accountId ? (added ? loadBadge(true) : undefined) : loadInbox(opts.status ?? 'new'), loadAccounts()]);
  } catch (err) {
    if (!opts.quiet) toast(err instanceof Error ? err.message : 'Sync failed. Try again.', { kind: 'error' });
  } finally {
    syncingAccount.value = null;
    syncing.value = false;
  }
}

/** Move an item between New, Converted and Archived. Updates the list optimistically. */
export async function setItemStatus(id: string, status: ItemStatus, taskId: string | null = null): Promise<boolean> {
  const before = items.value;
  const beforeCounts = counts.value;
  const item = before.find((i) => i.id === id);
  items.value = before.filter((i) => i.id !== id);
  if (item) counts.value = { ...beforeCounts, [item.status]: Math.max(0, beforeCounts[item.status] - 1), [status]: beforeCounts[status] + 1 };
  writeStamp('tm:inbox-badge', counts.value.new);
  try {
    await api(`/api/inbox/${id}`, { method: 'PATCH', body: JSON.stringify({ status, taskId }) });
    return true;
  } catch (err) {
    items.value = before;
    setNewCount(beforeCounts.new);
    toast(err instanceof Error ? err.message : 'Could not update the item.', { kind: 'error' });
    return false;
  }
}

export async function updateFilter(id: string, filterMode: 'starred' | 'label', filterValue: string) {
  const res = await api<{ account: MailAccount; added: number; error: string | null }>(`/api/integrations/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ filterMode, filterValue }),
  });
  accounts.value = accounts.value.map((a) => (a.id === id ? res.account : a));
  if (res.error) toast(res.error, { kind: 'error' });
  else toast(res.added ? `Filter saved. ${res.added} message${res.added === 1 ? '' : 's'} imported.` : 'Filter saved');
}

export async function disconnect(id: string) {
  const acc = accounts.value.find((a) => a.id === id);
  await api(`/api/integrations/${id}`, { method: 'DELETE' });
  invalidateCalendar(calendarUser.value ?? undefined, id);
  accounts.value = accounts.value.filter((a) => a.id !== id);
  items.value = items.value.filter((i) => i.accountId !== id);
  toast(acc ? `Disconnected ${acc.email}` : 'Mailbox disconnected');
  await loadInbox('new');
}

export function accountDisplayLabel(account: Pick<MailAccount, 'email' | 'label'>): string {
  return account.label?.trim() || account.email.split('@')[0] || account.email;
}

export async function updateSyncSettings(id: string, settings: { emailEnabled?: boolean; calendarEnabled?: boolean; label?: string }) {
  const res = await api<{ account: MailAccount }>(`/api/integrations/${id}`, { method: 'PATCH', body: JSON.stringify(settings) });
  accounts.value = accounts.value.map((a) => (a.id === id ? res.account : a));
  if (settings.calendarEnabled === false) invalidateCalendar(calendarUser.value ?? undefined, id);
  if ('label' in settings) toast(res.account.label ? `Saved label “${res.account.label}”` : 'Account label cleared');
}
export const calendarConnectUrl = (a: MailAccount) => `/api/oauth/${a.provider}/start?purpose=calendar&account=${encodeURIComponent(a.id)}&next=/app/settings`;
