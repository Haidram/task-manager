import { MicrosoftEntraId, type OAuth2Tokens } from 'arctic';
import { decrypt, encrypt, newId } from './crypto';
import { db, now } from './db';
import { client, type Provider, scopes } from './oauth';

export interface AccountRow {
  email_enabled?: number;
  calendar_enabled?: number;
  calendar_authorized?: number;
  label?: string;
  id: string;
  user_id: string;
  provider: Provider;
  email: string;
  access_token: string;
  refresh_token: string | null;
  expires_at: number;
  filter_mode: 'starred' | 'label';
  filter_value: string;
  last_sync_at: number | null;
  last_successful_sync_at?: number | null;
  last_error: string | null;
  created_at: number;
}

interface Message {
  externalId: string;
  fromName: string;
  fromEmail: string;
  subject: string;
  snippet: string;
  webUrl: string;
  receivedAt: number;
}

const MAX_MESSAGES = 25;
/** Only mail received in this window is imported, for both providers (the privacy policy says 60 days). */
const IMPORT_WINDOW_MS = 60 * 24 * 60 * 60 * 1000;
/**
 * Outbound fetches one request may spend on mail providers. The Workers Free plan allows 50 subrequests per
 * invocation; this leaves room for the OAuth exchange in the callback and for retries. A sync that runs out stops
 * early and reports `more`, and the next call carries on: already imported ids are skipped, so nothing is fetched or
 * written twice.
 */
export const SUBREQUEST_BUDGET = 40;

/** Counts outbound provider calls against SUBREQUEST_BUDGET. */
export class Budget {
  constructor(public left = SUBREQUEST_BUDGET) {}
  take(n = 1): boolean {
    if (this.left < n) return false;
    this.left -= n;
    return true;
  }
}

/** Which of these ids are already imported for an account: a lookup of at most 25 keys on the unique index. */
export type KnownIds = Set<string> | ((ids: string[]) => Promise<Set<string>>);
const knownOf = async (known: KnownIds, ids: string[]) => (known instanceof Set ? known : await known(ids));

export interface Fetched {
  messages: Message[];
  /** True when the budget ran out before every new message was fetched. */
  partial: boolean;
}
export const RECONNECT = 'Access expired or was revoked. Reconnect this mailbox.';

class ReconnectError extends Error {}

/** Public shape sent to the browser. Never includes tokens. */
export function publicAccount(a: AccountRow) {
  return {
    emailEnabled: a.email_enabled !== 0,
    calendarEnabled: a.calendar_enabled === 1,
    calendarAuthorized: a.calendar_authorized === 1,
    id: a.id,
    provider: a.provider,
    email: a.email,
    label: (a.label ?? '').trim(),
    filterMode: a.filter_mode,
    filterValue: a.filter_value,
    lastSyncAt: a.last_successful_sync_at ?? null,
    lastError: a.last_error,
    createdAt: a.created_at,
  };
}

export async function accessToken(a: AccountRow, origin: string, budget: Budget): Promise<string> {
  if (a.expires_at > now() + 60_000) return decrypt(a.access_token);
  if (!a.refresh_token) throw new ReconnectError(RECONNECT);
  budget.take();
  let tokens: OAuth2Tokens;
  try {
    const refresh = await decrypt(a.refresh_token);
    const c = client(a.provider, origin);
    tokens = c instanceof MicrosoftEntraId ? await c.refreshAccessToken(refresh, scopes('microsoft', a.calendar_authorized ? 'calendar' : 'connect')) : await c.refreshAccessToken(refresh);
  } catch {
    throw new ReconnectError(RECONNECT);
  }
  const access = tokens.accessToken();
  const expires = tokens.accessTokenExpiresAt().getTime();
  // Microsoft rotates refresh tokens; Google usually keeps the same one.
  const newRefresh = tokens.hasRefreshToken() ? await encrypt(tokens.refreshToken()) : a.refresh_token;
  const d = await db();
  await d.prepare('UPDATE mail_accounts SET access_token = ?, refresh_token = ?, expires_at = ? WHERE id = ? AND user_id = ? AND access_token = ?').bind(await encrypt(access), newRefresh, expires, a.id, a.user_id, a.access_token).run();
  return access;
}

