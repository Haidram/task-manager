import { useEffect, useState } from 'preact/hooks';
import { calendarConnectUrl, updateSyncSettings } from '../lib/inbox';
import { timeAgo } from '../lib/dates';
import { accounts, accountsLoaded, available, connectUrl, disconnect, loadAccounts, type MailAccount, PROVIDER_LABEL, syncInbox, syncing, updateFilter } from '../lib/inbox';
import { toast } from '../lib/store';
import { Icon } from '../ui/icons';
import { Button, buttonClass, ConfirmDialog, Skeleton } from '../ui/primitives';

const CONNECT_ERRORS: Record<string, string> = {
  calendar_permission: 'Calendar permissions were not granted. Authorize Calendar again and approve read-only access.',
  account_mismatch: 'Choose the same account as the connected mailbox when authorizing Calendar.',
  denied: 'Connection was cancelled. Try again and approve access.',
  mail_permission: 'Mail access wasn’t granted. Reconnect and keep the “Read your email” permission ticked.',
  no_refresh: 'The provider didn’t return offline access. Remove the app from your account’s connected apps, then connect again.',
  not_configured: 'This provider isn’t set up on the server yet. An admin needs to add the OAuth credentials.',
  oauth_failed: 'The connection couldn’t be completed. Try again.',
  rate_limited: 'Too many attempts. Wait a few minutes, then try again.',
  unverified: 'That account’s email address isn’t verified, so it can’t be connected.',
};

/** Settings → Integrations: connect, sync, filter and disconnect mailboxes. */
export function IntegrationsSection() {
  useEffect(() => {
    const url = new URL(window.location.href);
    const err = url.searchParams.get('error');
    if (err) {
      toast(CONNECT_ERRORS[err] ?? 'Something went wrong connecting the mailbox. Try again.', { kind: 'error' });
      url.searchParams.delete('error');
      history.replaceState(null, '', url);
    }
    void loadAccounts();
  }, []);

  const av = available.value;
  if (!accountsLoaded.value) {
    return (
      <div class="space-y-2" aria-busy="true">
        <Skeleton class="h-20 w-full" />
        <Skeleton class="h-20 w-full" />
      </div>
    );
  }

  return (
    <div class="space-y-4">
      {accounts.value.length === 0 ? (
        <p class="text-sm text-secondary">No mailboxes connected yet.</p>
      ) : (
        <ul class="space-y-3">
          {accounts.value.map((a) => (
            <AccountCard key={a.id} account={a} />
          ))}
        </ul>
      )}
      <div class="flex flex-wrap gap-2">
        {(['google', 'microsoft'] as const).map((p) =>
          av[p] ? (
            <a key={p} href={connectUrl(p, '/app/inbox')} class={buttonClass('secondary', 'md')}>
              <Icon name="plus" size={15} />
              Connect {PROVIDER_LABEL[p]}
            </a>
          ) : (
            <span key={p} class="inline-flex h-10 items-center rounded-sm border border-dashed border-divider px-4 text-sm text-mute">
              {PROVIDER_LABEL[p]}: not set up on the server
            </span>
          ),
        )}
      </div>
      <p class="text-xs text-mute">
        Access is read-only. Only the subject, sender, a short preview and a link are stored. Disconnecting deletes the stored access and all imported items.
      </p>
    </div>
  );
}

const ACCOUNT_LABEL_PRESETS = ['Home', 'Personal', 'Work', 'Client'] as const;

