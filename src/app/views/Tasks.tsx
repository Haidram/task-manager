import { useState } from 'preact/hooks';
import { SelectField } from '../components/TaskEditor';
import { TaskCard, TaskRow } from '../components/TaskItems';
import { addDays, startOfDay } from '../lib/dates';
import { bulkUpdate, deleteTasks, liveTasks, moveTask, rescheduleTo, state } from '../lib/store';
import { EMPTY_FILTER, isDone, matchesFilter, type SortKey, sortTasks, type TaskFilter } from '../lib/tasks';
import type { Status } from '../lib/types';
import { PRIORITIES, PRIORITY_LABEL, STATUSES, STATUS_LABEL } from '../lib/types';
import { getParam, newTask, openQuickAdd, setParams } from '../lib/ui-state';
import { Icon } from '../ui/icons';
import { Button, EmptyState, MenuItem, Popover, Segmented } from '../ui/primitives';

type View = 'list' | 'kanban';

function readFilter(): TaskFilter {
  return {
    q: getParam('q'),
    status: (getParam('status', EMPTY_FILTER.status) as TaskFilter['status']) || 'open',
    priority: (getParam('priority', 'any') as TaskFilter['priority']) || 'any',
    category: getParam('category', 'any') || 'any',
    assignee: getParam('assignee', 'any') || 'any',
    due: (getParam('due', 'any') as TaskFilter['due']) || 'any',
  };
}

export function Tasks() {
  const s = state.value;
  const [view, setViewState] = useState<View>(getParam('view') === 'kanban' ? 'kanban' : 'list');
  const [filter, setFilterState] = useState<TaskFilter>(readFilter);
  const [sort, setSortState] = useState<SortKey>((getParam('sort', 'due') as SortKey) || 'due');
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const setView = (v: View) => {
    setViewState(v);
    setParams({ view: v === 'list' ? null : v });
    setSelected(new Set());
  };
  const setFilter = (patch: Partial<TaskFilter>) => {
    const next = { ...filter, ...patch };
    setFilterState(next);
    setParams({
      q: next.q || null,
      status: next.status === 'open' ? null : next.status,
      priority: next.priority === 'any' ? null : next.priority,
      category: next.category === 'any' ? null : next.category,
      assignee: next.assignee === 'any' ? null : next.assignee,
      due: next.due === 'any' ? null : next.due,
    });
    setSelected(new Set());
  };
  const setSort = (k: SortKey) => {
    setSortState(k);
    setParams({ sort: k === 'due' ? null : k });
  };

  const active = Object.entries(filter).filter(([k, v]) => v !== (EMPTY_FILTER as unknown as Record<string, string>)[k]).length;
  const tasks = liveTasks.value;

  return (
    <div>
      <div class="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 class="text-2xl font-semibold tracking-[-0.04em] sm:text-[28px]">Tasks</h1>
          <p class="mt-1 text-sm text-secondary">Everything you and your team are working on.</p>
        </div>
        <div class="flex items-center gap-2">
          <Segmented
            label="View"
            value={view}
            onChange={setView}
            options={[
              { value: 'list', label: 'List', icon: 'list' },
              { value: 'kanban', label: 'Kanban', icon: 'kanban' },
            ]}
          />
          <Button variant="primary" icon="plus" onClick={() => newTask()}>
            New Task
          </Button>
        </div>
      </div>

      {/* Filters */}
      <div class="mb-4 flex flex-wrap items-end gap-2">
        <div class="relative min-w-[200px] flex-1 sm:max-w-xs">
          <label for="task-search" class="sr-only">
            Filter tasks
          </label>
          <Icon name="search" size={15} class="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-mute" />
          <input id="task-search" type="search" class="field pl-8" placeholder="Filter by title, ID or subtask…" value={filter.q} onInput={(e) => setFilter({ q: e.currentTarget.value })} />
        </div>
        <FilterSelect
          label="Status"
          value={filter.status}
          disabled={view === 'kanban'}
          onChange={(v) => setFilter({ status: v as TaskFilter['status'] })}
          options={[
            { value: 'open', label: 'Open' },
            { value: 'any', label: 'All statuses' },
            ...STATUSES.map((x) => ({ value: x, label: STATUS_LABEL[x] })),
          ]}
        />
        <FilterSelect
          label="Priority"
          value={filter.priority}
          onChange={(v) => setFilter({ priority: v as TaskFilter['priority'] })}
          options={[{ value: 'any', label: 'Any priority' }, ...PRIORITIES.map((p) => ({ value: p, label: PRIORITY_LABEL[p] }))]}
        />
        <FilterSelect
          label="Category"
          value={filter.category}
          onChange={(v) => setFilter({ category: v })}
          options={[{ value: 'any', label: 'All categories' }, { value: 'none', label: 'Uncategorised' }, ...s.categories.map((c) => ({ value: c.id, label: c.name }))]}
        />
        <FilterSelect
          label="Assignee"
          value={filter.assignee}
          onChange={(v) => setFilter({ assignee: v })}
          options={[{ value: 'any', label: 'Anyone' }, ...s.members.map((m) => ({ value: m.id, label: m.id === 'me' ? 'Me' : m.name }))]}
        />
        <FilterSelect
          label="Due"
          value={filter.due}
          onChange={(v) => setFilter({ due: v as TaskFilter['due'] })}
          options={[
            { value: 'any', label: 'Any date' },
            { value: 'overdue', label: 'Overdue' },
            { value: 'today', label: 'Due today' },
            { value: 'week', label: 'Next 7 days' },
            { value: 'none', label: 'No date' },
          ]}
        />
        {view === 'list' && (
          <FilterSelect
            label="Sort"
            value={sort}
            onChange={(v) => setSort(v as SortKey)}
            options={[
              { value: 'due', label: 'Sort: Due date' },
              { value: 'priority', label: 'Sort: Priority' },
              { value: 'created', label: 'Sort: Newest' },
              { value: 'updated', label: 'Sort: Recently updated' },
              { value: 'title', label: 'Sort: Title' },
            ]}
          />
        )}
        {active > 0 && (
          <Button variant="ghost" size="sm" icon="x" class="h-9" onClick={() => setFilter(EMPTY_FILTER)}>
            Clear Filters
          </Button>
        )}
      </div>

      {view === 'list' ? (
        <ListView tasks={sortTasks(tasks.filter((t) => matchesFilter(t, filter)), sort)} selected={selected} setSelected={setSelected} filtered={active > 0} />
      ) : (
        <KanbanView tasks={tasks.filter((t) => matchesFilter(t, { ...filter, status: 'any' }))} />
      )}
    </div>
  );
}