async function api<T>(url: string, token: string): Promise<T> {
  const res = await fetch(url, { headers: { authorization: `Bearer ${token}`, accept: 'application/json' } });
  if (res.status === 401 || res.status === 403) throw new ReconnectError(RECONNECT);
  if (!res.ok) throw new Error(`Mail provider returned ${res.status}. Try again in a minute.`);
  return (await res.json()) as T;
}

function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function parseFrom(header: string): { name: string; email: string } {
  const m = header.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  if (m) return { name: (m[1] ?? '').trim(), email: (m[2] ?? '').trim() };
  return { name: '', email: header.trim() };
}

export async function fetchGmail(a: AccountRow, token: string, known: KnownIds, budget = new Budget()): Promise<Fetched> {
  budget.take();
  const q = a.filter_mode === 'label' && a.filter_value ? `label:"${a.filter_value.replace(/"/g, '')}" newer_than:60d` : 'is:starred newer_than:60d';
  const list = await api<{ messages?: { id: string }[] }>(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=${MAX_MESSAGES}&q=${encodeURIComponent(q)}`,
    token,
  );
  const listed = (list.messages ?? []).map((m) => m.id);
  const have = await knownOf(known, listed);
  const fresh = listed.filter((id) => !have.has(id));
  // Newest first; whatever doesn't fit in the budget is fetched by the next call.
  const ids = fresh.slice(0, Math.max(0, budget.left));
  budget.take(ids.length);
  const messages = await Promise.all(
    ids.map((id) =>
      api<{ id: string; snippet?: string; internalDate?: string; payload?: { headers?: { name: string; value: string }[] } }>(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=metadata&metadataHeaders=Subject&metadataHeaders=From`,
        token,
      ),
    ),
  );
  const out = messages.map((m) => {
    const header = (n: string) => m.payload?.headers?.find((h) => h.name.toLowerCase() === n)?.value ?? '';
    const from = parseFrom(header('from'));
    return {
      externalId: m.id,
      fromName: from.name,
      fromEmail: from.email,
      subject: header('subject') || '(no subject)',
      snippet: decodeEntities(m.snippet ?? ''),
      webUrl: `https://mail.google.com/mail/?authuser=${encodeURIComponent(a.email)}#all/${m.id}`,
      receivedAt: Number(m.internalDate) || now(),
    };
  });
  return { messages: out, partial: ids.length < fresh.length };
}

interface GraphMessage {
  id: string;
  subject?: string;
  bodyPreview?: string;
  webLink?: string;
  receivedDateTime?: string;
  from?: { emailAddress?: { name?: string; address?: string } };
}

