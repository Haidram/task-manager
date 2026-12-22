import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { formatDate, formatTime, timeAgo } from '../lib/dates';
import { parseQuickAdd } from '../lib/nlp';
import {
  accountDisplayLabel, accounts, accountsLoaded, available, connectUrl, counts, type InboxItem, inboxError, inboxLoading, type ItemStatus,
  items, loadAccounts, loadInbox, type MailProvider, PROVIDER_LABEL, setItemStatus, syncInbox, syncing,
} from '../lib/inbox';
import { MOBILE_QUERY, useBackDismiss } from '../lib/mobile';
import { state, toast } from '../lib/store';
import { getParam, openQuickAdd, openTask, quickAddInboxId, quickAddOpen, setParams } from '../lib/ui-state';
import { Icon } from '../ui/icons';
import { Button, buttonClass, EmptyState, IconButton, initials, MenuItem, MenuLabel, MenuSeparator, Popover, Skeleton, useMedia } from '../ui/primitives';

const TABS: { id: ItemStatus; label: string }[] = [
  { id: 'new', label: 'New' },
  { id: 'converted', label: 'Converted' },
  { id: 'archived', label: 'Archived' },
];

/** A mail provider, a user-defined account label (`label:<name>`), one connected mailbox (`account:<id>`), or everything. */
type Source = 'all' | MailProvider | `account:${string}` | `label:${string}`;

function isStatus(value: string): value is ItemStatus {
  return value === 'new' || value === 'converted' || value === 'archived';
}

function customLabels(): string[] {
  const seen = new Map<string, string>();
  for (const a of accounts.value) {
    const trimmed = a.label?.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) seen.set(key, trimmed);
  }
  return [...seen.values()];
}

function accountLabelOf(accountId: string): string {
  return accounts.value.find((a) => a.id === accountId)?.label?.trim() ?? '';
}

function sourceLabel(source: Source): string {
  if (source === 'all') return 'All sources';
  if (source === 'google' || source === 'microsoft') return PROVIDER_LABEL[source];
  if (source.startsWith('label:')) {
    const target = source.slice(6).toLowerCase();
    return customLabels().find((l) => l.toLowerCase() === target) ?? source.slice(6);
  }
  const account = accounts.value.find((a) => `account:${a.id}` === source);
  if (!account) return 'All sources';
  return account.label?.trim() || account.email;
}

function matchesSource(item: InboxItem, source: Source): boolean {
  if (source === 'all' || item.provider === source || `account:${item.accountId}` === source) return true;
  if (source.startsWith('label:')) {
    const target = source.slice(6).toLowerCase();
    return accountLabelOf(item.accountId).toLowerCase() === target;
  }
  return false;
}