function AccountCard({ account }: { account: MailAccount }) {
  const [mode, setMode] = useState(account.filterMode);
  const [value, setValue] = useState(account.filterValue);
  const [label, setLabel] = useState(account.label ?? '');
  const [saving, setSaving] = useState(false);
  const [savingLabel, setSavingLabel] = useState(false);
  const [fieldError, setFieldError] = useState('');
  const [confirm, setConfirm] = useState(false);
  const isGmail = account.provider === 'google';
  const dirty = mode !== account.filterMode || (mode === 'label' && value.trim() !== account.filterValue);
  const savedLabel = (account.label ?? '').trim();
  const labelDirty = label.trim() !== savedLabel;
  const labelWord = isGmail ? 'label' : 'folder';

  useEffect(() => {
    setLabel(account.label ?? '');
  }, [account.label]);

  const saveLabel = async (e: Event) => {
    e.preventDefault();
    setSavingLabel(true);
    try {
      await updateSyncSettings(account.id, { label: label.trim().slice(0, 40) });
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not save the account label.', { kind: 'error' });
    } finally {
      setSavingLabel(false);
    }
  };

  const save = async (e: Event) => {
    e.preventDefault();
    if (mode === 'label' && !value.trim()) {
      setFieldError(`Enter the ${labelWord} name, exactly as it appears in ${PROVIDER_LABEL[account.provider]}.`);
      return;
    }
    setFieldError('');
    setSaving(true);
    try {
      await updateFilter(account.id, mode, value.trim());
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not save the filter.', { kind: 'error' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <li class="rounded-md border border-divider p-4">
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div class="flex min-w-0 items-center gap-3">
          <span class="inline-flex size-10 shrink-0 items-center justify-center rounded-[12px] bg-accent-soft text-accent">
            <Icon name="mail" size={18} />
          </span>
          <div class="min-w-0">
            <div class="flex flex-wrap items-center gap-2">
              <p class="truncate text-sm font-semibold">{account.email}</p>
              {savedLabel && (
                <span class="inline-flex h-5 shrink-0 items-center rounded-full bg-accent-soft px-2 text-[11px] font-semibold text-accent">
                  {savedLabel}
                </span>
              )}
            </div>
            <p class="text-xs text-secondary">
              {PROVIDER_LABEL[account.provider]} · {account.lastSyncAt ? `Synced ${timeAgo(account.lastSyncAt)}` : 'Not synced yet'}
            </p>
          </div>
        </div>
        <div class="flex gap-2">
          {account.lastError ? (
            <a href={connectUrl(account.provider, '/app/settings')} class={buttonClass('primary', 'sm')}>
              Reconnect
            </a>
          ) : (
            <Button size="sm" icon="refresh" disabled={syncing.value} onClick={() => syncInbox({ force: true })}>
              {syncing.value ? 'Syncing…' : 'Sync Now'}
            </Button>
          )}
          <Button size="sm" variant="ghost" class="text-danger hover:text-danger" onClick={() => setConfirm(true)}>
            Disconnect
          </Button>
        </div>
      </div>
      {account.lastError && (
        <p role="alert" class="mt-3 flex items-center gap-1.5 text-sm text-danger">
          <Icon name="alert" size={14} />
          {account.lastError}
        </p>
      )}
      <fieldset class="mt-4 flex flex-wrap items-center gap-4 text-sm">
        <legend class="sr-only">Synchronization for {account.email}</legend>
        <label class="flex items-center gap-2"><input type="checkbox" checked={account.emailEnabled !== false} disabled={saving} onChange={async (e) => {
          const emailEnabled = e.currentTarget.checked; setSaving(true);
          try { await updateSyncSettings(account.id, { emailEnabled }); } catch (err) { toast(String(err), { kind: 'error' }); } finally { setSaving(false); }
        }} />Email synchronization</label>
        <label class="flex items-center gap-2"><input type="checkbox" checked={account.calendarEnabled} disabled={saving || !account.calendarAuthorized} onChange={async (e) => {
          const calendarEnabled = e.currentTarget.checked; setSaving(true);
          try { await updateSyncSettings(account.id, { calendarEnabled }); } catch (err) { toast(String(err), { kind: 'error' }); } finally { setSaving(false); }
        }} />Calendar synchronization</label>
        <a href={calendarConnectUrl(account)} class={buttonClass('secondary', 'sm')}>{account.calendarAuthorized ? 'Reauthorize Calendar' : 'Authorize Calendar'}</a>
      </fieldset>
      <p class="mt-2 text-xs text-secondary">Calendar events stay in this browser for up to seven days. External calendars are read-only.</p>
      <form class="mt-4 space-y-2 border-t border-divider pt-4" onSubmit={saveLabel} autocomplete="off">
        <div class="flex flex-wrap items-end gap-2">
          <div class="min-w-[180px] flex-1">
            <label for={`acct-label-${account.id}`} class="label">
              Account category
            </label>
            <input
              id={`acct-label-${account.id}`}
              class="field"
              maxLength={40}
              value={label}
              placeholder="e.g. Home, Personal, Work…"
              aria-describedby={`acct-label-help-${account.id}`}
              onInput={(e) => setLabel(e.currentTarget.value)}
            />
          </div>
          <Button type="submit" size="sm" disabled={!labelDirty || savingLabel} class="h-10 shrink-0 px-3.5">
            {savingLabel ? 'Saving…' : 'Save label'}
          </Button>
        </div>
        <div class="flex flex-wrap items-center gap-1.5">
          {ACCOUNT_LABEL_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              onClick={() => setLabel(preset)}
              class={`inline-flex h-7 items-center rounded-full border px-2.5 text-xs font-medium transition-colors ${
                label.trim().toLowerCase() === preset.toLowerCase()
                  ? 'border-accent/40 bg-accent-soft text-accent'
                  : 'border-divider bg-panel text-secondary hover:bg-hover hover:text-ink'
              }`}
            >
              {preset}
            </button>
          ))}
          <span id={`acct-label-help-${account.id}`} class="ml-1 text-xs text-mute">
            Shown in Inbox and Calendar filters.
          </span>
        </div>
      </form>
      <form class="mt-4 flex flex-wrap items-end gap-3 border-t border-divider pt-4" onSubmit={save} autocomplete="off">
        <fieldset class="flex flex-wrap gap-4 text-sm">
          <legend class="label">Import</legend>
          <label class="flex items-center gap-2">
            <input type="radio" name={`mode-${account.id}`} class="accent-[var(--brand)]" checked={mode === 'starred'} onChange={() => setMode('starred')} />
            {isGmail ? 'Starred emails' : 'Flagged emails'}
          </label>
          <label class="flex items-center gap-2">
            <input type="radio" name={`mode-${account.id}`} class="accent-[var(--brand)]" checked={mode === 'label'} onChange={() => setMode('label')} />
            Emails in a {labelWord}
          </label>
        </fieldset>
        {mode === 'label' && (
          <div class="min-w-[200px] flex-1">
            <label for={`label-${account.id}`} class="label">
              {isGmail ? 'Gmail label' : 'Outlook folder'}
            </label>
            <input
              id={`label-${account.id}`}
              class="field"
              value={value}
              placeholder={isGmail ? 'e.g. To-do…' : 'e.g. Tasks…'}
              aria-invalid={fieldError ? 'true' : undefined}
              aria-describedby={fieldError ? `label-err-${account.id}` : undefined}
              onInput={(e) => setValue(e.currentTarget.value)}
            />
            {fieldError && (
              <p id={`label-err-${account.id}`} class="mt-1 text-sm text-danger">
                {fieldError}
              </p>
            )}
          </div>
        )}
        <Button type="submit" size="sm" disabled={!dirty || saving}>
          {saving ? 'Saving…' : 'Save Filter'}
        </Button>
      </form>
      <ConfirmDialog
        open={confirm}
        title={`Disconnect ${account.email}?`}
        body="Task Manager stops reading this mailbox, deletes its stored access and removes its imported inbox items. Tasks you already created stay."
        confirmLabel="Disconnect"
        onConfirm={() => {
          disconnect(account.id).catch((err) => toast(err instanceof Error ? err.message : 'Could not disconnect.', { kind: 'error' }));
        }}
        onClose={() => setConfirm(false)}
      />
    </li>
  );
}