export async function fetchOutlook(a: AccountRow, token: string, known: KnownIds = new Set(), budget = new Budget()): Promise<Fetched> {
  const select = '$select=id,subject,from,receivedDateTime,bodyPreview,webLink';
  const recent = `receivedDateTime ge ${new Date(now() - IMPORT_WINDOW_MS).toISOString().slice(0, 10)}T00:00:00Z`;
  let url: string;
  if (a.filter_mode === 'label' && a.filter_value) {
    const name = a.filter_value.replace(/'/g, "''");
    budget.take();
    const folders = await api<{ value: { id: string }[] }>(
      `https://graph.microsoft.com/v1.0/me/mailFolders?$filter=${encodeURIComponent(`displayName eq '${name}'`)}&$select=id`,
      token,
    );
    const folder = folders.value[0];
    if (!folder) throw new Error(`No Outlook folder named “${a.filter_value}”. Check the name in settings.`);
    url = `https://graph.microsoft.com/v1.0/me/mailFolders/${folder.id}/messages?$top=${MAX_MESSAGES}&${select}&$filter=${encodeURIComponent(recent)}`;
  } else {
    url = `https://graph.microsoft.com/v1.0/me/messages?$top=${MAX_MESSAGES}&${select}&$filter=${encodeURIComponent(`flag/flagStatus eq 'flagged' and ${recent}`)}`;
  }
  budget.take();
  const res = await api<{ value: GraphMessage[] }>(url, token);
  // Graph returns the message fields in the list itself, so new messages cost no extra calls.
  const have = await knownOf(
    known,
    res.value.map((m) => m.id),
  );
  const messages = res.value.filter((m) => !have.has(m.id)).map((m) => ({
    externalId: m.id,
    fromName: m.from?.emailAddress?.name ?? '',
    fromEmail: m.from?.emailAddress?.address ?? '',
    subject: m.subject || '(no subject)',
    snippet: m.bodyPreview ?? '',
    webUrl: m.webLink ?? '',
    receivedAt: m.receivedDateTime ? Date.parse(m.receivedDateTime) : now(),
  }));
  return { messages, partial: false };
}

/** Calls one account sync needs before it can import anything: a token refresh, a folder lookup and the list. */
const MIN_CALLS = 3;

export interface SyncResult {
  added: number;
  error: string | null;
  /** Not finished within this request's budget (or not started): call again to continue. */
  more: boolean;
}

/**
 * Fetch new matching messages for one account and store them.
 * - Only the listed ids (at most 25) are checked against what's stored, through the (account_id, external_id)
 *   unique index, instead of reading every message ever imported.
 * - Only unknown messages are fetched and inserted (INSERT OR IGNORE keeps concurrent syncs from duplicating).
 * - The account row is written once per completed sync; an unfinished one leaves `last_sync_at` alone so it stays due.
 */
export async function syncAccount(a: AccountRow, origin: string, budget = new Budget()): Promise<SyncResult> {
  if (a.email_enabled === 0) return { added: 0, error: null, more: false };
  if (budget.left < MIN_CALLS) return { added: 0, error: null, more: true };
  const d = await db();
  try {
    const token = await accessToken(a, origin, budget);
    const known = async (ids: string[]) => {
      if (!ids.length) return new Set<string>();
      const rows = await d
        .prepare('SELECT external_id FROM inbox_items WHERE account_id = ?1 AND external_id IN (SELECT value FROM json_each(?2))')
        .bind(a.id, JSON.stringify(ids))
        .all<{ external_id: string }>();
      return new Set(rows.results.map((r) => r.external_id));
    };
    const { messages: fresh, partial } = a.provider === 'google' ? await fetchGmail(a, token, known, budget) : await fetchOutlook(a, token, known, budget);
    const t = now();
    const rows = fresh.map((m) => ({
      id: newId(),
      ext: m.externalId,
      fn: m.fromName.slice(0, 200),
      fe: m.fromEmail.slice(0, 200),
      su: m.subject.slice(0, 300),
      sn: m.snippet.slice(0, 255),
      url: m.webUrl.slice(0, 1000),
      at: Number.isFinite(m.receivedAt) ? m.receivedAt : t,
    }));
    const statements: D1PreparedStatement[] = [];
    if (rows.length) {
      statements.push(
        d
          .prepare(
            `INSERT OR IGNORE INTO inbox_items (id, user_id, account_id, external_id, from_name, from_email, subject, snippet, web_url, received_at, status, created_at)
             SELECT value ->> 'id', ?1, ?2, value ->> 'ext', value ->> 'fn', value ->> 'fe', value ->> 'su', value ->> 'sn', value ->> 'url', value ->> 'at', 'new', ?3
             FROM json_each(?4)`,
          )
          .bind(a.user_id, a.id, t, JSON.stringify(rows)),
      );
    }
    if (!partial) statements.push(d.prepare('UPDATE mail_accounts SET last_sync_at = ?, last_successful_sync_at = ?, last_error = NULL WHERE id = ?').bind(t, t, a.id));
    else if (a.last_error) statements.push(d.prepare('UPDATE mail_accounts SET last_error = NULL WHERE id = ?').bind(a.id));
    const results = statements.length ? await d.batch(statements) : [];
    const added = rows.length ? Number(results[0]?.meta?.changes ?? rows.length) : 0;
    return { added, error: null, more: partial };
  } catch (err) {
    const message = err instanceof ReconnectError ? RECONNECT : err instanceof Error ? err.message : 'Sync failed. Try again.';
    await d.prepare('UPDATE mail_accounts SET last_sync_at = ?, last_error = ? WHERE id = ?').bind(now(), message, a.id).run();
    return { added: 0, error: message, more: false };
  }
}
