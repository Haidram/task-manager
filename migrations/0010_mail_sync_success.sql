-- Preserve successful sync time independently of the last throttled attempt.
ALTER TABLE mail_accounts ADD COLUMN last_successful_sync_at INTEGER;
UPDATE mail_accounts SET last_successful_sync_at = last_sync_at
WHERE last_sync_at IS NOT NULL AND last_error IS NULL;