function FilterSelect(props: { label: string; value: string; options: { value: string; label: string }[]; onChange: (v: string) => void; disabled?: boolean }) {
  return (
    <div class="w-[calc(50%-4px)] sm:w-auto sm:min-w-[140px] [&_label]:sr-only">
      <SelectField {...props} />
    </div>
  );
}

/* ---------------- List ---------------- */

function ListView({
  tasks,
  selected,
  setSelected,
  filtered,
}: {
  tasks: ReturnType<typeof sortTasks>;
  selected: Set<string>;
  setSelected: (s: Set<string>) => void;
  filtered: boolean;
}) {
  const s = state.value;
  const ids = [...selected].filter((id) => tasks.some((t) => t.id === id));
  const allSelected = tasks.length > 0 && ids.length === tasks.length;
  const today = startOfDay(Date.now()).getTime();
  const done = () => setSelected(new Set());

  if (tasks.length === 0) {
    return (
      <div class="rounded-md border border-divider">
        {filtered ? (
          <EmptyState icon="filter" title="No tasks match these filters" body="Try a different filter or clear them to see everything." />
        ) : (
          <EmptyState
            icon="tasks"
            title="No tasks yet"
            body="Capture your first task. Natural language like “Call Sam friday 2pm” works."
            action={
              <Button variant="primary" icon="plus" onClick={() => openQuickAdd()}>
                Add Task
              </Button>
            }
          />
        )}
      </div>
    );
  }

  return (
    <div class="@container rounded-md border border-divider">
      {/* Header / bulk bar */}
      <div class={`sticky top-14 z-20 flex min-h-11 flex-wrap items-center gap-2 rounded-t-md border-b border-divider px-3 py-1.5 sm:px-4 ${ids.length ? 'bg-accent-soft' : 'bg-panel'}`}>
        <input
          type="checkbox"
          class="size-4 accent-[var(--ink)]"
          aria-label={allSelected ? 'Deselect all' : 'Select all'}
          checked={allSelected}
          ref={(el) => {
            if (el) el.indeterminate = ids.length > 0 && !allSelected;
          }}
          onChange={(e) => setSelected(e.currentTarget.checked ? new Set(tasks.map((t) => t.id)) : new Set())}
        />
        {ids.length === 0 ? (
          <>
            <span class="text-xs text-secondary tabular-nums">
              {tasks.length} task{tasks.length === 1 ? '' : 's'}
            </span>
            <span class="ml-auto hidden grid-cols-[96px_160px_130px_28px_32px] gap-x-3 pr-5 text-xs text-mute @3xl:grid">
              <span>Priority</span>
              <span>Due</span>
              <span>Category</span>
              <span class="sr-only">Assignee</span>
              <span />
            </span>
          </>
        ) : (
          <div class="flex flex-1 flex-wrap items-center gap-1.5" role="toolbar" aria-label="Bulk actions">
            <span class="mr-1 text-sm font-medium tabular-nums">{ids.length} selected</span>
            <BulkMenu label="Status" options={STATUSES.map((x) => ({ value: x, label: STATUS_LABEL[x] }))} onPick={(v) => { bulkUpdate(ids, { status: v as Status }, `Updated ${ids.length} tasks`); done(); }} />
            <BulkMenu label="Priority" options={PRIORITIES.map((p) => ({ value: p, label: PRIORITY_LABEL[p] }))} onPick={(v) => { bulkUpdate(ids, { priority: v as never }, `Updated ${ids.length} tasks`); done(); }} />
            <BulkMenu label="Category" options={[{ value: '', label: 'Uncategorised' }, ...s.categories.map((c) => ({ value: c.id, label: c.name }))]} onPick={(v) => { bulkUpdate(ids, { categoryId: v || null }, `Updated ${ids.length} tasks`); done(); }} />
            <BulkMenu label="Assignee" options={s.members.map((m) => ({ value: m.id, label: m.name }))} onPick={(v) => { bulkUpdate(ids, { assigneeId: v }, `Reassigned ${ids.length} tasks`); done(); }} />
            <BulkMenu
              label="Reschedule"
              options={[
                { value: '0', label: 'Today' },
                { value: '1', label: 'Tomorrow' },
                { value: '7', label: 'Next week' },
              ]}
              onPick={(v) => {
                rescheduleTo(ids, addDays(today, Number(v)).getTime(), `Rescheduled ${ids.length} tasks`);
                done();
              }}
            />
            <Button size="sm" variant="ghost" icon="trash" class="text-danger hover:text-danger" onClick={() => { deleteTasks(ids); done(); }}>
              Delete
            </Button>
            <Button size="sm" variant="ghost" class="ml-auto" onClick={done}>
              Cancel
            </Button>
          </div>
        )}
      </div>
      <ul>
        {tasks.map((t) => (
          <TaskRow
            key={t.id}
            task={t}
            showSelect
            selected={selected.has(t.id)}
            onSelectChange={(v) => {
              const next = new Set(selected);
              if (v) next.add(t.id);
              else next.delete(t.id);
              setSelected(next);
            }}
          />
        ))}
      </ul>
    </div>
  );
}