export function Inbox() {
  // The tab and source live in the URL, so returning to the Inbox (or reloading) restores them.
  const [tab, setTab] = useState<ItemStatus>(() => {
    const value = getParam('status', 'new');
    return isStatus(value) ? value : 'new';
  });
  const [source, setSourceState] = useState<Source>(() => (getParam('source', 'all') || 'all') as Source);
  const setSource = (next: Source) => {
    setSourceState(next);
    setParams({ source: next === 'all' ? null : next });
  };
  const small = useMedia(MOBILE_QUERY);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [clockNow, setClockNow] = useState(Date.now());

  useEffect(() => {
    const url = new URL(window.location.href);
    const connected = url.searchParams.get('connected');
    if (connected === 'google' || connected === 'microsoft') {
      toast(`${PROVIDER_LABEL[connected]} connected. Starred/flagged mail from the last 60 days is imported. Set an account label in Settings → Integrations.`);
      url.searchParams.delete('connected');
      history.replaceState(null, '', url);
    }
    void loadAccounts();
    void loadInbox(tab).then(() => syncInbox({ quiet: true, status: tab, auto: connected !== 'google' && connected !== 'microsoft' }));
    const timer = setInterval(() => setClockNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const changeTab = (next: ItemStatus) => {
    setTab(next);
    setParams({ status: next === 'new' ? null : next });
    setSelectedId(null);
    void loadInbox(next);
  };
  const list = items.value.filter((item) => matchesSource(item, source));
  const selected = list.find((item) => item.id === selectedId) ?? list[0] ?? null;
  const connectedProviders = [...new Set(accounts.value.map((account) => account.provider))];
  const lastSync = accounts.value.reduce<number | null>((latest, account) => account.lastSyncAt && (!latest || account.lastSyncAt > latest) ? account.lastSyncAt : latest, null);
  const noAccounts = accountsLoaded.value && accounts.value.length === 0;
  const mobilePaneOpen = selectedId != null && list.some((item) => item.id === selectedId);
  const listKey = list.map((item) => item.id).join('|');

  // Phones: opening a message replaces the queue. Back (or "Back to inbox") returns to the same tab, source and scroll.
  const queueScroll = useRef(0);
  const [showAllMessages, setShowAllMessages] = useState(() => readView().all);
  const opener = useRef<HTMLElement | null>(null);
  const openMessage = (id: string) => {
    queueScroll.current = window.scrollY;
    opener.current = document.activeElement as HTMLElement | null;
    setSelectedId(id);
  };
  /** Closing the reader (its Back, ×, Escape, the phone's Back, or the message leaving the list) returns to the queue. */
  const closeMessage = () => {
    setSelectedId(null);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        window.scrollTo(0, queueScroll.current);
        if (opener.current?.isConnected) opener.current.focus();
      }),
    );
  };
  // The Inbox restores its own scroll; the browser's automatic restore would fight it when Back closes a message.
  useEffect(() => {
    if (!small) return;
    const previous = history.scrollRestoration;
    history.scrollRestoration = 'manual';
    return () => {
      history.scrollRestoration = previous;
    };
  }, [small]);
  useBackDismiss(small && mobilePaneOpen, closeMessage);

  const convert = (item: InboxItem) => {
    const from = item.fromName ? `${item.fromName} <${item.fromEmail}>` : item.fromEmail;
    const parsed = parseQuickAdd(`Reminder ${messageText(item)}`, { categories: state.value.categories, members: state.value.members, now: Date.now() });
    openQuickAdd(item.subject, {
      description: `${messageText(item)}\n\nFrom ${PROVIDER_LABEL[item.provider]}: ${from}${item.webUrl ? `\n${item.webUrl}` : ''}`,
      dueAt: parsed.dueAt,
      allDay: parsed.allDay,
      source: item.provider,
    }, item.id);
  };

  const archive = async (item: InboxItem) => {
    const index = list.findIndex((entry) => entry.id === item.id);
    setSelectedId(list[index + 1]?.id ?? list[index - 1]?.id ?? null);
    const ok = await setItemStatus(item.id, 'archived');
    if (!ok) return;
    toast('Archived', {
      action: {
        label: 'Undo',
        run: () => { void setItemStatus(item.id, 'new').then(async (restored) => { if (restored) await loadInbox('new'); }); },
      },
    });
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target || target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.closest('dialog')) return;
      if (event.key === 'Enter' && target.closest('a,button')) return;
      const selectedIndex = selected ? list.findIndex((item) => item.id === selected.id) : -1;
      if (event.key === 'j' || event.key === 'ArrowDown') {
        event.preventDefault();
        const next = list[Math.min(selectedIndex + 1, list.length - 1)];
        if (next) setSelectedId(next.id);
      } else if (event.key === 'k' || event.key === 'ArrowUp') {
        event.preventDefault();
        const previous = list[Math.max(selectedIndex - 1, 0)];
        if (previous) setSelectedId(previous.id);
      } else if (event.key.toLowerCase() === 't' && selected?.status === 'new') {
        event.preventDefault();
        convert(selected);
      } else if (event.key.toLowerCase() === 'e' && selected?.status === 'new') {
        event.preventDefault();
        void archive(selected);
      } else if (event.key === 'Enter' && selected) {
        event.preventDefault();
        setSelectedId(selected.id);
        requestAnimationFrame(() => document.getElementById('inbox-reading-pane')?.focus());
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [listKey, selected?.id, selected?.status, tab]);

  const syncLabel = lastSync == null ? 'Not synced yet' : clockNow - lastSync < 45_000 ? 'Synced just now' : `Synced ${timeAgo(lastSync)}`;

  if (small) {
    // The queue stays mounted under the reader, so its tab, filter and scroll are exactly as they were.
    return (
      <>
      <MobileQueue
        tab={tab}
        onTab={changeTab}
        source={source}
        onSource={setSource}
        list={list}
        syncLabel={syncing.value ? 'Syncing…' : syncLabel}
        noAccounts={noAccounts}
        now={clockNow}
        onOpen={openMessage}
        showAll={showAllMessages}
        setShowAll={setShowAllMessages}
      />
      {mobilePaneOpen && selected && (
        <MobileReader
          key={selected.id}
          item={selected}
          now={clockNow}
          onClose={closeMessage}
          onConvert={() => convert(selected)}
          onArchive={() => {
            const item = selected;
            closeMessage();
            void setItemStatus(item.id, 'archived').then((ok) => {
              if (!ok) return;
              toast('Archived', {
                action: { label: 'Undo', run: () => void setItemStatus(item.id, 'new').then(async (restored) => { if (restored) await loadInbox(tab); }) },
              });
            });
          }}
          onRestore={() => {
            const item = selected;
            closeMessage();
            void setItemStatus(item.id, 'new').then(async (ok) => { if (ok) await loadInbox(tab); });
          }}
        />
      )}
      </>
    );
  }

  return (
    <div class="inbox-page">
      <header class="mb-5 max-sm:hidden flex flex-wrap items-center justify-between gap-4">
        <h1 class="text-[31px] leading-tight font-bold tracking-[-0.035em] max-sm:sr-only">Inbox</h1>
        <div class="flex flex-wrap items-center justify-end gap-3">
          <span class="text-[13px] text-secondary" aria-live="polite">{syncing.value ? 'Syncing…' : syncLabel}</span>
          <Button variant="secondary" class="h-[38px] gap-2 rounded-sm px-3 text-[13px]" disabled={syncing.value} onClick={() => syncInbox({ force: true, status: tab })}>
            <Icon name="refresh" size={15} class={syncing.value ? 'animate-spin' : ''} />{syncing.value ? 'Syncing…' : 'Sync now'}
          </Button>
          <AddInboxMenu />
          <a href="/app/settings#integrations" class={buttonClass('secondary', 'sm', 'h-[38px] px-4')}>Manage</a>
        </div>
      </header>

      {!noAccounts && <div class="mb-5 flex flex-wrap max-sm:hidden items-center justify-between gap-3">
        <div class="flex h-[38px] items-stretch gap-8" role="tablist" aria-label="Inbox status">
          {TABS.map((item) => <button key={item.id} type="button" role="tab" aria-selected={tab === item.id} onClick={() => changeTab(item.id)} class={`relative inline-flex items-center gap-2 text-[15px] font-semibold transition-colors ${tab === item.id ? 'text-ink after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-accent' : 'text-secondary hover:text-ink'}`}>
            {item.label}{item.id === 'new' && <span class="tabular-nums">{counts.value.new}</span>}
          </button>)}
        </div>
        <SourceFilter source={source} onChange={setSource} providers={connectedProviders} />
      </div>}

      {noAccounts ? <ConnectPanel /> : inboxError.value ? (
        <div class="rounded-md border border-divider bg-elevated"><EmptyState icon="alert" title="Couldn't load the inbox" body={inboxError.value} action={<Button onClick={() => loadInbox(tab)}>Try again</Button>} /></div>
      ) : inboxLoading.value && items.value.length === 0 ? (
        <div class="grid gap-4 min-[1100px]:grid-cols-[386px_minmax(0,1fr)]" aria-busy="true"><div class="rounded-md border border-divider bg-elevated p-3">{[0, 1, 2, 3, 4].map((index) => <Skeleton key={index} class="mb-2 h-[61px] w-full" />)}</div><div class="hidden min-h-[512px] rounded-lg border border-divider bg-elevated p-7 min-[1100px]:block"><Skeleton class="h-8 w-3/5" /><Skeleton class="mt-8 h-14 w-full" /><Skeleton class="mt-10 h-32 w-full" /></div></div>
      ) : list.length === 0 ? (
        <div class="rounded-md border border-divider bg-elevated"><EmptyState icon="inbox" title={tab === 'new' ? 'Inbox zero — nice.' : `Nothing ${tab}`} body={tab === 'new' ? 'Star an email in Gmail or flag it in Outlook to bring it here.' : 'Items in this folder will appear here.'} /></div>
      ) : (
        <div class="grid items-stretch gap-4 min-[1100px]:grid-cols-[386px_minmax(0,1fr)]">
          <section class={mobilePaneOpen ? 'hidden min-[1100px]:block' : 'block'} aria-label="Message list">
            <ul class="max-h-[512px] overflow-y-auto rounded-md border border-divider bg-elevated" aria-label="Inbox messages">
              {list.map((item) => {
                const active = selected?.id === item.id;
                return <li key={item.id} class="border-b border-divider last:border-b-0">
                  <button type="button" aria-current={active ? 'true' : undefined} aria-label={`${item.fromName || item.fromEmail}: ${item.subject}`} onClick={() => setSelectedId(item.id)} class={`relative flex h-[72px] w-full items-center gap-3 px-4 text-left transition-colors ${active ? 'bg-hover' : 'hover:bg-hover/50'}`}>
                    {active && <span class="absolute inset-y-0 left-0 w-1 bg-accent" aria-hidden="true" />}
                    <SenderAvatar name={item.fromName || item.fromEmail} size={36} />
                    <span class="min-w-0 flex-1">
                      <span class="flex items-center justify-between gap-2"><span class={`truncate text-sm ${item.unread ? 'font-bold text-ink' : active ? 'font-semibold text-accent' : 'font-semibold text-secondary'}`}>{item.fromName || item.fromEmail}</span><span class="shrink-0 text-[13px] text-secondary">{messageDate(item.receivedAt, clockNow)}</span></span>
                      <span class="mt-1 block truncate text-sm font-semibold text-ink">{item.subject}</span>
                    </span>
                  </button>
                </li>;
              })}
            </ul>
          </section>

          {selected && <article id="inbox-reading-pane" tabIndex={-1} class={`${mobilePaneOpen ? 'flex' : 'hidden'} min-h-[512px] min-w-0 flex-col overflow-hidden rounded-lg border border-divider bg-elevated outline-none min-[1100px]:flex`} aria-labelledby="inbox-detail-title">
            <div class="flex min-h-0 flex-1 flex-col overflow-y-auto p-5 sm:p-7">
              <button type="button" class="mb-3 inline-flex min-h-11 items-center gap-1 self-start text-sm font-medium text-secondary hover:text-ink min-[1100px]:hidden" onClick={() => setSelectedId(null)}><Icon name="chevronLeft" size={16} />Back to inbox</button>
              <h2 id="inbox-detail-title" class="text-[21px] leading-snug font-bold tracking-[-0.02em] break-words">{selected.subject}</h2>
              <div class="mt-5 flex flex-wrap items-center gap-3">
                <SenderAvatar name={selected.fromName || selected.fromEmail} size={42} />
                <div class="min-w-0 flex-1"><p class="truncate text-[15px] font-semibold">{selected.fromName || selected.fromEmail}</p><p class="mt-0.5 text-[13px] text-secondary">{PROVIDER_LABEL[selected.provider]}{accountLabelOf(selected.accountId) ? ` · ${accountLabelOf(selected.accountId)}` : ''} · {messageDateLong(selected.receivedAt, clockNow)}</p></div>
                {selected.webUrl && <a href={selected.webUrl} target="_blank" rel="noopener noreferrer" class="text-sm font-semibold text-accent hover:underline">Open in {PROVIDER_LABEL[selected.provider]} ↗</a>}
              </div>
              <div class="my-5 border-t border-divider" />
              <div class="min-h-28 whitespace-pre-wrap break-words text-[15px] leading-[1.6] text-ink">{messageText(selected) || 'No message preview available.'}</div>
              {selected.attachments && selected.attachments.length > 0 && <ul class="mt-6 flex flex-wrap gap-2" aria-label="Attachments">{selected.attachments.map((attachment) => <li key={attachment.id}><a href={attachment.downloadUrl} download={attachment.filename} class="inline-flex h-10 max-w-[240px] items-center gap-2 rounded-sm border border-divider bg-elevated px-3 text-[13px] font-medium text-secondary hover:bg-hover hover:text-ink"><span class="truncate">{attachment.filename}</span><Icon name="download" size={14} /></a></li>)}</ul>}
            </div>
            <footer class="flex flex-wrap items-center gap-2 border-t border-divider px-5 py-4 sm:px-7">
              {selected.status === 'new' && <><Button variant="primary" icon="plus" class="h-[42px]" onClick={() => convert(selected)}>Convert to task</Button><Button variant="secondary" icon="archive" class="h-[42px]" onClick={() => void archive(selected)}>Archive</Button></>}
              {selected.status === 'converted' && selected.taskId && <Button icon="arrowRight" onClick={() => openTask(selected.taskId as string)}>Open task</Button>}
              {selected.status !== 'new' && <Button icon="undo" onClick={() => void setItemStatus(selected.id, 'new').then(async (ok) => { if (ok) await loadInbox('new'); })}>Move back to New</Button>}
              <span class="ml-auto text-[13px] tabular-nums text-secondary">{list.findIndex((item) => item.id === selected.id) + 1} of {list.length}</span>
              <IconButton icon="chevronLeft" label="Previous message" class="size-[38px] rounded-sm border border-divider" disabled={list.findIndex((item) => item.id === selected.id) <= 0} onClick={() => { const index = list.findIndex((item) => item.id === selected.id); const previous = list[index - 1]; if (previous) setSelectedId(previous.id); }} />
              <IconButton icon="chevronRight" label="Next message" class="size-[38px] rounded-sm border border-divider" disabled={list.findIndex((item) => item.id === selected.id) >= list.length - 1} onClick={() => { const index = list.findIndex((item) => item.id === selected.id); const next = list[index + 1]; if (next) setSelectedId(next.id); }} />
            </footer>
          </article>}
        </div>
      )}
    </div>
  );
}

