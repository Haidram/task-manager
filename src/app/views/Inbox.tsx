import { useState } from 'preact/hooks';
import { timeAgo } from '../lib/dates';
import { commit, state, truncate } from '../lib/store';
import type { InboxItem, InboxSource } from '../lib/types';
import { newTask, openTask } from '../lib/ui-state';
import { Icon, type IconName } from '../ui/icons';
import { Button, EmptyState, PageHeader, Segmented } from '../ui/primitives';

const SOURCE: Record<InboxSource, { label: string; icon: IconName }> = {
  email: { label: 'Email', icon: 'mail' },
  github: { label: 'GitHub', icon: 'github' },
  slack: { label: 'Slack', icon: 'message' },
  calendar: { label: 'Calendar', icon: 'calendar' },
};

type Tab = 'new' | 'converted' | 'archived';

function setItemStatus(item: InboxItem, status: InboxItem['status'], label: string) {
  commit(label, (d) => {
    const x = d.inbox.find((i) => i.id === item.id);
    if (x) x.status = status;
  });
}

export function Inbox() {
  const [tab, setTab] = useState<Tab>('new');
  const [source, setSource] = useState<InboxSource | 'all'>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const items = state.value.inbox
    .filter((i) => i.status === tab && (source === 'all' || i.source === source))
    .sort((a, b) => b.receivedAt - a.receivedAt);
  const selected = items.find((i) => i.id === selectedId) ?? items[0] ?? null;
  const counts = (s: Tab) => state.value.inbox.filter((i) => i.status === s).length;

  const convert = (item: InboxItem) => {
    newTask({ title: item.title, description: `${item.body}

From ${SOURCE[item.source].label}: ${item.from}`, source: item.source }, item.id);
  };

  return (
    <div>
      <PageHeader
        title="Inbox"
        description="Everything that might become a task, from every source, in one place."
        actions={
          <Segmented
            label="Inbox folder"
            value={tab}
            onChange={(v) => {
              setTab(v);
              setSelectedId(null);
            }}
            options={[
              { value: 'new', label: `New (${counts('new')})` },
              { value: 'converted', label: 'Converted' },
              { value: 'archived', label: 'Archived' },
            ]}
          />
        }
      />

      <fieldset class="mb-4 flex flex-wrap items-center gap-1.5">
        <legend class="sr-only">Filter by source</legend>
        {(['all', 'email', 'github', 'slack', 'calendar'] as const).map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={source === s}
            onClick={() => setSource(s)}
            class={`inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[13px] font-medium transition-colors ${
              source === s ? 'border-ink bg-inverse text-on-inverse' : 'border-divider text-secondary hover:bg-hover hover:text-ink'
            }`}
          >
            {s !== 'all' && <Icon name={SOURCE[s].icon} size={13} />}
            {s === 'all' ? 'All sources' : SOURCE[s].label}
          </button>
        ))}
      </fieldset>

      <p class="mb-4 flex items-start gap-2 rounded-md border border-divider bg-panel px-3 py-2.5 text-sm text-secondary">
        <Icon name="plug" size={15} class="mt-0.5" />
        These are sample items. Live email, GitHub, Slack and calendar connections arrive with integrations.
      </p>

      {items.length === 0 ? (
        <div class="rounded-md border border-divider">
          <EmptyState icon="inbox" title={tab === 'new' ? 'Inbox zero' : `Nothing ${tab}`} body={tab === 'new' ? 'New items from your sources will land here.' : 'Items you process will show up here.'} />
        </div>
      ) : (
        <div class="grid overflow-hidden rounded-md border border-divider md:grid-cols-[minmax(0,340px)_1fr]">
          <ul class="max-h-[640px] overflow-y-auto border-divider md:border-r" aria-label="Inbox items">
            {items.map((i) => {
              const active = selected?.id === i.id;
              return (
                <li key={i.id} class="border-b border-divider last:border-b-0">
                  <button
                    type="button"
                    aria-current={active ? 'true' : undefined}
                    onClick={() => setSelectedId(i.id)}
                    class={`flex w-full items-start gap-3 px-4 py-3 text-left transition-colors ${active ? 'bg-hover' : 'hover:bg-panel'}`}
                  >
                    <span class="mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-full border border-divider bg-elevated text-secondary">
                      <Icon name={SOURCE[i.source].icon} size={14} />
                    </span>
                    <span class="min-w-0 flex-1">
                      <span class="flex items-center justify-between gap-2">
                        <span class="truncate text-xs text-secondary">{i.from}</span>
                        <span class="shrink-0 text-[11px] text-mute">{timeAgo(i.receivedAt)}</span>
                      </span>
                      <span class="mt-0.5 block truncate text-sm font-medium">{i.title}</span>
                      <span class="mt-0.5 line-clamp-1 text-xs text-secondary">{i.body}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          {selected && (
            <article class="hidden min-w-0 p-6 md:block" aria-labelledby="inbox-detail-title">
              <p class="eyebrow flex items-center gap-1.5">
                <Icon name={SOURCE[selected.source].icon} size={12} />
                {SOURCE[selected.source].label} · {timeAgo(selected.receivedAt)}
              </p>
              <h2 id="inbox-detail-title" class="mt-2 text-xl font-semibold tracking-[-0.02em]">
                {selected.title}
              </h2>
              <p class="mt-1 text-sm text-secondary">From {selected.from}</p>
              <p class="mt-5 text-sm leading-relaxed whitespace-pre-line">{selected.body}</p>
              <ItemActions item={selected} onConvert={convert} />
            </article>
          )}
        </div>
      )}
      {/* Mobile: actions under the list for the selected item */}
      {selected && (
        <div class="mt-4 rounded-md border border-divider p-4 md:hidden">
          <p class="text-sm font-medium">{selected.title}</p>
          <p class="mt-2 text-sm text-secondary">{selected.body}</p>
          <ItemActions item={selected} onConvert={convert} />
        </div>
      )}
    </div>
  );
}

function ItemActions({ item, onConvert }: { item: InboxItem; onConvert: (i: InboxItem) => void }) {
  return (
    <div class="mt-6 flex flex-wrap gap-2">
      {item.status === 'new' && (
        <>
          <Button variant="primary" icon="plus" onClick={() => onConvert(item)}>
            Convert to Task
          </Button>
          <Button icon="archive" onClick={() => setItemStatus(item, 'archived', `Archived “${truncate(item.title)}”`)}>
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
        <Button icon="undo" onClick={() => setItemStatus(item, 'new', 'Moved back to Inbox')}>
          Move Back to Inbox
        </Button>
      )}
    </div>
  );
}
