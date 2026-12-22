import { useEffect, useMemo, useState } from 'preact/hooks';
import { calendarSource, useCalendarPreferences } from '../lib/calendar-preferences';
import { CalendarListError, calendarSnapshot, loadCalendarList } from '../lib/calendar-list';
import { CALENDAR_TTL } from '../lib/calendar-cache';
import { calendarEpoch, calendarUser } from '../lib/calendar-privacy';
import { timeAgo } from '../lib/dates';
import { SettingsChoice } from './MobileChoice';
import {
  accounts, accountsError, accountsLoaded, available, calendarConnectUrl, connectUrl, disconnect,
  loadAccounts, type MailAccount, type MailProvider, PROVIDER_LABEL, syncInbox, syncing,
  syncingAccount, updateFilter, updateSyncSettings,
} from '../lib/inbox';
import { Icon } from '../ui/icons';
import { Button, buttonClass, ConfirmDialog, IconButton, MenuItem, Popover, Skeleton, Switch } from '../ui/primitives';
import { GoogleMark, MicrosoftMark } from '../ui/provider-marks';

const SETTINGS = '/app/settings';
const PROVIDERS = { google: 'Google', microsoft: 'Microsoft' } as const;
const CONNECT_ERRORS: Record<string, string> = {
  calendar_permission: 'Authorize Calendar again and approve read-only access.',
  account_mismatch: 'Choose the same account as the connected mailbox when authorizing Calendar.',
  denied: 'Connection was cancelled. Try again and approve access.',
  mail_permission: 'Reconnect and approve read-only email access.',
  no_refresh: 'The provider did not grant offline access. Remove Task Manager from the provider’s connected apps, then try again.',
  not_configured: 'An admin needs to configure this provider before you can connect.',
  oauth_failed: 'The connection could not be completed. Try again.',
  rate_limited: 'Too many attempts. Wait a few minutes, then try again.',
  unverified: 'Verify the account’s email address with the provider, then try again.',
};

function ProviderMark({ provider }: { provider: MailProvider }) {
  return provider === 'google' ? <GoogleMark /> : <MicrosoftMark />;
}

export function ConnectAccount() {
  const disabled = !accountsLoaded.value || !!accountsError.value;
  return (
    <Popover label="Choose an account provider" trigger={(props) => (
      <Button {...props} variant="primary" class="h-11!" icon="plus" disabled={disabled}>
        Connect Account <Icon name="chevronDown" size={14} />
      </Button>
    )}>
      {(close) => (Object.keys(PROVIDERS) as MailProvider[]).map((provider) => (
        <MenuItem key={provider} class="min-h-11" disabled={!available.value[provider]} onSelect={() => {
          close();
          window.location.assign(connectUrl(provider, SETTINGS));
        }}>
          <span class="flex items-center gap-2"><ProviderMark provider={provider} />{PROVIDERS[provider]}</span>
          {!available.value[provider] && <span class="block pl-[26px] text-xs text-secondary">Unavailable</span>}
        </MenuItem>
      ))}
    </Popover>
  );
}

export function IntegrationsSection() {
  const [notice, setNotice] = useState<{ error: boolean; text: string }>();
  const [loading, setLoading] = useState(true);
  const preferences = useCalendarPreferences(calendarUser.value);
  const refresh = async () => {
    setLoading(true);
    await loadAccounts();
    setLoading(false);
  };

  useEffect(() => {
    const url = new URL(window.location.href);
    const error = url.searchParams.get('error');
    const connected = url.searchParams.get('connected');
    if (error || connected) {
      setNotice(error
        ? { error: true, text: CONNECT_ERRORS[error] ?? CONNECT_ERRORS.oauth_failed }
        : { error: false, text: connected === 'calendar' ? 'Calendar access authorized.' : 'Account connected.' });
      url.searchParams.delete('error');
      url.searchParams.delete('connected');
      url.hash = 'integrations';
      history.replaceState(null, '', url);
    }
    void refresh();
  }, []);

  return (
    <div class="space-y-4">
      {notice && <p role={notice.error ? 'alert' : 'status'} class={notice.error ? 'text-sm text-danger' : 'text-sm text-accent'}>{notice.text}</p>}
      {loading ? (
        <div aria-busy="true" class="space-y-2">
          <p role="status" class="text-sm text-secondary">Loading connected accounts…</p>
          <Skeleton class="h-32 w-full" />
        </div>
      ) : accountsError.value ? (
        <div class="flex flex-wrap items-center gap-3">
          <p role="alert" class="text-sm text-danger">{accountsError.value}</p>
          <Button size="sm" onClick={() => void refresh()}>Retry</Button>
        </div>
      ) : accounts.value.length ? (
        <ul class="grid items-start gap-4 [grid-template-columns:repeat(auto-fit,minmax(min(100%,25rem),1fr))]">
          {accounts.value.map((account) => <AccountCard key={account.id} account={account} preferences={preferences} />)}
        </ul>
      ) : (
        <p class="rounded-md border border-dashed border-divider p-4 text-sm text-secondary">
          No accounts connected. Choose a provider from Connect Account to get started.
        </p>
      )}
    </div>
  );
}