function SourceFilter({ source, onChange, providers }: { source: Source; onChange: (source: Source) => void; providers: MailProvider[] }) {
  const label = sourceLabel(source);
  const labels = customLabels();
  const list = accounts.value;
  return (
    <Popover
      label="Filter inbox by source"
      width={250}
      trigger={(props) => (
        <Button variant="secondary" size="sm" class="h-[38px] min-w-[148px] max-w-[240px] justify-between px-3 text-[13px]" {...props}>
          <span class="truncate">{label}</span>
          <Icon name="chevronDown" size={14} class="shrink-0" />
        </Button>
      )}
    >
      {(close) => (
        <>
          <MenuItem checked={source === 'all'} onSelect={() => { onChange('all'); close(); }}>
            All sources
          </MenuItem>
          {labels.length > 0 && (
            <>
              <MenuSeparator />
              <MenuLabel>Categories</MenuLabel>
              {labels.map((name) => (
                <MenuItem key={`label:${name}`} checked={source === `label:${name}`} icon="tag" onSelect={() => { onChange(`label:${name}`); close(); }}>
                  {name}
                </MenuItem>
              ))}
            </>
          )}
          {providers.length > 0 && (
            <>
              <MenuSeparator />
              <MenuLabel>Providers</MenuLabel>
              {providers.map((provider) => (
                <MenuItem key={provider} checked={source === provider} icon="mail" onSelect={() => { onChange(provider); close(); }}>
                  {PROVIDER_LABEL[provider]}
                </MenuItem>
              ))}
            </>
          )}
          {list.length > 1 && (
            <>
              <MenuSeparator />
              <MenuLabel>Mailboxes</MenuLabel>
              {list.map((account) => {
                const custom = account.label?.trim();
                return (
                  <MenuItem key={account.id} checked={source === `account:${account.id}`} icon="mail" onSelect={() => { onChange(`account:${account.id}`); close(); }}>
                    {custom ? `${custom} · ${account.email}` : `${PROVIDER_LABEL[account.provider]} · ${account.email}`}
                  </MenuItem>
                );
              })}
            </>
          )}
        </>
      )}
    </Popover>
  );
}

