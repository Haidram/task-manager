import { useEffect, useState } from 'preact/hooks';
import { formatDate, formatTime, timeAgo } from '../lib/dates';
import { parseQuickAdd } from '../lib/nlp';
import {
  accounts, accountsLoaded, available, connectUrl, counts, type InboxItem, inboxError, inboxLoading, type ItemStatus,
  items, loadAccounts, loadInbox, type MailProvider, PROVIDER_LABEL, setItemStatus, syncInbox, syncing,
} from '../lib/inbox';
import { state, toast } from '../lib/store';
import { openQuickAdd, openTask } from '../lib/ui-state';
import { Icon } from '../ui/icons';
import { Button, buttonClass, EmptyState, IconButton, initials, MenuItem, MenuLabel, Popover, Skeleton } from '../ui/primitives';

const TABS: { id: ItemStatus; label: string }[] = [
  { id: 'new', label: 'New' },
  { id: 'converted', label: 'Converted' },
  { id: 'archived', label: 'Archived' },
];

export function Inbox() {
  const [tab, setTab] = useState<ItemStatus>('new');
  const [source, setSource] = useState<MailProvider | 'all'>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [clockNow, setClockNow] = useState(Date.now());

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
    const timer = setInterval(() => setClockNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const changeTab = (next: ItemStatus) => {
    setTab(next);
    setSelectedId(null);
    void loadInbox(next);
  };
  const list = items.value.filter((item) => source === 'all' || item.provider === source);
  const selected = list.find((item) => item.id === selectedId) ?? list[0] ?? null;
  const connectedProviders = [...new Set(accounts.value.map((account) => account.provider))];
  const lastSync = accounts.value.reduce<number | null>((latest, account) => account.lastSyncAt && (!latest || account.lastSyncAt > latest) ? account.lastSyncAt : latest, null);
  const noAccounts = accountsLoaded.value && accounts.value.length === 0;
  const mobilePaneOpen = selectedId != null && list.some((item) => item.id === selectedId);
  const listKey = list.map((item) => item.id).join('|');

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

  return (
    <div class="inbox-page">
      <header class="mb-5 flex flex-wrap items-center justify-between gap-4">
        <h1 class="text-[31px] leading-tight font-bold tracking-[-0.035em]">Inbox</h1>
        <div class="flex flex-wrap items-center justify-end gap-3">
          <span class="text-[13px] text-secondary" aria-live="polite">{syncing.value ? 'Syncing…' : syncLabel}</span>
          <Button variant="secondary" class="h-[38px] gap-2 rounded-sm px-3 text-[13px]" disabled={syncing.value} onClick={() => syncInbox({ force: true, status: tab })}>
            <Icon name="refresh" size={15} class={syncing.value ? 'animate-spin' : ''} />{syncing.value ? 'Syncing…' : 'Sync now'}
          </Button>
          <AddInboxMenu />
          <a href="/app/settings#integrations" class={buttonClass('secondary', 'sm', 'h-[38px] px-4')}>Manage</a>
        </div>
      </header>

      {!noAccounts && <div class="mb-5 flex flex-wrap items-center justify-between gap-3">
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
              <button type="button" class="mb-3 inline-flex items-center gap-1 self-start text-sm font-medium text-secondary hover:text-ink min-[1100px]:hidden" onClick={() => setSelectedId(null)}><Icon name="chevronLeft" size={16} />Back to inbox</button>
              <h2 id="inbox-detail-title" class="text-[21px] leading-snug font-bold tracking-[-0.02em] break-words">{selected.subject}</h2>
              <div class="mt-5 flex flex-wrap items-center gap-3">
                <SenderAvatar name={selected.fromName || selected.fromEmail} size={42} />
                <div class="min-w-0 flex-1"><p class="truncate text-[15px] font-semibold">{selected.fromName || selected.fromEmail}</p><p class="mt-0.5 text-[13px] text-secondary">{PROVIDER_LABEL[selected.provider]} · {messageDateLong(selected.receivedAt, clockNow)}</p></div>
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

function SourceFilter({ source, onChange, providers }: { source: MailProvider | 'all'; onChange: (source: MailProvider | 'all') => void; providers: MailProvider[] }) {
  const label = source === 'all' ? 'All sources' : PROVIDER_LABEL[source];
  return <Popover label="Filter inbox by source" width={190} trigger={(props) => <Button variant="secondary" size="sm" class="h-[38px] w-[148px] justify-between px-3 text-[13px]" {...props}>{label}<Icon name="chevronDown" size={14} /></Button>}>
    {(close) => <><MenuItem checked={source === 'all'} onSelect={() => { onChange('all'); close(); }}>All sources</MenuItem>{providers.map((provider) => <MenuItem key={provider} checked={source === provider} icon="mail" onSelect={() => { onChange(provider); close(); }}>{PROVIDER_LABEL[provider]}</MenuItem>)}</>}
  </Popover>;
}

function SenderAvatar({ name, size }: { name: string; size: number }) {
  const palettes = [
    ['#123b30', '#64e7b5'], ['#29213c', '#ad91fe'], ['#3b2b1d', '#ffbd74'], ['#18344a', '#8bc4ff'],
  ];
  let hash = 0;
  for (const char of name.toLowerCase()) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  const colors = palettes[Math.abs(hash) % palettes.length] ?? ['#123b30', '#64e7b5'];
  return <span aria-hidden="true" class="inline-flex shrink-0 items-center justify-center rounded-full text-xs font-semibold" style={{ width: `${size}px`, height: `${size}px`, backgroundColor: colors[0], color: colors[1] }}>{initials(name)}</span>;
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