function BulkMenu({ label, options, onPick }: { label: string; options: { value: string; label: string }[]; onPick: (v: string) => void }) {
  return (
    <Popover
      label={`Set ${label.toLowerCase()}`}
      align="start"
      width={200}
      trigger={(p) => (
        <Button size="sm" {...p}>
          {label}
          <Icon name="chevronDown" size={13} />
        </Button>
      )}
    >
      {(close) =>
        options.map((o) => (
          <MenuItem
            key={o.value}
            onSelect={() => {
              close();
              onPick(o.value);
            }}
          >
            {o.label}
          </MenuItem>
        ))
      }
    </Popover>
  );
}

/* ---------------- Kanban ---------------- */

const DONE_LIMIT = 25;

function KanbanView({ tasks }: { tasks: ReturnType<typeof sortTasks> }) {
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<{ status: Status; beforeId: string | null } | null>(null);

  const drop = (status: Status) => {
    if (dragId) moveTask(dragId, status, over?.beforeId ?? null);
    setDragId(null);
    setOver(null);
  };

  return (
    <div class="-mx-4 flex snap-x snap-mandatory gap-4 overflow-x-auto px-4 pb-4 sm:mx-0 sm:px-0 md:grid md:snap-none md:grid-cols-3 md:overflow-visible">
      {STATUSES.map((status) => {
        let col = sortTasks(
          tasks.filter((t) => t.status === status),
          'manual',
        );
        let hidden = 0;
        if (status === 'done') {
          const sorted = [...col].sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0));
          hidden = Math.max(0, sorted.length - DONE_LIMIT);
          col = sorted.slice(0, DONE_LIMIT);
        }
        const isOver = over?.status === status;
        return (
          <section
            key={status}
            aria-labelledby={`col-${status}`}
            class={`flex w-[85vw] max-w-sm shrink-0 snap-start flex-col rounded-md border bg-panel transition-colors md:w-auto md:max-w-none ${isOver ? 'border-ink/40' : 'border-divider'}`}
            onDragOver={(e) => {
              if (!dragId) return;
              e.preventDefault();
              if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
              if (!isOver) setOver({ status, beforeId: null });
            }}
            onDrop={(e) => {
              e.preventDefault();
              drop(status);
            }}
          >
            <header class="flex items-center justify-between px-3 py-2.5">
              <h2 id={`col-${status}`} class="flex items-center gap-2 text-sm font-semibold">
                {STATUS_LABEL[status]}
                <span class="rounded-full bg-hover px-1.5 text-xs font-medium tabular-nums text-secondary">{col.length + hidden}</span>
              </h2>
              {status !== 'done' && (
                <button
                  type="button"
                  aria-label={`Add task to ${STATUS_LABEL[status]}`}
                  class="inline-flex size-7 items-center justify-center rounded-sm text-secondary hover:bg-hover hover:text-ink"
                  onClick={() => openQuickAdd('', { status })}
                >
                  <Icon name="plus" size={15} />
                </button>
              )}
            </header>
            <ul class="flex min-h-32 flex-1 flex-col gap-2 px-2 pb-2">
              {col.map((t) => (
                <li
                  key={t.id}
                  draggable
                  aria-roledescription="Draggable task. Use the actions menu to move with the keyboard."
                  class={`relative cursor-grab active:cursor-grabbing ${dragId === t.id ? '' : ''}`}
                  onDragStart={(e) => {
                    setDragId(t.id);
                    e.dataTransfer?.setData('text/plain', t.id);
                    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
                  }}
                  onDragEnd={() => {
                    setDragId(null);
                    setOver(null);
                  }}
                  onDragOver={(e) => {
                    if (!dragId) return;
                    e.preventDefault();
                    e.stopPropagation();
                    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                    const after = e.clientY > r.top + r.height / 2;
                    const idx = col.findIndex((x) => x.id === t.id);
                    const beforeId = after ? (col[idx + 1]?.id ?? null) : t.id;
                    if (over?.status !== status || over.beforeId !== beforeId) setOver({ status, beforeId });
                  }}
                >
                  {isOver && over?.beforeId === t.id && dragId !== t.id && <div class="absolute -top-1.5 right-1 left-1 h-0.5 rounded-full bg-accent" />}
                  <TaskCard task={t} dragging={dragId === t.id} />
                </li>
              ))}
              {isOver && over?.beforeId === null && col.length > 0 && <li class="h-0.5 rounded-full bg-accent" aria-hidden="true" />}
              {col.length === 0 && (
                <li class={`flex flex-1 items-center justify-center rounded-md border border-dashed px-4 py-8 text-center text-sm ${isOver ? 'border-ink/40 text-ink' : 'border-divider text-mute'}`}>
                  {dragId ? `Drop here to move to ${STATUS_LABEL[status]}` : status === 'done' ? 'Completed tasks land here' : 'No tasks. Drag one here or press +'}
                </li>
              )}
              {hidden > 0 && (
                <li class="px-2 py-1 text-center text-xs text-mute">
                  <a href="/app/tasks?status=done&sort=updated" class="hover:text-ink hover:underline">
                    +{hidden} older completed tasks
                  </a>
                </li>
              )}
            </ul>
          </section>
        );
      })}
      <p class="sr-only">{tasks.filter(isDone).length} completed tasks.</p>
    </div>
  );
}