function SenderAvatar({ name, size, rounded = false }: { name: string; size: number; rounded?: boolean }) {
  const palettes = [
    ['#123b30', '#64e7b5'], ['#29213c', '#ad91fe'], ['#3b2b1d', '#ffbd74'], ['#18344a', '#8bc4ff'],
  ];
  let hash = 0;
  for (const char of name.toLowerCase()) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  const colors = palettes[Math.abs(hash) % palettes.length] ?? ['#123b30', '#64e7b5'];
  return <span aria-hidden="true" class={`inline-flex shrink-0 items-center justify-center font-semibold ${rounded ? 'rounded-[12px] text-[14px]' : 'rounded-full text-xs'}`} style={{ width: `${size}px`, height: `${size}px`, backgroundColor: colors[0], color: colors[1] }}>{initials(name)}</span>;
}

function messageDate(timestamp: number, now: number) {
  const received = new Date(timestamp);
  const current = new Date(now);
  return received.getFullYear() === current.getFullYear() && received.getMonth() === current.getMonth() && received.getDate() === current.getDate() ? formatTime(timestamp) : formatDate(timestamp);
}

function messageDateLong(timestamp: number, now: number) {
  return messageDate(timestamp, now) === formatTime(timestamp) ? `Today at ${formatTime(timestamp)}` : formatDate(timestamp);
}

