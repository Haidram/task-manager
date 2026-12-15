import { useEffect, useState } from 'preact/hooks';
import { timeAgo } from '../lib/dates';
import {
  accounts,
  accountsLoaded,
  available,
  connectUrl,
  counts,
  type InboxItem,
  inboxError,
  inboxLoading,
  type ItemStatus,
  items,
  loadAccounts,
  loadInbox,
  type MailProvider,
  PROVIDER_LABEL,
  setItemStatus,
  syncInbox,
  syncing,
} from '../lib/inbox';
import { toast } from '../lib/store';
import { newTask, openTask } from '../lib/ui-state';
import { Icon } from '../ui/icons';
import { Button, buttonClass, EmptyState, MenuItem, MenuLabel, PageHeader, Popover, Segmented, Skeleton } from '../ui/primitives';

export function Inbox() {
  const [tab, setTab] = useState<ItemStatus>('new');
  const [source, setSource] = useState<MailProvider | 'all'>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    const url = new URL(window.location.href);
    const connected = url.searchParams.get('connected');
    if (connected === 'google' || connected === 'microsoft') {
      toast(`${PROVIDER_LABEL[connected]} connected. Starred/flagged mail from the last 60 days is imported.`);
      url.searchParams.delete('connected');
      history.replaceState(null, '', url);
    }
    void loadAccounts();
    void loadInbox('new').then(() => syncInbox({ quiet: true, auto: connected !== 'google' && connected !== 'microsoft' }));
  }, []);

  const changeTab = (t: ItemStatus) => {
    setTab(t);
    setSelectedId(null);
    void loadInbox(t);
  };

  const list = items.value.filter((i) => source === 'all' || i.provider === source);
  const selected = list.find((i) => i.id === selectedId) ?? list[0] ?? null;
  const connectedProviders = [...new Set(accounts.value.map((a) => a.provider))];
  const lastSync = accounts.value.reduce<number | null>((m, a) => (a.lastSyncAt && (!m || a.lastSyncAt > m) ? a.lastSyncAt : m), null);
  const noAccounts = accountsLoaded.value && accounts.value.length === 0;

  const convert = (item: InboxItem) => {
    const from = item.fromName ? `${item.fromName} <${item.fromEmail}>` : item.fromEmail;
    newTask(
      {
        title: item.subject,
        description: `${item.snippet}\n\nFrom ${PROVIDER_LABEL[item.provider]}: ${from}${item.webUrl ? `\n${item.webUrl}` : ''}`,
        source: item.provider,
      },
      item.id,
    );
  };

  return (
    <div>
      <PageHeader
        title="Inbox"
        description="Starred and flagged email from your connected mailboxes, ready to turn into tasks."
        actions={
          !noAccounts && (
            <Segmented
              label="Inbox folder"
              value={tab}
              onChange={changeTab}
              options={[
                { value: 'new', label: `New (${counts.value.new})` },
                { value: 'converted', label: 'Converted' },
                { value: 'archived', label: 'Archived' },
              ]}
            />
          )
        }
      />

      {noAccounts ? (
        <ConnectPanel />
      ) : (
        <>
          <div class="mb-4 flex flex-wrap items-center gap-2">
            <fieldset class="flex flex-wrap items-center gap-1.5">
              <legend class="sr-only">Filter by source</legend>
              {(['all', ...connectedProviders] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  aria-pressed={source === s}
                  onClick={() => setSource(s)}
                  class={`inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[13px] font-medium transition-colors ${
                    source === s ? 'border-accent/50 bg-accent-soft text-accent' : 'border-divider text-secondary hover:bg-hover hover:text-ink'
                  }`}
                >
                  {s !== 'all' && <Icon name="mail" size={13} />}
                  {s === 'all' ? 'All sources' : PROVIDER_LABEL[s]}
                </button>
              ))}
            </fieldset>
            <div class="ml-auto flex items-center gap-2">
              <span class="text-xs text-mute" aria-live="polite">
                {syncing.value ? 'Syncing…' : lastSync ? `Synced ${timeAgo(lastSync)}` : ''}
              </span>
              <Button size="sm" icon="refresh" disabled={syncing.value} onClick={() => syncInbox({ force: true, status: tab })}>
                {syncing.value ? 'Syncing…' : 'Sync Now'}
              </Button>
              <AddInboxMenu />
              <a href="/app/settings#integrations" class={buttonClass('ghost', 'sm')}>
                <Icon name="settings" size={14} />
                Manage
              </a>
            </div>
          </div>

          {accounts.value.some((a) => a.lastError) && (
            <div role="alert" class="mb-4 flex flex-wrap items-center gap-2 rounded-md border border-danger/40 bg-danger-soft px-4 py-3 text-sm">
              <Icon name="alert" size={15} class="text-danger" />
              <span class="flex-1">
                {accounts.value
                  .filter((a) => a.lastError)
                  .map((a) => `${a.email}: ${a.lastError}`)
                  .join(' ')}
              </span>
              <a href="/app/settings#integrations" class="font-medium text-danger underline underline-offset-2">
                Fix in Settings
              </a>
            </div>
          )}

          {inboxError.value ? (
            <div class="rounded-lg border border-divider bg-elevated">
              <EmptyState icon="alert" title="Couldn’t load the inbox" body={inboxError.value} action={<Button onClick={() => loadInbox(tab)}>Try Again</Button>} />
            </div>
          ) : inboxLoading.value && items.value.length === 0 ? (
            <div class="space-y-2 rounded-lg border border-divider bg-elevated p-4" aria-busy="true">
              <p class="sr-only" role="status">
                Loading…
              </p>
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} class="h-16 w-full" />
              ))}
            </div>
          ) : list.length === 0 ? (
            <div class="rounded-lg border border-divider bg-elevated">
              <EmptyState
                icon="inbox"
                title={tab === 'new' ? 'Inbox zero' : `Nothing ${tab}`}
                body={
                  tab === 'new'
                    ? 'Star an email in Gmail or flag it in Outlook and it shows up here after the next sync.'
                    : 'Items you process will show up here.'
                }
              />
            </div>
          ) : (
            <div class="grid overflow-hidden rounded-lg border border-divider bg-elevated md:grid-cols-[minmax(0,360px)_1fr]">
              <ul class="max-h-[640px] overflow-y-auto border-divider md:border-r" aria-label="Inbox items">
                {list.map((i) => {
                  const active = selected?.id === i.id;
                  return (
                    <li key={i.id} class="border-b border-divider last:border-b-0">
                      <button
                        type="button"
                        aria-current={active ? 'true' : undefined}
                        onClick={() => setSelectedId(i.id)}
                        class={`flex w-full items-start gap-3 px-4 py-3 text-left transition-colors ${active ? 'bg-hover' : 'hover:bg-hover/50'}`}
                      >
                        <span class="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent">
                          <Icon name="mail" size={14} />
                        </span>
                        <span class="min-w-0 flex-1">
                          <span class="flex items-center justify-between gap-2">
                            <span class="truncate text-xs text-secondary">{i.fromName || i.fromEmail}</span>
                            <span class="shrink-0 text-[11px] text-mute">{timeAgo(i.receivedAt)}</span>
                          </span>
                          <span class="mt-0.5 block truncate text-sm font-medium">{i.subject}</span>
                          <span class="mt-0.5 line-clamp-1 text-xs text-secondary">{i.snippet}</span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              {selected && (
                <article class="hidden min-w-0 p-6 md:block" aria-labelledby="inbox-detail-title">
                  <Detail item={selected} onConvert={convert} />
                </article>
              )}
            </div>
          )}
          {selected && list.length > 0 && (
            <div class="mt-4 rounded-lg border border-divider bg-elevated p-4 md:hidden">
              <Detail item={selected} onConvert={convert} />
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Detail({ item, onConvert }: { item: InboxItem; onConvert: (i: InboxItem) => void }) {
  return (
    <>
      <p class="eyebrow flex items-center gap-1.5">
        <Icon name="mail" size={12} />
        {PROVIDER_LABEL[item.provider]} · {item.accountEmail} · {timeAgo(item.receivedAt)}
      </p>
      <h2 id="inbox-detail-title" class="mt-2 text-xl font-semibold tracking-[-0.02em] break-words">
        {item.subject}
      </h2>
      <p class="mt-1 text-sm text-secondary">
        From {item.fromName ? `${item.fromName} ` : ''}
        <span class="text-mute">{item.fromName ? `<${item.fromEmail}>` : item.fromEmail}</span>
      </p>
      <p class="mt-5 text-sm leading-relaxed break-words whitespace-pre-line">{item.snippet || 'No preview available.'}</p>
      <div class="mt-6 flex flex-wrap gap-2">
        {item.status === 'new' && (
          <>
            <Button variant="primary" icon="plus" onClick={() => onConvert(item)}>
              Convert to Task
            </Button>
            <Button icon="archive" onClick={() => setItemStatus(item.id, 'archived')}>
              Archive
            </Button>
          </>
        )}
        {item.status === 'converted' && item.taskId && (
          <Button icon="arrowRight" onClick={() => openTask(item.taskId as string)}>
            Open Task
          </Button>
        )}
        {item.status !== 'new' && (
          <Button icon="undo" onClick={() => setItemStatus(item.id, 'new')}>
            Move Back to Inbox
          </Button>
        )}
        {item.webUrl && (
          <a href={item.webUrl} target="_blank" rel="noopener noreferrer" class={buttonClass('ghost', 'md')}>
            Open in {PROVIDER_LABEL[item.provider]}
            <Icon name="arrowRight" size={14} />
          </a>
        )}
      </div>
    </>
  );
}

/** Toolbar menu for connecting another mailbox (a second Gmail, or Outlook) without leaving the Inbox. */
function AddInboxMenu() {
  const av = available.value;
  const providers = (['google', 'microsoft'] as const).filter((p) => av[p]);
  if (providers.length === 0) return null;
  const connected = new Set(accounts.value.map((a) => a.provider));
  return (
    <Popover
      label="Add an inbox"
      width={240}
      trigger={(p) => (
        <Button size="sm" variant="primary" icon="plus" {...p}>
          Add Inbox
        </Button>
      )}
    >
      {(close) => (
        <>
          <MenuLabel>Connect a mailbox</MenuLabel>
          {providers.map((p) => (
            <MenuItem
              key={p}
              icon="mail"
              onSelect={() => {
                close();
                window.location.assign(connectUrl(p));
              }}
            >
              {connected.has(p) ? `Another ${PROVIDER_LABEL[p]} account` : PROVIDER_LABEL[p]}
            </MenuItem>
          ))}
        </>
      )}
    </Popover>
  );
}

export function ConnectPanel() {
  const av = available.value;
  return (
    <div class="rounded-lg border border-divider bg-elevated px-6 py-12 text-center">
      <span class="mx-auto inline-flex size-12 items-center justify-center rounded-full bg-accent-soft text-accent">
        <Icon name="inbox" size={22} />
      </span>
      <h2 class="mt-4 text-lg font-bold tracking-[-0.02em]">Connect your email</h2>
      <p class="mx-auto mt-1 max-w-md text-sm text-secondary">
        Bring starred Gmail and flagged Outlook messages into your Inbox, then turn them into tasks. Access is read-only, and you can disconnect anytime.
      </p>
      <div class="mt-6 flex flex-wrap justify-center gap-3">
        {(['google', 'microsoft'] as const).map((p) =>
          av[p] ? (
            <a key={p} href={connectUrl(p)} class={buttonClass('primary', 'md')}>
              <Icon name="mail" size={16} />
              Connect {PROVIDER_LABEL[p]}
            </a>
          ) : (
            <span key={p} class="inline-flex h-10 items-center rounded-sm border border-dashed border-divider px-4 text-sm text-mute">
              {PROVIDER_LABEL[p]} isn’t set up on the server yet
            </span>
          ),
        )}
      </div>
      {(!av.google || !av.microsoft) && <p class="mx-auto mt-4 max-w-md text-xs text-mute">An admin adds the OAuth credentials in Cloudflare. See README → Email integrations.</p>}
    </div>
  );
}
