import { MicrosoftEntraId, type OAuth2Tokens } from 'arctic';
import { decrypt, encrypt, newId } from './crypto';
import { db, now } from './db';
import { client, type Provider, scopes } from './oauth';

export interface AccountRow {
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
const RECONNECT = 'Access expired or was revoked. Reconnect this mailbox.';

class ReconnectError extends Error {}

/** Public shape sent to the browser. Never includes tokens. */
export function publicAccount(a: AccountRow) {
  return {
    id: a.id,
    provider: a.provider,
    email: a.email,
    filterMode: a.filter_mode,
    filterValue: a.filter_value,
    lastSyncAt: a.last_sync_at,
    lastError: a.last_error,
    createdAt: a.created_at,
  };
}

async function accessToken(a: AccountRow, origin: string): Promise<string> {
  if (a.expires_at > now() + 60_000) return decrypt(a.access_token);
  if (!a.refresh_token) throw new ReconnectError(RECONNECT);
  let tokens: OAuth2Tokens;
  try {
    const refresh = await decrypt(a.refresh_token);
    const c = client(a.provider, origin);
    tokens = c instanceof MicrosoftEntraId ? await c.refreshAccessToken(refresh, scopes('microsoft', 'connect')) : await c.refreshAccessToken(refresh);
  } catch {
    throw new ReconnectError(RECONNECT);
  }
  const access = tokens.accessToken();
  const expires = tokens.accessTokenExpiresAt().getTime();
  // Microsoft rotates refresh tokens; Google usually keeps the same one.
  const newRefresh = tokens.hasRefreshToken() ? await encrypt(tokens.refreshToken()) : a.refresh_token;
  const d = await db();
  await d.prepare('UPDATE mail_accounts SET access_token = ?, refresh_token = ?, expires_at = ? WHERE id = ?').bind(await encrypt(access), newRefresh, expires, a.id).run();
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

export async function fetchGmail(a: AccountRow, token: string, known: Set<string>): Promise<Message[]> {
  const q = a.filter_mode === 'label' && a.filter_value ? `label:"${a.filter_value.replace(/"/g, '')}" newer_than:60d` : 'is:starred newer_than:60d';
  const list = await api<{ messages?: { id: string }[] }>(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=${MAX_MESSAGES}&q=${encodeURIComponent(q)}`,
    token,
  );
  const ids = (list.messages ?? []).map((m) => m.id).filter((id) => !known.has(id));
  const messages = await Promise.all(
    ids.map((id) =>
      api<{ id: string; snippet?: string; internalDate?: string; payload?: { headers?: { name: string; value: string }[] } }>(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=metadata&metadataHeaders=Subject&metadataHeaders=From`,
        token,
      ),
    ),
  );
  return messages.map((m) => {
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
}

interface GraphMessage {
  id: string;
  subject?: string;
  bodyPreview?: string;
  webLink?: string;
  receivedDateTime?: string;
  from?: { emailAddress?: { name?: string; address?: string } };
}

export async function fetchOutlook(a: AccountRow, token: string): Promise<Message[]> {
  const select = '$select=id,subject,from,receivedDateTime,bodyPreview,webLink';
  let url: string;
  if (a.filter_mode === 'label' && a.filter_value) {
    const name = a.filter_value.replace(/'/g, "''");
    const folders = await api<{ value: { id: string }[] }>(
      `https://graph.microsoft.com/v1.0/me/mailFolders?$filter=${encodeURIComponent(`displayName eq '${name}'`)}&$select=id`,
      token,
    );
    const folder = folders.value[0];
    if (!folder) throw new Error(`No Outlook folder named “${a.filter_value}”. Check the name in settings.`);
    url = `https://graph.microsoft.com/v1.0/me/mailFolders/${folder.id}/messages?$top=${MAX_MESSAGES}&${select}`;
  } else {
    url = `https://graph.microsoft.com/v1.0/me/messages?$top=${MAX_MESSAGES}&${select}&$filter=${encodeURIComponent("flag/flagStatus eq 'flagged'")}`;
  }
  const res = await api<{ value: GraphMessage[] }>(url, token);
  return res.value.map((m) => ({
    externalId: m.id,
    fromName: m.from?.emailAddress?.name ?? '',
    fromEmail: m.from?.emailAddress?.address ?? '',
    subject: m.subject || '(no subject)',
    snippet: m.bodyPreview ?? '',
    webUrl: m.webLink ?? '',
    receivedAt: m.receivedDateTime ? Date.parse(m.receivedDateTime) : now(),
  }));
}

/** Fetch new matching messages for one account and store them. Returns how many were added. */
export async function syncAccount(a: AccountRow, origin: string): Promise<{ added: number; error: string | null }> {
  const d = await db();
  try {
    const token = await accessToken(a, origin);
    const knownRows = await d.prepare('SELECT external_id FROM inbox_items WHERE account_id = ?').bind(a.id).all<{ external_id: string }>();
    const known = new Set(knownRows.results.map((r) => r.external_id));
    const messages = a.provider === 'google' ? await fetchGmail(a, token, known) : await fetchOutlook(a, token);
    const fresh = messages.filter((m) => !known.has(m.externalId));
    const t = now();
    if (fresh.length) {
      await d.batch(
        fresh.map((m) =>
          d
            .prepare(
              `INSERT OR IGNORE INTO inbox_items (id, user_id, account_id, external_id, from_name, from_email, subject, snippet, web_url, received_at, status, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?)`,
            )
            .bind(newId(), a.user_id, a.id, m.externalId, m.fromName.slice(0, 200), m.fromEmail.slice(0, 200), m.subject.slice(0, 300), m.snippet.slice(0, 255), m.webUrl.slice(0, 1000), m.receivedAt, t),
        ),
      );
    }
    await d.prepare('UPDATE mail_accounts SET last_sync_at = ?, last_error = NULL WHERE id = ?').bind(t, a.id).run();
    return { added: fresh.length, error: null };
  } catch (err) {
    const message = err instanceof ReconnectError ? RECONNECT : err instanceof Error ? err.message : 'Sync failed. Try again.';
    await d.prepare('UPDATE mail_accounts SET last_sync_at = ?, last_error = ? WHERE id = ?').bind(now(), message, a.id).run();
    return { added: 0, error: message };
  }
}