/** Email HTML is flattened to decoded text before rendering; active markup and remote-resource tags are removed. */
function messageText(item: InboxItem) {
  if (item.bodyText) return item.bodyText;
  if (item.bodyHtml) {
    const plain = item.bodyHtml
      .replace(/<(script|style|iframe|object|embed|form|img|video|audio|svg|picture|source|link)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<(script|style|iframe|object|embed|form|img|video|audio|svg|picture|source|link)\b[^>]*\/?>/gi, ' ')
      .replace(/<\s*br\s*\/?>/gi, '\n')
      .replace(/<\s*\/(p|div|li|tr|h[1-6])\s*>/gi, '\n')
      .replace(/<[^>]*>/g, ' ')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    const decoder = document.createElement('textarea');
    decoder.innerHTML = plain;
    return decoder.value;
  }
  return item.snippet;
}

/** Toolbar menu for connecting another mailbox without leaving the Inbox. */
function AddInboxMenu() {
  const providers = (['google', 'microsoft'] as const).filter((provider) => available.value[provider]);
  if (providers.length === 0) return <a href="/app/settings#integrations" class={buttonClass('secondary', 'sm', 'h-[38px] px-3')}>+ Add inbox</a>;
  const connected = new Set(accounts.value.map((account) => account.provider));
  return <Popover label="Add an inbox" width={240} trigger={(props) => <Button variant="secondary" size="sm" icon="plus" class="h-[38px] px-3" {...props}>Add inbox</Button>}>
    {(close) => <><MenuLabel>Connect a mailbox</MenuLabel>{providers.map((provider) => <MenuItem key={provider} icon="mail" onSelect={() => { close(); window.location.assign(connectUrl(provider)); }}>{connected.has(provider) ? `Another ${PROVIDER_LABEL[provider]} account` : PROVIDER_LABEL[provider]}</MenuItem>)}</>}
  </Popover>;
}

