import type { APIContext } from 'astro';
import { env } from 'cloudflare:workers';
import { newId, randomToken, sha256 } from './crypto';
import { db, now } from './db';
import { error } from './http';

export const SESSION_COOKIE = 'tm_session';
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const RENEW_WHEN_LEFT_MS = 15 * 24 * 60 * 60 * 1000;

export interface User {
  id: string;
  email: string;
  name: string;
}

/**
 * Who may sign in. ALLOWED_EMAILS is "*" for everyone, or a comma-separated list
 * of emails and/or "@domain.com" entries. Empty means nobody.
 */
export function isAllowed(email: string): boolean {
  const list = (env.ALLOWED_EMAILS ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (list.includes('*')) return true;
  const e = email.trim().toLowerCase();
  return list.some((entry) => (entry.startsWith('@') ? e.endsWith(entry) : e === entry));
}

/** Find or create the user for an OAuth identity, linking by verified email. */
export async function upsertUser(provider: string, providerUserId: string, email: string, name: string): Promise<User> {
  const d = await db();
  const t = now();
  const lower = email.trim().toLowerCase();
  const linked = await d
    .prepare('SELECT u.id, u.email, u.name FROM oauth_identities i JOIN users u ON u.id = i.user_id WHERE i.provider = ? AND i.provider_user_id = ?')
    .bind(provider, providerUserId)
    .first<User>();
  if (linked) {
    if (name && name !== linked.name) await d.prepare('UPDATE users SET name = ? WHERE id = ?').bind(name, linked.id).run();
    return { ...linked, name: name || linked.name };
  }
  let user = await d.prepare('SELECT id, email, name FROM users WHERE email = ?').bind(lower).first<User>();
  if (!user) {
    user = { id: newId(), email: lower, name: name || lower.split('@')[0] || lower };
    await d.prepare('INSERT INTO users (id, email, name, created_at) VALUES (?, ?, ?, ?)').bind(user.id, user.email, user.name, t).run();
  }
  await d
    .prepare('INSERT OR IGNORE INTO oauth_identities (provider, provider_user_id, user_id, created_at) VALUES (?, ?, ?, ?)')
    .bind(provider, providerUserId, user.id, t)
    .run();
  return user;
}

function cookieOptions(ctx: APIContext, maxAgeSeconds: number) {
  return {
    httpOnly: true,
    secure: ctx.url.protocol === 'https:',
    sameSite: 'lax' as const,
    path: '/',
    maxAge: maxAgeSeconds,
  };
}

export async function createSession(ctx: APIContext, userId: string): Promise<void> {
  const token = randomToken(32);
  const id = await sha256(token);
  const t = now();
  const d = await db();
  await d.prepare('INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)').bind(id, userId, t + SESSION_MS, t).run();
  ctx.cookies.set(SESSION_COOKIE, token, cookieOptions(ctx, SESSION_MS / 1000));
}

export async function getUser(ctx: APIContext): Promise<User | null> {
  const token = ctx.cookies.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const id = await sha256(token);
  const d = await db();
  const row = await d
    .prepare('SELECT u.id, u.email, u.name, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?')
    .bind(id)
    .first<User & { expires_at: number }>();
  const t = now();
  if (!row || row.expires_at < t) {
    if (row) await d.prepare('DELETE FROM sessions WHERE id = ?').bind(id).run();
    ctx.cookies.delete(SESSION_COOKIE, { path: '/' });
    return null;
  }
  // Sliding expiry: renew when less than half the lifetime is left.
  if (row.expires_at - t < RENEW_WHEN_LEFT_MS) {
    await d.prepare('UPDATE sessions SET expires_at = ? WHERE id = ?').bind(t + SESSION_MS, id).run();
    ctx.cookies.set(SESSION_COOKIE, token, cookieOptions(ctx, SESSION_MS / 1000));
  }
  return { id: row.id, email: row.email, name: row.name };
}

export async function destroySession(ctx: APIContext): Promise<void> {
  const token = ctx.cookies.get(SESSION_COOKIE)?.value;
  if (token) {
    const d = await db();
    await d.prepare('DELETE FROM sessions WHERE id = ?').bind(await sha256(token)).run();
  }
  ctx.cookies.delete(SESSION_COOKIE, { path: '/' });
}

/**
 * Permanently delete a user and every row that refers to them: tasks (subtasks and dependencies cascade), history,
 * occurrences, sync state, deletion records, categories, preferences, workspace data, mailboxes, inbox items,
 * sessions, sign-in identities and rate-limit counters. One transaction.
 */
export async function deleteUser(userId: string): Promise<void> {
  const d = await db();
  await d.batch([
    // Subtasks and dependencies cascade from tasks.
    d.prepare('DELETE FROM tasks WHERE user_id = ?').bind(userId),
    d.prepare('DELETE FROM task_events WHERE user_id = ?').bind(userId),
    d.prepare('DELETE FROM task_occurrences WHERE user_id = ?').bind(userId),
    d.prepare('DELETE FROM task_tombstones WHERE user_id = ?').bind(userId),
    d.prepare('DELETE FROM sync_state WHERE user_id = ?').bind(userId),
    d.prepare('DELETE FROM categories WHERE user_id = ?').bind(userId),
    d.prepare('DELETE FROM user_preferences WHERE user_id = ?').bind(userId),
    d.prepare('DELETE FROM user_tasks WHERE user_id = ?').bind(userId),
    d.prepare('DELETE FROM user_state WHERE user_id = ?').bind(userId),
    d.prepare('DELETE FROM inbox_items WHERE user_id = ?').bind(userId),
    d.prepare('DELETE FROM mail_accounts WHERE user_id = ?').bind(userId),
    d.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId),
    // Rate-limit counters keyed by this account (IP-keyed ones expire within a day).
    d.prepare("DELETE FROM rate_limits WHERE key IN ('state:' || ?1, 'sync:' || ?1, 'write:' || ?1, 'calendar:' || ?1)").bind(userId),
    d.prepare('DELETE FROM oauth_identities WHERE user_id = ?').bind(userId),
    d.prepare('DELETE FROM users WHERE id = ?').bind(userId),
  ]);
}

/** Use at the top of every protected endpoint: returns the user or a 401 response. */
export async function requireUser(ctx: APIContext): Promise<User | Response> {
  const user = await getUser(ctx);
  return user ?? error(401, 'Sign in to continue.');
}
