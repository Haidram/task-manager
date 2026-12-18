import { useId, useState } from 'preact/hooks';
import { liveTasks, state } from '../lib/store';
import { activeCount, DUE_LABEL, DUE_OPTIONS, filterChips, type PopoverKey, resetPopover } from '../lib/task-filters';
import { type DueFilter, matchesFilter, type TaskFilter } from '../lib/tasks';
import { PRIORITIES, PRIORITY_LABEL, type Priority, SELF_ID } from '../lib/types';
import { Icon } from '../ui/icons';
import { Button, categoryColorVar, ListboxSelect, Popover } from '../ui/primitives';

/** "Filters +" in the toolbar, or "Filters · 2" in accent when filters are applied. Opens the staged filter form. */
export function FiltersButton({ filter, onApply, class: cls = '' }: { filter: TaskFilter; onApply: (f: TaskFilter) => void; class?: string }) {
  const n = activeCount(filter);
  return (
    <Popover
      kind="dialog"
      label="Filters"
      align="end"
      width={378}
      panelClass="rounded-md border border-mute/40 bg-hover p-[22px] shadow-float"
      trigger={(p) => (
        <Button {...p} class={`${cls} ${n ? 'text-accent' : ''}`}>
          Filters
          {n > 0 ? (
            <span class="tabular-nums">
              <span aria-hidden="true">· </span>
              {n}
              <span class="sr-only"> active</span>
            </span>
          ) : (
            <Icon name="plus" size={14} class="text-secondary" />
          )}
        </Button>
      )}
    >
      {(close) => (
        <FilterForm
          initial={filter}
          onCancel={close}
          onApply={(f) => {
            onApply(f);
            close();
          }}
        />
      )}
    </Popover>
  );
}

/** Edits are staged here and only reach the page on "Show n tasks"; closing the popover any other way drops them. */
function FilterForm({ initial, onApply, onCancel }: { initial: TaskFilter; onApply: (f: TaskFilter) => void; onCancel: () => void }) {
  const [draft, setDraft] = useState(initial);
  const set = (patch: Partial<TaskFilter>) => setDraft((d) => ({ ...d, ...patch }));
  const s = state.value;
  const id = useId();
  const count = liveTasks.value.filter((t) => matchesFilter(t, draft, Date.now(), s.settings.weekStart)).length;

  return (
    <form
      aria-labelledby={`${id}-title`}
      onSubmit={(e) => {
        e.preventDefault();
        onApply(draft);
      }}
    >
      <div class="flex items-center justify-between gap-3">
        <h2 id={`${id}-title`} class="text-lg font-semibold tracking-[-0.01em]">
          Filters
        </h2>
        <button type="button" class="rounded-[6px] px-1 text-[13px] font-medium text-accent hover:underline" onClick={() => setDraft(resetPopover(draft))}>
          Reset all
        </button>
      </div>
      <div class="mt-4 space-y-[11px]">
        <ListboxSelect
          label="Priority"
          autoFocus
          value={draft.priority}
          onChange={(v) => set({ priority: v as TaskFilter['priority'] })}
          options={[{ value: 'any', label: 'Any' }, ...PRIORITIES.map((p: Priority) => ({ value: p, label: PRIORITY_LABEL[p] }))]}
        />
        <ListboxSelect
          label="Category"
          value={draft.category}
          onChange={(v) => set({ category: v })}
          options={[
            { value: 'any', label: 'All categories' },
            ...s.categories.map((c) => ({ value: c.id, label: c.name, dot: categoryColorVar(c) })),
            { value: 'none', label: 'Uncategorised' },
          ]}
        />
        <ListboxSelect
          label="Assignee"
          value={draft.assignee}
          onChange={(v) => set({ assignee: v })}
          options={[
            { value: 'any', label: 'Anyone' },
            { value: SELF_ID, label: 'Me' },
            ...s.members.filter((m) => m.id !== SELF_ID).map((m) => ({ value: m.id, label: m.name })),
          ]}
        />
        <ListboxSelect
          label="Due date"
          value={draft.due}
          onChange={(v) => set(v === 'custom' ? { due: v } : { due: v as DueFilter, from: '', to: '' })}
          options={DUE_OPTIONS.map((d) => ({ value: d, label: DUE_LABEL[d] }))}
        />
        {draft.due === 'custom' && (
          <fieldset class="grid grid-cols-2 gap-3">
            <legend class="sr-only">Custom due range</legend>
            <DateInput label="From" value={draft.from} max={draft.to || undefined} onChange={(from) => set({ from })} />
            <DateInput label="To" value={draft.to} min={draft.from || undefined} onChange={(to) => set({ to })} />
          </fieldset>
        )}
      </div>
      <div class="mt-[15px] grid grid-cols-2 gap-3">
        <Button onClick={onCancel} class="h-[42px] font-semibold">
          Cancel
        </Button>
        <Button type="submit" variant="primary" class="h-[42px] font-semibold tabular-nums">
          Show {count} {count === 1 ? 'task' : 'tasks'}
        </Button>
      </div>
    </form>
  );
}

function DateInput({ label, value, onChange, min, max }: { label: string; value: string; onChange: (v: string) => void; min?: string; max?: string }) {
  const id = useId();
  return (
    <div>
      <label for={id} class="mb-1.5 block text-[13px] font-medium text-secondary">
        {label}
      </label>
      <input id={id} type="date" class="field h-10 bg-surface" value={value} min={min} max={max} onInput={(e) => onChange(e.currentTarget.value)} />
    </div>
  );
}

/** Removable chips for the applied filters, under the toolbar. */
export function FilterChips({ filter, onRemove, onClear }: { filter: TaskFilter; onRemove: (k: PopoverKey) => void; onClear: () => void }) {
  const s = state.value;
  const chips = filterChips(filter, {
    category: (cid) => s.categories.find((c) => c.id === cid)?.name,
    member: (mid) => s.members.find((m) => m.id === mid)?.name,
  });
  if (!chips.length) return null;
  return (
    <div class="-mt-2 mb-5 flex flex-wrap items-center gap-2">
      <ul class="flex flex-wrap gap-2" aria-label="Active filters">
        {chips.map((c) => (
          <li key={c.key}>
            <button
              type="button"
              aria-label={`Remove filter ${c.label}`}
              onClick={() => onRemove(c.key)}
              class="inline-flex h-7 items-center gap-1.5 rounded-full border border-accent/30 bg-accent-soft pr-2 pl-3 text-xs font-medium text-accent transition-colors hover:border-accent/60"
            >
              {c.label}
              <Icon name="x" size={12} />
            </button>
          </li>
        ))}
      </ul>
      {chips.length > 1 && (
        <button type="button" class="h-7 rounded-[6px] px-2 text-xs font-medium text-secondary hover:text-ink" onClick={onClear}>
          Clear all
        </button>
      )}
    </div>
  );
}
