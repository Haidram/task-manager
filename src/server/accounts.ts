import { db } from './db';
import type { AccountRow } from './mail';

export const ACCOUNT_SELECT = `SELECT a.*, s.email_enabled, s.calendar_enabled, s.calendar_authorized, s.label
  FROM mail_accounts a LEFT JOIN integration_settings s ON s.account_id = a.id`;
export async function ownedAccount(userId: string, id: string) {
  return (await db()).prepare(`${ACCOUNT_SELECT} WHERE a.user_id = ? AND a.id = ?`).bind(userId, id).first<AccountRow>();
}