type Preferences = ReturnType<typeof useCalendarPreferences>;
const ACCOUNT_LABEL_PRESETS = ['Home', 'Personal', 'Work', 'Client'] as const;

function AccountCard({ account, preferences }: { account: MailAccount; preferences: Preferences }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [saveFeedback, setSaveFeedback] = useState('');
  const expired = /access expired or was revoked/i.test(account.lastError ?? '');
  const syncBusy = syncing.value && (syncingAccount.value === null || syncingAccount.value === account.id);
  const run = async (action: () => Promise<void>) => {
    setActionError('');
    setBusy(true);
    setSaveFeedback('Saving account settings…');
    try {
      await action();
      setSaveFeedback('Account settings saved.');
    }
    catch (error) {
      setSaveFeedback('');
      setActionError(error instanceof Error ? error.message : 'The account could not be updated. Try again.');
    }
    finally { setBusy(false); }
  };

  return (
    <li class="@container min-w-0 rounded-[12px] border border-divider bg-panel p-3 sm:p-4">
      <div class="flex items-start gap-3 border-b border-divider pb-3">
        <span class="flex size-10 shrink-0 items-center justify-center rounded-full bg-white"><ProviderMark provider={account.provider} /></span>
        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h3 class="text-sm font-semibold">{PROVIDERS[account.provider]}</h3>
            <span class={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs ${expired ? 'bg-danger-soft text-danger' : 'bg-accent-soft text-accent'}`}>
              <Icon name={expired ? 'alert' : 'check'} size={12} />{expired ? 'Reconnect required' : 'Connected'}
            </span>
          </div>
          <p class="mt-0.5 text-xs text-secondary wrap-anywhere">{account.email}</p>
        </div>
        <Popover label={`Actions for ${account.email}`} trigger={(props) => (
          <IconButton {...props} label={`Actions for ${account.email}`} icon="more" size="sm" disabled={busy || syncBusy} />
        )}>
          {(close) => <MenuItem icon="trash" danger class="min-h-11" onSelect={() => { close(); setConfirm(true); }}>Disconnect</MenuItem>}
        </Popover>
      </div>
      <p role="status" aria-atomic="true" class={saveFeedback ? 'mt-2 text-xs text-secondary' : ''}>{saveFeedback}</p>
      {actionError && <p role="alert" class="mt-3 text-sm text-danger">{actionError}</p>}
      <div class="grid gap-4 divide-y divide-divider py-3 @min-[23rem]:grid-cols-2 @min-[23rem]:gap-0 @min-[23rem]:divide-x @min-[23rem]:divide-y-0">
        <EmailSettings account={account} expired={expired} busy={busy || syncBusy} run={run} />
        <CalendarSettings account={account} preferences={preferences} busy={busy} run={run} />
      </div>
      <AccountLabel account={account} busy={busy || syncBusy} run={run} />
      <ConfirmDialog
        outlined
        open={confirm}
        title={`Disconnect ${account.email}?`}
        body="Email and calendar sync will stop for this account. Task Manager will remove its stored access, imported inbox items and cached calendar events. Your original emails, calendar events and any tasks you created will stay."
        confirmLabel="Disconnect"
        onConfirm={() => void run(() => disconnect(account.id))}
        onClose={() => setConfirm(false)}
      />
    </li>
  );
}

type Run = (action: () => Promise<void>) => Promise<void>;
type AccountSettingsProps = { account: MailAccount; busy: boolean; run: Run };

function EmailSettings({ account, expired, busy, run }: AccountSettingsProps & { expired: boolean }) {
  const [mode, setMode] = useState(account.filterMode);
  const [value, setValue] = useState(account.filterValue);
  const enabled = account.emailEnabled !== false;
  const isGoogle = account.provider === 'google';
  const labelWord = isGoogle ? 'label' : 'folder';
  const syncingHere = syncing.value && (syncingAccount.value === null || syncingAccount.value === account.id);
  const dirty = mode !== account.filterMode || (mode === 'label' && value.trim() !== account.filterValue);

  return (
    <section class="min-w-0 space-y-2 pb-4 @min-[23rem]:pr-4 @min-[23rem]:pb-0" aria-labelledby={`email-${account.id}`}>
      <div class="flex items-center justify-between gap-2">
        <h4 id={`email-${account.id}`} class="flex items-center gap-2 text-sm font-semibold"><Icon name="mail" size={16} />Email</h4>
        <Switch compact label="Email synchronization" checked={enabled} disabled={busy} onChange={(emailEnabled) =>
          void run(() => updateSyncSettings(account.id, { emailEnabled }))} />
      </div>
      <p role="status" class="text-xs text-secondary">
        {syncingHere ? 'Syncing email…' : !enabled ? 'Sync paused' : expired ? 'Authorization expired' : account.lastError ? 'Sync failed' : 'Sync enabled'}
      </p>
      <p class="text-xs text-secondary">
        {account.lastSyncAt ? <>Last successful sync <time dateTime={new Date(account.lastSyncAt).toISOString()} title={new Date(account.lastSyncAt).toLocaleString()}>{timeAgo(account.lastSyncAt)}</time></> : 'No successful sync recorded'}
      </p>
      {account.lastError && <p role="alert" class="text-xs text-danger">{account.lastError}</p>}
      {expired ? (
        <a href={account.calendarAuthorized ? calendarConnectUrl(account) : connectUrl(account.provider, SETTINGS)} class={buttonClass('secondary', 'sm', 'h-11! border-control-border!')}>Reconnect account</a>
      ) : (
        <Button size="sm" class="h-11!" icon="refresh" disabled={!enabled || busy || syncing.value} onClick={() => void syncInbox({ force: true, accountId: account.id })}>
          {syncingHere ? 'Syncing…' : 'Sync Now'}
        </Button>
      )}
      <form class="space-y-2 border-t border-divider pt-2" onSubmit={(e) => {
        e.preventDefault();
        void run(() => updateFilter(account.id, mode, value.trim()));
      }}>
        <SettingsChoice
          label="Import filter"
          value={mode}
          disabled={busy}
          onChange={setMode}
          options={[
            { value: 'starred', label: isGoogle ? 'Starred emails' : 'Flagged emails' },
            { value: 'label', label: `Emails in a ${labelWord}` },
          ]}
        />
        {mode === 'label' && <label class="block space-y-1 text-xs text-secondary">
          <span>{PROVIDER_LABEL[account.provider]} {labelWord} name</span>
          <input class="field" value={value} required maxLength={100} disabled={busy} onInput={(e) => setValue(e.currentTarget.value)} />
        </label>}
        {dirty && <Button type="submit" size="sm" class="h-11!" disabled={busy || (mode === 'label' && !value.trim())}>Save Filter</Button>}
      </form>
    </section>
  );
}

function CalendarSettings({ account, preferences, busy, run }: AccountSettingsProps & { preferences: Preferences }) {
  const user = calendarUser.value;
  const epoch = calendarEpoch.value;
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<{ epoch: number; list: NonNullable<ReturnType<typeof calendarSnapshot>['list']> }>();
  const [error, setError] = useState<{ message: string; expired: boolean; epoch: number }>();
  const enabled = account.calendarEnabled;
  const snapshot = useMemo(() => enabled && user ? calendarSnapshot(user, account) : null, [enabled, user, account.id, account.provider, epoch]);
  const list = enabled && user && result?.epoch === epoch ? result.list : snapshot?.list;
  const failure = error?.epoch === epoch ? error : undefined;
  const authorization = !account.calendarAuthorized ? 'Authorization required' : failure?.expired ? 'Authorization expired' : 'Authorized';
  const refresh = async () => {
    if (!user || loading) return;
    setLoading(true);
    setError(undefined);
    try {
      setResult({ list: await loadCalendarList(user, account), epoch });
    } catch (error) {
      setError({
        message: error instanceof Error ? error.message : 'Calendars could not be loaded.',
        expired: error instanceof CalendarListError && error.authorizationRequired,
        epoch: calendarEpoch.value,
      });
    } finally {
      setLoading(false);
    }
  };

  const sources = (list?.calendars ?? []).map((calendar) => calendarSource(account, calendar, preferences.prefs));
  const count = sources.filter((source) => preferences.visible(source.key)).length;
  return (
    <section class="min-w-0 space-y-2 @min-[23rem]:pl-4" aria-labelledby={`calendar-${account.id}`}>
      <div class="flex items-center justify-between gap-2">
        <h4 id={`calendar-${account.id}`} class="flex items-center gap-2 text-sm font-semibold"><Icon name="calendar" size={16} />Calendar</h4>
        <Switch compact label="Calendar synchronization" checked={enabled} disabled={busy || loading || !account.calendarAuthorized || (!enabled && failure?.expired)} onChange={(calendarEnabled) => {
          setOpen(false);
          void run(() => updateSyncSettings(account.id, { calendarEnabled }));
        }} />
      </div>
      <p class={`text-xs ${failure?.expired ? 'text-danger' : 'text-secondary'}`}>{authorization}</p>
      <p role="status" class="text-xs text-secondary">
        {loading ? 'Loading calendars…' : !enabled ? 'Sync paused' : failure?.expired ? 'Sync blocked' : snapshot?.events ? (
          <>{Date.now() - snapshot.events.at >= CALENDAR_TTL ? 'Cached events from ' : 'Events synced '}{timeAgo(snapshot.events.at)}</>
        ) : 'Events sync when you open Calendar'}
      </p>
      {(!account.calendarAuthorized || failure?.expired) && (
        <a href={calendarConnectUrl(account)} class={buttonClass('secondary', 'sm', 'h-11! border-control-border!')}>
          {account.calendarAuthorized ? 'Reauthorize Calendar' : 'Authorize Calendar'}
        </a>
      )}
      {enabled && account.calendarAuthorized && (
        <div class="border-t border-divider pt-2">
          <Button size="sm" variant="ghost" class="h-11! w-full justify-between px-1!" aria-expanded={open} aria-controls={`calendar-list-${account.id}`} onClick={() => {
            setOpen(!open);
            if (!open && !failure?.expired && (!list || Date.now() - list.at >= CALENDAR_TTL)) void refresh();
          }}>
            {list ? `${count} of ${sources.length} calendars selected` : 'Available calendars'}
            <Icon name="chevronDown" size={14} class={open ? 'rotate-180' : ''} />
          </Button>
          <div id={`calendar-list-${account.id}`} hidden={!open} class="space-y-2 pt-1">
            {failure && <p role="alert" class="text-xs text-danger">{failure.message}</p>}
            {failure && !failure.expired && <Button size="sm" onClick={() => void refresh()}>Retry</Button>}
            {list && !sources.length && <p class="text-xs text-secondary">No calendars found.</p>}
            {list?.partial && <p class="text-xs text-secondary">Some calendars may be omitted by provider limits.</p>}
            {sources.map((source) => (
              <label key={source.key} class="flex min-h-11 items-center gap-2 text-sm">
                <input type="checkbox" checked={preferences.visible(source.key)} class="accent-[var(--brand)]" onChange={(e) =>
                  preferences.change([source.key], { hidden: !e.currentTarget.checked })} />
                <span class="size-3 shrink-0 rounded-sm" style={{ backgroundColor: source.color }} aria-hidden="true" />
                <span class="min-w-0 wrap-anywhere">{source.label}</span>
              </label>
            ))}
            {sources.length > 0 && <p class="text-xs text-secondary">Selections control which calendars appear in this browser.</p>}
          </div>
        </div>
      )}
      <p class="text-xs text-secondary">External calendar events are read-only.</p>
    </section>
  );
}

function AccountLabel({ account, busy, run }: AccountSettingsProps) {
  const [label, setLabel] = useState(account.label ?? '');
  useEffect(() => setLabel(account.label ?? ''), [account.label]);
  return (
    <details class="border-t border-divider pt-3">
      <summary class="min-h-11 cursor-pointer py-3 text-sm font-medium">Account category{account.label ? ` · ${account.label}` : ''}</summary>
      <form class="mt-2 space-y-2" onSubmit={(e) => {
        e.preventDefault();
        void run(() => updateSyncSettings(account.id, { label: label.trim() }));
      }}>
        <div class="flex flex-wrap items-end gap-2">
          <label class="min-w-0 flex-1 text-xs text-secondary">
            <span class="mb-1 block">Label shown in Inbox and Calendar filters</span>
            <input class="field" maxLength={40} value={label} disabled={busy} onInput={(e) => setLabel(e.currentTarget.value)} />
          </label>
          <Button type="submit" size="sm" class="h-11!" disabled={busy || label.trim() === (account.label ?? '')}>Save label</Button>
        </div>
        <div class="flex flex-wrap gap-1">
          {ACCOUNT_LABEL_PRESETS.map((preset) => <Button key={preset} size="sm" variant="ghost" class="h-11!" onClick={() => setLabel(preset)}>{preset}</Button>)}
        </div>
      </form>
    </details>
  );
}