export function ConnectPanel() {
  const providers = ['google', 'microsoft'] as const;
  return <div class="rounded-lg border border-divider bg-elevated px-6 py-12 text-center"><span class="mx-auto inline-flex size-12 items-center justify-center rounded-full bg-accent-soft text-accent"><Icon name="inbox" size={22} /></span><h2 class="mt-4 text-lg font-bold tracking-[-0.02em]">Connect your email</h2><p class="mx-auto mt-1 max-w-md text-sm text-secondary">Bring starred Gmail and flagged Outlook messages into your Inbox, then turn them into tasks. Access is read-only, and you can disconnect anytime.</p><div class="mt-6 flex flex-wrap justify-center gap-3">{providers.map((provider) => available.value[provider] ? <a key={provider} href={connectUrl(provider)} class={buttonClass('primary', 'md')}><Icon name="mail" size={16} />Connect {PROVIDER_LABEL[provider]}</a> : <span key={provider} class="inline-flex h-10 items-center rounded-sm border border-dashed border-divider px-4 text-sm text-mute">{PROVIDER_LABEL[provider]} isn't set up on the server yet</span>)}</div>{(!available.value.google || !available.value.microsoft) && <p class="mx-auto mt-4 max-w-md text-xs text-mute">An admin adds the OAuth credentials in Cloudflare. See README → Email integrations.</p>}</div>;
}

/* ---------------- Phone queue (Mobile UI v4, frame 04) ---------------- */

/** Messages shown before "View all"; the server already returns the newest 200 per status. */
const MOBILE_PAGE = 6;
const VIEW_KEY = 'tm:inbox-mobile-view';
let pageRestored = false;

function readView(): { all: boolean; scrollY: number } {
  try {
    const v = JSON.parse(sessionStorage.getItem(VIEW_KEY) ?? 'null') as { all?: boolean; scrollY?: number } | null;
    return { all: !!v?.all, scrollY: typeof v?.scrollY === 'number' ? v.scrollY : 0 };
  } catch {
    return { all: false, scrollY: 0 };
  }
}

function MobileQueue({
  tab,
  onTab,
  source,
  onSource,
  list,
  syncLabel,
  noAccounts,
  now,
  onOpen,
  showAll,
  setShowAll,
}: {
  tab: ItemStatus;
  onTab: (tab: ItemStatus) => void;
  source: Source;
  onSource: (source: Source) => void;
  list: InboxItem[];
  syncLabel: string;
  noAccounts: boolean;
  now: number;
  onOpen: (id: string) => void;
  showAll: boolean;
  setShowAll: (all: boolean) => void;
}) {
  const failing = accounts.value.filter((account) => account.lastError);
  const shown = showAll ? list : list.slice(0, MOBILE_PAGE);

  // Coming back to the Inbox from another page: return to where the list was, once it has loaded (once per visit;
  // returning from a message within the page is handled by the Inbox itself).
  useLayoutEffect(() => {
    if (pageRestored || list.length === 0) return;
    pageRestored = true;
    const { scrollY } = readView();
    if (scrollY > 0) window.scrollTo(0, scrollY);
  }, [list.length]);
  useEffect(() => {
    const save = () => {
      try {
        sessionStorage.setItem(VIEW_KEY, JSON.stringify({ all: showAll, scrollY: window.scrollY }));
      } catch {
        /* storage unavailable */
      }
    };
    window.addEventListener('pagehide', save);
    return () => window.removeEventListener('pagehide', save);
  }, [showAll]);

  return (
    <div class="space-y-4 pt-1">
      <h1 class="sr-only">Inbox</h1>
      {noAccounts ? (
        <ConnectPanel />
      ) : (
        <>
          <div role="tablist" aria-label="Inbox status" class="grid grid-cols-3 gap-1 rounded-[14px] border border-divider bg-elevated p-1">
            {TABS.map((item) => {
              const on = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={on}
                  onClick={() => onTab(item.id)}
                  class={`inline-flex h-11 min-w-0 items-center justify-center gap-1.5 rounded-[11px] px-1 text-[15px] font-semibold transition-colors ${on ? 'bg-accent-soft text-accent' : 'text-secondary hover:text-ink'}`}
                >
                  <span class="truncate">{item.label}</span>
                  {item.id === 'new' && counts.value.new > 0 && <span class="tabular-nums">{counts.value.new}</span>}
                </button>
              );
            })}
          </div>

          <div class="flex items-stretch gap-2.5 max-[359px]:gap-2">
            <MobileSourceFilter source={source} onChange={onSource} />
            <button
              type="button"
              disabled={syncing.value}
              onClick={() => syncInbox({ force: true, status: tab })}
              class="inline-flex h-11 min-w-0 flex-1 items-center justify-center gap-2 rounded-[12px] border border-divider bg-elevated px-3 text-[15px] font-semibold transition-colors hover:bg-hover disabled:opacity-60 max-[359px]:px-2 max-[359px]:text-[14px]"
            >
              {syncing.value && <Icon name="refresh" size={15} class="motion-safe:animate-spin" />}
              <span class="truncate">{syncing.value ? 'Syncing…' : 'Sync now'}</span>
            </button>
            <MobileInboxMore />
          </div>

          <div class="flex flex-wrap items-center justify-between gap-x-3">
            <p class="text-[14px] text-secondary" aria-live="polite">
              {syncLabel}
            </p>
            <MobileAddInbox />
          </div>

          {failing.length > 0 && (
            <ul class="space-y-2" aria-label="Mailboxes that need attention">
              {failing.map((account) => (
                <li key={account.id} class="rounded-md border border-warning/40 bg-warning-soft px-4 py-3 text-[14px]">
                  <p class="flex items-start gap-2 font-semibold text-warning">
                    <Icon name="alert" size={15} class="mt-0.5 shrink-0" />
                    <span class="min-w-0 [overflow-wrap:anywhere]">
                      {PROVIDER_LABEL[account.provider]} · {account.email} isn’t syncing
                    </span>
                  </p>
                  <p class="mt-1 text-secondary [overflow-wrap:anywhere]">{account.lastError}</p>
                  <div class="mt-2 flex flex-wrap gap-x-4">
                    <a href={connectUrl(account.provider)} class="inline-flex min-h-11 items-center font-semibold text-accent">
                      Reconnect
                    </a>
                    <button type="button" disabled={syncing.value} onClick={() => syncInbox({ force: true, status: tab })} class="inline-flex min-h-11 items-center font-semibold text-accent disabled:opacity-60">
                      Retry sync
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}

          {inboxError.value ? (
            <div class="rounded-md border border-divider bg-elevated">
              <EmptyState icon="alert" title="Couldn't load the inbox" body={inboxError.value} action={<Button onClick={() => loadInbox(tab)}>Try again</Button>} />
            </div>
          ) : inboxLoading.value && items.value.length === 0 ? (
            <div role="status" class="rounded-md border border-divider bg-elevated p-3" aria-busy="true" aria-label="Loading messages">
              {[0, 1, 2, 3].map((index) => (
                <Skeleton key={index} class="mb-2 h-[64px] w-full last:mb-0" />
              ))}
            </div>
          ) : list.length === 0 ? (
            <div class="rounded-md border border-divider bg-elevated">
              <EmptyState
                icon="inbox"
                title={source !== 'all' ? `Nothing ${tab === 'new' ? 'new' : tab} from ${sourceLabel(source)}` : tab === 'new' ? 'Inbox zero — nice.' : `Nothing ${tab}`}
                body={source !== 'all' ? 'Try All sources.' : tab === 'new' ? 'Star an email in Gmail or flag it in Outlook to bring it here.' : 'Items in this folder will appear here.'}
                action={source !== 'all' ? <Button onClick={() => onSource('all')}>Show all sources</Button> : undefined}
              />
            </div>
          ) : (
            <>
              <ul class="overflow-hidden rounded-md border border-divider bg-elevated" aria-label="Inbox messages">
                {shown.map((item) => (
                  <MobileMessageRow key={item.id} item={item} now={now} onOpen={onOpen} />
                ))}
              </ul>
              {list.length > shown.length && (
                <button type="button" onClick={() => setShowAll(true)} class="inline-flex min-h-11 items-center gap-1 px-1 text-[15px] font-medium text-accent">
                  View all {list.length} messages
                  <Icon name="chevronRight" size={16} />
                </button>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

function MobileMessageRow({ item, now, onOpen }: { item: InboxItem; now: number; onOpen: (id: string) => void }) {
  const sender = item.fromName || item.fromEmail;
  const when = messageDate(item.receivedAt, now);
  return (
    <li class="mx-4 border-b border-divider last:border-b-0">
      <button
        type="button"
        onClick={() => onOpen(item.id)}
        aria-label={`${item.unread ? 'Unread. ' : ''}${sender}: ${item.subject}, ${when}`}
        class="-mx-4 flex w-[calc(100%+2rem)] items-start gap-3.5 px-4 py-3.5 text-left transition-colors hover:bg-hover/50"
      >
        <SenderAvatar name={sender} size={38} rounded />
        <span class="min-w-0 flex-1">
          <span class="flex items-baseline justify-between gap-3">
            <span class={`truncate text-[15px] ${item.unread ? 'font-semibold text-ink' : 'text-secondary'}`}>{sender}</span>
            <span class="shrink-0 text-[13px] font-semibold text-secondary tabular-nums">{when}</span>
          </span>
          <span class="mt-0.5 line-clamp-2 text-[16px] leading-snug font-semibold text-ink [overflow-wrap:anywhere]">{item.subject || '(No subject)'}</span>
        </span>
      </button>
    </li>
  );
}

function MobileSourceFilter({ source, onChange }: { source: Source; onChange: (source: Source) => void }) {
  const labels = customLabels();
  return (
    <Popover
      label="Filter inbox by source"
      width={260}
      sheet
      trigger={(props) => (
        <button
          type="button"
          class="inline-flex h-11 min-w-0 flex-[1.3] items-center justify-center gap-1.5 rounded-[12px] border border-divider bg-elevated px-3 text-[15px] font-semibold transition-colors hover:bg-hover max-[359px]:gap-1 max-[359px]:px-2 max-[359px]:text-[14px]"
          {...props}
        >
          <span class="truncate">{sourceLabel(source)}</span>
          <Icon name="chevronDown" size={16} class="shrink-0" />
        </button>
      )}
    >
      {(close) => (
        <div class="p-1">
          <MenuItem class="min-h-11" checked={source === 'all'} onSelect={() => { onChange('all'); close(); }}>
            All sources
          </MenuItem>
          {labels.length > 0 && (
            <>
              <MenuSeparator />
              <MenuLabel>Categories</MenuLabel>
              {labels.map((name) => (
                <MenuItem key={`label:${name}`} class="min-h-11" icon="tag" checked={source === `label:${name}`} onSelect={() => { onChange(`label:${name}`); close(); }}>
                  {name}
                </MenuItem>
              ))}
              <MenuSeparator />
              <MenuLabel>Mailboxes</MenuLabel>
            </>
          )}
          {accounts.value.map((account) => {
            const custom = account.label?.trim();
            return (
              <MenuItem key={account.id} class="min-h-11" icon="mail" checked={source === `account:${account.id}`} onSelect={() => { onChange(`account:${account.id}`); close(); }}>
                {custom ? `${custom} · ${account.email}` : `${PROVIDER_LABEL[account.provider]} · ${account.email}`}
              </MenuItem>
            );
          })}
        </div>
      )}
    </Popover>
  );
}

/** Mailbox management: each mailbox's last sync, reconnecting one that failed, and the full settings. */
function MobileInboxMore() {
  return (
    <Popover
      label="Inbox options"
      width={280}
      sheet
      trigger={(props) => (
        <button type="button" aria-label="Inbox options" class="inline-flex h-11 w-[52px] shrink-0 max-[359px]:w-11 items-center justify-center rounded-[12px] border border-divider bg-elevated text-ink transition-colors hover:bg-hover" {...props}>
          <Icon name="more" size={20} />
        </button>
      )}
    >
      {(close) => (
        <div class="p-1">
          <MenuLabel>Mailboxes</MenuLabel>
          {accounts.value.map((account) =>
            account.lastError ? (
              <MenuItem key={account.id} class="min-h-11" icon="alert" onSelect={() => { close(); window.location.assign(connectUrl(account.provider)); }}>
                Reconnect {account.email}
              </MenuItem>
            ) : (
              <p key={account.id} class="px-2 py-2 text-[13px] text-secondary">
                <span class="block truncate font-medium text-ink">
                  {account.label?.trim() ? `${accountDisplayLabel(account)} · ${account.email}` : `${PROVIDER_LABEL[account.provider]} · ${account.email}`}
                </span>
                {account.lastSyncAt ? `Synced ${timeAgo(account.lastSyncAt)}` : 'Not synced yet'}
              </p>
            ),
          )}
          <MenuSeparator />
          <MenuItem class="min-h-11" icon="settings" onSelect={() => { close(); window.location.assign('/app/settings#integrations'); }}>
            Manage mailboxes
          </MenuItem>
        </div>
      )}
    </Popover>
  );
}

/** "+ Add inbox": connects another mailbox (it never creates a task). */
function MobileAddInbox() {
  const providers = (['google', 'microsoft'] as const).filter((provider) => available.value[provider]);
  const cls = 'inline-flex min-h-11 items-center gap-1.5 text-[15px] font-semibold text-accent';
  if (providers.length === 0)
    return (
      <a href="/app/settings#integrations" class={cls}>
        <Icon name="plus" size={16} />
        Add inbox
      </a>
    );
  const connected = new Set(accounts.value.map((account) => account.provider));
  return (
    <Popover
      label="Add an inbox"
      width={260}
      sheet
      trigger={(props) => (
        <button type="button" class={cls} {...props}>
          <Icon name="plus" size={16} />
          Add inbox
        </button>
      )}
    >
      {(close) => (
        <div class="p-1">
          <MenuLabel>Connect a mailbox</MenuLabel>
          {providers.map((provider) => (
            <MenuItem key={provider} class="min-h-11" icon="mail" onSelect={() => { close(); window.location.assign(connectUrl(provider)); }}>
              {connected.has(provider) ? `Another ${PROVIDER_LABEL[provider]} account` : PROVIDER_LABEL[provider]}
            </MenuItem>
          ))}
        </div>
      )}
    </Popover>
  );
}

/* ---------------- Phone reader (Mobile UI v4, frame 05) ---------------- */

/**
 * A full-screen modal over the queue: everything behind it is inert, Escape and the phone's Back return to the
 * queue, and Archive / Convert to task stay above the safe area. Email bodies are shown as plain text only.
 */
function MobileReader({
  item,
  now,
  onClose,
  onConvert,
  onArchive,
  onRestore,
}: {
  item: InboxItem;
  now: number;
  onClose: () => void;
  onConvert: () => void;
  onArchive: () => void;
  onRestore: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const sender = item.fromName || item.fromEmail;
  const body = messageText(item);
  // Quick Add is already open for this message: a second tap must not start a second conversion.
  const converting = quickAddOpen.value && quickAddInboxId.value === item.id;

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (!d.open) d.showModal();
    d.querySelector<HTMLElement>('#inbox-reader-title')?.focus();
    return () => {
      if (d.open) d.close();
    };
  }, []);

  const footerBtn = 'inline-flex h-12 min-w-0 items-center justify-center gap-2 rounded-[12px] px-4 text-[16px] font-semibold transition-colors disabled:opacity-60';
  return (
    <dialog
      ref={ref}
      aria-labelledby="inbox-reader-title"
      data-inbox-reader
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      class="m-0 h-dvh max-h-none w-full max-w-none bg-surface p-0 text-ink backdrop:bg-surface open:animate-fade-in"
    >
      <div class="flex h-full flex-col">
        <header class="flex shrink-0 items-center justify-between gap-2 px-2 pt-[max(8px,env(safe-area-inset-top))] pb-1">
          <button type="button" onClick={onClose} aria-label="Back to inbox" class="inline-flex min-h-11 items-center gap-2 rounded-sm px-2 text-[24px] font-bold tracking-[-0.03em]">
            <Icon name="chevronLeft" size={24} class="text-accent" />
            Inbox
          </button>
          <button type="button" onClick={onClose} aria-label="Close message" class="inline-flex size-11 items-center justify-center rounded-full text-secondary transition-colors hover:bg-hover hover:text-ink">
            <Icon name="x" size={22} />
          </button>
        </header>

        <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-[18px] pb-6">
          {item.webUrl && (
            <div class="flex justify-end">
              <a href={item.webUrl} target="_blank" rel="noopener noreferrer" class="inline-flex min-h-11 items-center gap-1 text-[15px] font-semibold text-accent">
                Open in {PROVIDER_LABEL[item.provider]}
                <span aria-hidden="true">↗</span>
                <span class="sr-only">(opens in a new tab)</span>
              </a>
            </div>
          )}
          <h2 id="inbox-reader-title" tabIndex={-1} class="mt-3 text-[28px] leading-[1.15] font-bold tracking-[-0.03em] [overflow-wrap:anywhere] focus:outline-none">
            {item.subject || '(No subject)'}
          </h2>
          <div class="mt-5 flex items-center gap-3.5">
            <SenderAvatar name={sender} size={46} rounded />
            <div class="min-w-0 flex-1">
              <p class="text-[16px] font-semibold [overflow-wrap:anywhere]">{sender}</p>
              <p class="text-[14px] text-secondary">{messageDateLong(item.receivedAt, now)}</p>
              <p class="text-[13px] text-mute [overflow-wrap:anywhere]">
                {item.fromName ? `${item.fromEmail} · ` : ''}via {PROVIDER_LABEL[item.provider]}
                {accountLabelOf(item.accountId) ? ` · ${accountLabelOf(item.accountId)}` : ''}
                {item.accountEmail ? ` (${item.accountEmail})` : ''}
              </p>
            </div>
          </div>
          {item.status !== 'new' && (
            <p class="mt-5 rounded-md border border-divider bg-elevated px-4 py-3 text-[14px] text-secondary">
              {item.status === 'converted' ? 'Converted to a task.' : 'Archived.'}
            </p>
          )}
          <div class="mt-6 text-[16px] leading-[1.7] whitespace-pre-wrap text-ink [overflow-wrap:anywhere]">{body || 'No message preview available.'}</div>
          {item.attachments && item.attachments.length > 0 && (
            <ul class="mt-6 flex flex-col items-start gap-2" aria-label="Attachments">
              {item.attachments.map((attachment) => (
                <li key={attachment.id} class="max-w-full">
                  <a
                    href={attachment.downloadUrl}
                    download={attachment.filename}
                    class="inline-flex h-11 max-w-full items-center gap-2 rounded-[12px] border border-divider bg-elevated px-5 text-[15px] font-semibold transition-colors hover:bg-hover"
                  >
                    <span class="truncate">{attachment.filename}</span>
                    <Icon name="download" size={16} class="shrink-0" />
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>

        <footer class="grid shrink-0 grid-cols-[minmax(0,0.85fr)_minmax(0,1.6fr)] gap-3 px-[18px] pt-3 pb-[max(14px,env(safe-area-inset-bottom))]">
          {item.status === 'new' ? (
            <>
              <button type="button" onClick={onArchive} class={`${footerBtn} border border-divider bg-elevated hover:bg-hover`}>
                Archive
              </button>
              <button type="button" onClick={onConvert} disabled={converting} aria-busy={converting || undefined} class={`${footerBtn} bg-brand text-on-inverse hover:bg-brand-hover`}>
                Convert to task
              </button>
            </>
          ) : (
            <>
              <button type="button" onClick={onRestore} class={`${footerBtn} border border-divider bg-elevated hover:bg-hover`}>
                Move to New
              </button>
              {item.status === 'converted' && item.taskId ? (
                <button type="button" onClick={() => openTask(item.taskId as string)} class={`${footerBtn} bg-brand text-on-inverse hover:bg-brand-hover`}>
                  Open task
                </button>
              ) : (
                <span />
              )}
            </>
          )}
        </footer>
      </div>
    </dialog>
  );
}
