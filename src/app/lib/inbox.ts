import { signal } from '@preact/signals';
import { toast } from './store';

export type MailProvider = 'google' | 'microsoft';
export type ItemStatus = 'new' | 'converted' | 'archived';

export interface MailAccount {
  id: string;
  provider: MailProvider;
  email: string;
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
}

export const PROVIDER_LABEL: Record<MailProvider, string> = { google: 'Gmail', microsoft: 'Outlook' };

export const accounts = signal<MailAccount[]>([]);
export const available = signal<Record<MailProvider, boolean>>({ google: false, microsoft: false });
export const accountsLoaded = signal(false);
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
  try {
    const data = await api<{ accounts: MailAccount[]; available: Record<MailProvider, boolean> }>('/api/integrations');
    accounts.value = data.accounts;
    available.value = data.available;
  } catch (err) {
    inboxError.value = err instanceof Error ? err.message : 'Could not load mailboxes.';
  } finally {
    accountsLoaded.value = true;
  }
}

export async function loadInbox(status: ItemStatus = 'new') {
  inboxLoading.value = true;
  inboxError.value = null;
  try {
    const data = await api<{ items: InboxItem[]; counts: Record<ItemStatus, number> }>(`/api/inbox?status=${status}`);
    items.value = data.items;
    counts.value = data.counts;
  } catch (err) {
    inboxError.value = err instanceof Error ? err.message : 'Could not load the inbox.';
  } finally {
    inboxLoading.value = false;
  }
}

/** Fetch new mail. Without force, the server skips mailboxes synced in the last 2 minutes. */
export async function syncInbox(opts: { force?: boolean; status?: ItemStatus; quiet?: boolean } = {}) {
  if (syncing.value) return;
  syncing.value = true;
  try {
    const res = await api<{ synced: number; added: number; errors: { email: string; error: string }[] }>('/api/inbox/sync', {
      method: 'POST',
      body: JSON.stringify({ force: !!opts.force }),
    });
    for (const e of res.errors) toast(`${e.email}: ${e.error}`, { kind: 'error' });
    if (!opts.quiet && res.synced > 0 && !res.errors.length) toast(res.added ? `${res.added} new message${res.added === 1 ? '' : 's'} imported` : 'Inbox is up to date');
    await Promise.all([loadInbox(opts.status ?? 'new'), loadAccounts()]);
  } catch (err) {
    if (!opts.quiet) toast(err instanceof Error ? err.message : 'Sync failed. Try again.', { kind: 'error' });
  } finally {
    syncing.value = false;
  }
}

/** Move an item between New, Converted and Archived. Updates the list optimistically. */
export async function setItemStatus(id: string, status: ItemStatus, taskId: string | null = null) {
  const before = items.value;
  const beforeCounts = counts.value;
  const item = before.find((i) => i.id === id);
  items.value = before.filter((i) => i.id !== id);
  if (item) counts.value = { ...beforeCounts, [item.status]: Math.max(0, beforeCounts[item.status] - 1), [status]: beforeCounts[status] + 1 };
  try {
    await api(`/api/inbox/${id}`, { method: 'PATCH', body: JSON.stringify({ status, taskId }) });
  } catch (err) {
    items.value = before;
    counts.value = beforeCounts;
    toast(err instanceof Error ? err.message : 'Could not update the item.', { kind: 'error' });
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
  accounts.value = accounts.value.filter((a) => a.id !== id);
  items.value = items.value.filter((i) => i.accountId !== id);
  toast(acc ? `Disconnected ${acc.email}` : 'Mailbox disconnected');
  await loadInbox('new');
}
