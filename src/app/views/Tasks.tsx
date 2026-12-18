import { useEffect, useState } from 'preact/hooks';
import { SelectField } from '../components/TaskEditor';
import { TaskCard, TaskFlags } from '../components/TaskItems';
import { addDays, formatDueShort, startOfDay } from '../lib/dates';
import { bulkUpdate, categoriesById, completeTask, deleteTasks, duplicateTask, liveTasks, membersById, moveTask, rescheduleTo, setStatus, state, tasksById } from '../lib/store';
import { DEFAULT_DIR, type SortDir, sortTable, TABLE_SORT_KEYS, type TableSortKey } from '../lib/task-table';
import { blockers, EMPTY_FILTER, isDone, isDueToday, isOverdue, matchesFilter, sortTasks, type TaskFilter } from '../lib/tasks';
import type { Priority, Status, Task } from '../lib/types';
import { PRIORITIES, PRIORITY_LABEL, SELF_ID, STATUSES, STATUS_LABEL } from '../lib/types';
import { getParam, openQuickAdd, openTask, setParams } from '../lib/ui-state';
import { Icon } from '../ui/icons';
import { Button, CompleteToggle, categoryColorVar, EmptyState, IconButton, MenuItem, MenuLabel, MenuSeparator, Popover, Segmented, useMedia } from '../ui/primitives';

type View = 'list' | 'kanban';

/** The Tasks page shows every status by default; "open" is still available from the status menu. */
const DEFAULT_FILTER: TaskFilter = { ...EMPTY_FILTER, status: 'any' };

const STATUS_FILTER_LABEL: Record<TaskFilter['status'], string> = {
  any: 'All statuses',
  open: 'Open',
  todo: 'To do',
  in_progress: 'In progress',
  done: 'Done',
};

/** Sentence-case labels used by the status pill. */
const PILL_LABEL: Record<Status, string> = { todo: 'To do', in_progress: 'In progress', done: 'Done' };
const PILL_STYLE: Record<Status, string> = {
  todo: 'bg-status-todo-bg text-status-todo-text',
  in_progress: 'bg-status-in-progress-bg text-status-in-progress-text',
  done: 'bg-status-done-bg text-status-done-text',
};
const PRIORITY_TEXT: Record<Priority, string> = {
  urgent: 'text-danger',
  high: 'text-priority-high',
  medium: 'text-priority-medium',
  low: 'text-secondary',
};
const SORT_LABEL: Record<TableSortKey, string> = {
  title: 'Task',
  status: 'Status',
  priority: 'Priority',
  due: 'Due date',
  category: 'Category',
  assignee: 'Assignee',
  created: 'Newest',
  updated: 'Recently updated',
};
/** Toolbar buttons are wider than default buttons, with centred labels. */
const TOOL_BTN = 'px-6 font-semibold';
const arrow = (dir: SortDir) => (dir === 'asc' ? '↑' : '↓');

function readFilter(): TaskFilter {
  return {
    q: getParam('q'),
    status: (getParam('status', DEFAULT_FILTER.status) as TaskFilter['status']) || DEFAULT_FILTER.status,
    priority: (getParam('priority', 'any') as TaskFilter['priority']) || 'any',
    category: getParam('category', 'any') || 'any',
    assignee: getParam('assignee', 'any') || 'any',
    due: (getParam('due', 'any') as TaskFilter['due']) || 'any',
  };
}

function readSort(): { key: TableSortKey; dir: SortDir } {
  const raw = getParam('sort', 'due') as TableSortKey;
  const key = TABLE_SORT_KEYS.includes(raw) ? raw : 'due';
  const dir = getParam('dir', DEFAULT_DIR[key]) === 'desc' ? 'desc' : 'asc';
  return { key, dir };
}

const assigneeLabel = (id: string) => (id === SELF_ID ? 'Me' : (membersById.value.get(id)?.name ?? 'Unassigned'));

export function Tasks({ onOpenFilters }: { onOpenFilters?: () => void } = {}) {
  const s = state.value;
  const [view, setViewState] = useState<View>(getParam('view') === 'kanban' ? 'kanban' : 'list');
  const [filter, setFilterState] = useState<TaskFilter>(readFilter);
  const [query, setQuery] = useState(filter.q);
  const [sort, setSortState] = useState(readSort);
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // Interim home for the detailed filters until the Filters popover lands; `onOpenFilters` overrides it.
  const [filtersOpen, setFiltersOpen] = useState(false);

  const setView = (v: View) => {
    setViewState(v);
    setParams({ view: v === 'list' ? null : v });
    setSelected(new Set());
    setSelectMode(false);
  };
  const setFilter = (patch: Partial<TaskFilter>) => {
    setFilterState((prev) => {
      const next = { ...prev, ...patch };
      setParams({
        q: next.q || null,
        status: next.status === DEFAULT_FILTER.status ? null : next.status,
        priority: next.priority === 'any' ? null : next.priority,
        category: next.category === 'any' ? null : next.category,
        assignee: next.assignee === 'any' ? null : next.assignee,
        due: next.due === 'any' ? null : next.due,
      });
      return next;
    });
    setSelected(new Set());
  };
  const clearFilters = () => {
    setQuery('');
    setFilter(DEFAULT_FILTER);
  };
  const setSort = (key: TableSortKey, dir: SortDir) => {
    setSortState({ key, dir });
    setParams({ sort: key === 'due' ? null : key, dir: dir === DEFAULT_DIR[key] ? null : dir });
  };
  /** Header click: a new column starts in its natural direction, the active column flips. */
  const sortBy = (key: TableSortKey) => setSort(key, sort.key === key ? (sort.dir === 'asc' ? 'desc' : 'asc') : DEFAULT_DIR[key]);

  // Search filters live, debounced so typing stays smooth on long lists.
  useEffect(() => {
    if (query === filter.q) return;
    const id = setTimeout(() => setFilter({ q: query }), 180);
    return () => clearTimeout(id);
  }, [query]);

  const tasks = liveTasks.value;
  const doneCount = tasks.filter(isDone).length;
  const openCount = tasks.length - doneCount;
  const extraFilters = (['priority', 'category', 'assignee', 'due'] as const).filter((k) => filter[k] !== DEFAULT_FILTER[k]).length;
  const filtered = extraFilters > 0 || filter.q !== '' || filter.status !== DEFAULT_FILTER.status;

  const rows = sortTable(
    tasks.filter((t) => matchesFilter(t, filter)),
    sort.key,
    sort.dir,
    { categoryName: (id) => categoriesById.value.get(id)?.name, assigneeName: assigneeLabel },
  );

  return (
    <div class="pb-8">
      <div class="mb-6 flex flex-wrap items-center justify-between gap-4 pt-4">
        <div class="flex flex-wrap items-baseline gap-x-5 gap-y-1">
          <h1 class="text-[31px] leading-tight font-bold tracking-[-0.035em]">Tasks</h1>
          <p class="text-sm text-secondary tabular-nums">
            {openCount} open <span class="mx-1.5">·</span> {doneCount} done
          </p>
        </div>
        <Segmented
          label="View"
          value={view}
          onChange={setView}
          className="h-[42px] p-[3px]"
          optionClassName="h-[34px] w-[90px] justify-center px-0 text-sm"
          options={[
            { value: 'list', label: 'List' },
            { value: 'kanban', label: 'Kanban' },
          ]}
        />
      </div>

      {/* Toolbar */}
      <div class="mb-[22px] flex flex-wrap items-center gap-3">
        <div class="relative w-full sm:w-[354px]">
          <label for="task-search" class="sr-only">
            Find tasks
          </label>
          <input
            id="task-search"
            type="search"
            autocomplete="off"
            class="field h-10 px-3.5"
            placeholder="Find by title, ID or subtask…"
            value={query}
            onInput={(e) => setQuery(e.currentTarget.value)}
          />
        </div>
        <Popover
          label="Filter by status"
          align="start"
          width={200}
          trigger={(p) => (
            <Button {...p} class={TOOL_BTN} disabled={view === 'kanban'} aria-label={`Status: ${STATUS_FILTER_LABEL[filter.status]}`}>
              {STATUS_FILTER_LABEL[filter.status]}
              <Icon name="chevronDown" size={14} class="text-secondary" />
            </Button>
          )}
        >
          {(close) =>
            (['any', 'open', ...STATUSES] as TaskFilter['status'][]).map((v) => (
              <MenuItem
                key={v}
                checked={filter.status === v}
                onSelect={() => {
                  close();
                  setFilter({ status: v });
                }}
              >
                {STATUS_FILTER_LABEL[v]}
              </MenuItem>
            ))
          }
        </Popover>
        <Button class={TOOL_BTN} aria-expanded={onOpenFilters ? undefined : filtersOpen} onClick={onOpenFilters ?? (() => setFiltersOpen((o) => !o))}>
          Filters
          {extraFilters > 0 ? (
            <span class="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-accent-soft px-1.5 text-xs font-semibold text-accent tabular-nums">
              {extraFilters}
              <span class="sr-only"> active</span>
            </span>
          ) : (
            <Icon name="plus" size={14} class="text-secondary" />
          )}
        </Button>
        {view === 'list' && (
          <Button
            class={TOOL_BTN}
            aria-label={`Sort by ${SORT_LABEL[sort.key].toLowerCase()}, ${sort.dir === 'asc' ? 'ascending' : 'descending'}. Toggle due date order`}
            onClick={() => setSort('due', sort.key === 'due' && sort.dir === 'asc' ? 'desc' : 'asc')}
          >
            {SORT_LABEL[sort.key]} <span aria-hidden="true">{arrow(sort.dir)}</span>
          </Button>
        )}
        {filtered && (
          <Button variant="ghost" onClick={clearFilters}>
            Clear filters
          </Button>
        )}
        {view === 'list' && (
          <Button
            class={`${TOOL_BTN} sm:ml-auto`}
            aria-pressed={selectMode}
            variant={selectMode ? 'ghost' : 'secondary'}
            onClick={() => {
              setSelectMode(!selectMode);
              setSelected(new Set());
            }}
          >
            {selectMode ? 'Cancel selection' : 'Select tasks'}
          </Button>
        )}
      </div>

      {filtersOpen && !onOpenFilters && (
        <fieldset class="mb-4 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
          <legend class="sr-only">More filters</legend>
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
            options={[{ value: 'any', label: 'Anyone' }, ...s.members.map((m) => ({ value: m.id, label: m.id === SELF_ID ? 'Me' : m.name }))]}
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
        </fieldset>
      )}

      {view === 'list' ? (
        <ListView
          tasks={rows}
          hasAny={tasks.length > 0}
          sort={sort}
          sortBy={sortBy}
          selectMode={selectMode}
          exitSelect={() => {
            setSelectMode(false);
            setSelected(new Set());
          }}
          selected={selected}
          setSelected={setSelected}
          clearFilters={clearFilters}
        />
      ) : (
        <KanbanView tasks={tasks.filter((t) => matchesFilter(t, { ...filter, status: 'any' }))} />
      )}
    </div>
  );
}

function FilterSelect(props: { label: string; value: string; options: { value: string; label: string }[]; onChange: (v: string) => void }) {
  return (
    <div class="sm:min-w-[150px] [&_label]:sr-only">
      <SelectField {...props} />
    </div>
  );
}

/* ---------------- List ---------------- */

interface ListProps {
  tasks: Task[];
  hasAny: boolean;
  sort: { key: TableSortKey; dir: SortDir };
  sortBy: (k: TableSortKey) => void;
  selectMode: boolean;
  exitSelect: () => void;
  selected: Set<string>;
  setSelected: (s: Set<string>) => void;
  clearFilters: () => void;
}

/** Interactive controls inside a row handle their own clicks; anywhere else opens (or selects) the task. */
const fromControl = (e: MouseEvent) => !!(e.target as HTMLElement).closest('button, a, input, select, label, [role="menu"]');

function ListView({ tasks, hasAny, sort, sortBy, selectMode, exitSelect, selected, setSelected, clearFilters }: ListProps) {
  const stacked = useMedia('(max-width: 767px)');
  const ids = [...selected].filter((id) => tasks.some((t) => t.id === id));
  const toggle = (id: string, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(id);
    else next.delete(id);
    setSelected(next);
  };
  const onRowClick = (t: Task) => (e: MouseEvent) => {
    if (fromControl(e)) return;
    if (selectMode) toggle(t.id, !selected.has(t.id));
    else openTask(t.id);
  };

  if (tasks.length === 0) {
    return (
      <div class="rounded-md border border-divider bg-elevated">
        {hasAny ? (
          <EmptyState
            icon="filter"
            title="No tasks match"
            body="Try a different search or status, or clear the filters to see everything."
            action={
              <Button icon="x" onClick={clearFilters}>
                Clear filters
              </Button>
            }
          />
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

  const bulk = selectMode && <BulkBar tasks={tasks} ids={ids} setSelected={setSelected} exit={exitSelect} />;

  if (stacked) {
    return (
      <div>
        {bulk && <div class="mb-3 overflow-hidden rounded-md border border-divider bg-elevated">{bulk}</div>}
        <ul class="space-y-2" aria-label="Tasks">
          {tasks.map((t) => (
            // biome-ignore lint/a11y/useKeyWithClickEvents: the title button and checkboxes give keyboard access; the card click is a pointer shortcut.
            <li key={t.id} class={`cursor-pointer rounded-md border p-4 transition-colors ${selected.has(t.id) ? 'border-accent/50 bg-accent-soft' : 'border-divider bg-elevated hover:bg-hover/50'}`} onClick={onRowClick(t)}>
              <div class="flex items-start gap-3">
                {selectMode && <SelectBox task={t} checked={selected.has(t.id)} onChange={(v) => toggle(t.id, v)} />}
                <span class="mt-0.5">
                  <RowCheck task={t} />
                </span>
                <TitleBlock task={t} />
                <div class="-mt-1.5 -mr-2">
                  <RowMenu task={t} />
                </div>
              </div>
              <div class="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 pl-8 text-sm">
                <StatusPill task={t} />
                <PriorityText priority={t.priority} />
                <DueText task={t} />
                <CategoryText task={t} />
                <span>{assigneeLabel(t.assigneeId)}</span>
              </div>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  const header = (key: TableSortKey, label: string, cls = '') => {
    const active = sort.key === key;
    return (
      <th scope="col" aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'} class={`px-3 font-medium ${cls}`}>
        <button type="button" class="inline-flex items-center gap-1 rounded-sm py-1 transition-colors hover:text-ink" onClick={() => sortBy(key)}>
          {label}
          {active && <span aria-hidden="true">{arrow(sort.dir)}</span>}
        </button>
      </th>
    );
  };

  return (
    <div class="overflow-hidden rounded-md border border-divider bg-elevated">
      {bulk}
      <table class="w-full table-fixed border-collapse text-left text-sm">
        <caption class="sr-only">
          Tasks, sorted by {SORT_LABEL[sort.key].toLowerCase()}, {sort.dir === 'asc' ? 'ascending' : 'descending'}
        </caption>
        <thead>
          <tr class="h-[46px] border-b border-divider text-[13px] text-secondary">
            {selectMode && (
              <th scope="col" class="w-12 pl-5">
                <span class="sr-only">Select</span>
              </th>
            )}
            {header('title', 'Task', selectMode ? 'pl-[44px]' : 'pl-[52px]')}
            {header('status', 'Status', 'w-[148px]')}
            {header('priority', 'Priority', 'w-[104px]')}
            {header('due', 'Due', 'w-[148px]')}
            {header('category', 'Category', 'w-[120px] max-[960px]:hidden')}
            {header('assignee', 'Assignee', 'w-[112px] max-[1100px]:hidden')}
            <th scope="col" class="w-[60px]">
              <span class="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {tasks.map((t) => (
            <tr
              key={t.id}
              class={`h-[65px] cursor-pointer border-b border-divider transition-colors last:border-b-0 ${selected.has(t.id) ? 'bg-accent-soft' : 'hover:bg-hover/50'}`}
              onClick={onRowClick(t)}
            >
              {selectMode && (
                <td class="pl-5">
                  <SelectBox task={t} checked={selected.has(t.id)} onChange={(v) => toggle(t.id, v)} />
                </td>
              )}
              <td class={selectMode ? 'pr-3 pl-3' : 'pr-3 pl-5'}>
                <div class="flex items-center gap-3">
                  <RowCheck task={t} />
                  <TitleBlock task={t} />
                </div>
              </td>
              <td class="px-3">
                <StatusPill task={t} />
              </td>
              <td class="px-3">
                <PriorityText priority={t.priority} />
              </td>
              <td class="px-3">
                <DueText task={t} />
              </td>
              <td class="truncate px-3 max-[960px]:hidden">
                <CategoryText task={t} />
              </td>
              <td class="truncate px-3 max-[1100px]:hidden">{assigneeLabel(t.assigneeId)}</td>
              <td class="pr-3 text-right">
                <RowMenu task={t} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function RowCheck({ task }: { task: Task }) {
  const blocked = blockers(task, tasksById.value).length > 0;
  return <CompleteToggle task={task} blocked={blocked} neutral onToggle={() => completeTask(task.id)} />;
}

function SelectBox({ task, checked, onChange }: { task: Task; checked: boolean; onChange: (v: boolean) => void }) {
  return <input type="checkbox" class="size-4 accent-[var(--brand)]" checked={checked} aria-label={`Select “${task.title}”`} onChange={(e) => onChange(e.currentTarget.checked)} />;
}

function TitleBlock({ task }: { task: Task }) {
  const done = isDone(task);
  return (
    <div class="min-w-0 flex-1">
      <button
        type="button"
        class={`block max-w-full truncate text-left text-[15px] leading-5 font-semibold transition-colors hover:text-accent ${done ? 'text-mute line-through' : ''}`}
        onClick={() => openTask(task.id)}
      >
        {task.title}
      </button>
      <div class="mt-1 flex min-w-0 items-center gap-x-2.5 overflow-hidden">
        <span class="text-xs text-secondary tabular-nums">TM-{task.seq}</span>
        <TaskFlags task={task} />
      </div>
    </div>
  );
}

function StatusPill({ task }: { task: Task }) {
  return (
    <Popover
      label={`Change status of “${task.title}”`}
      align="start"
      width={180}
      trigger={(p) => (
        <button
          type="button"
          {...p}
          aria-label={`Status: ${PILL_LABEL[task.status]}. Change status of “${task.title}”`}
          class={`inline-flex h-[30px] w-[114px] items-center justify-center gap-1.5 rounded-[6px] px-2.5 text-[13px] font-semibold whitespace-nowrap transition-[filter] hover:brightness-110 ${PILL_STYLE[task.status]}`}
        >
          {PILL_LABEL[task.status]}
          <Icon name="chevronDown" size={11} />
        </button>
      )}
    >
      {(close) =>
        STATUSES.map((st) => (
          <MenuItem
            key={st}
            checked={task.status === st}
            onSelect={() => {
              close();
              setStatus(task.id, st);
            }}
          >
            {PILL_LABEL[st]}
          </MenuItem>
        ))
      }
    </Popover>
  );
}

function PriorityText({ priority }: { priority: Priority }) {
  return (
    <span class={PRIORITY_TEXT[priority]}>
      {PRIORITY_LABEL[priority]}
      <span class="sr-only"> priority</span>
    </span>
  );
}

function DueText({ task }: { task: Task }) {
  if (task.dueAt == null)
    return (
      <span class="text-mute">
        <span aria-hidden="true">—</span>
        <span class="sr-only">No due date</span>
      </span>
    );
  const overdue = isOverdue(task);
  const tone = overdue ? 'text-priority-high' : isDueToday(task) ? 'text-ink' : 'text-secondary';
  return (
    <span class={`whitespace-nowrap tabular-nums ${tone}`}>
      {formatDueShort(task.dueAt, task.allDay)}
      {overdue && <span class="sr-only"> (overdue)</span>}
    </span>
  );
}

function CategoryText({ task }: { task: Task }) {
  const cat = task.categoryId ? categoriesById.value.get(task.categoryId) : null;
  if (!cat)
    return (
      <span class="text-mute">
        <span aria-hidden="true">—</span>
        <span class="sr-only">No category</span>
      </span>
    );
  return (
    <span style={{ color: categoryColorVar(cat) }}>
      {cat.name}
    </span>
  );
}

function RowMenu({ task }: { task: Task }) {
  return (
    <Popover
      label={`Actions for “${task.title}”`}
      width={200}
      trigger={(p) => <IconButton icon="more" size="sm" label={`Actions for “${task.title}”`} {...p} />}
    >
      {(close) => (
        <>
          <MenuItem icon="arrowRight" onSelect={() => { close(); openTask(task.id); }}>
            Edit
          </MenuItem>
          <MenuItem icon="plus" onSelect={() => { close(); duplicateTask(task.id); }}>
            Duplicate
          </MenuItem>
          <MenuSeparator />
          <MenuLabel>Move to</MenuLabel>
          {STATUSES.map((st) => (
            <MenuItem key={st} checked={task.status === st} onSelect={() => { close(); setStatus(task.id, st); }}>
              {PILL_LABEL[st]}
            </MenuItem>
          ))}
          <MenuSeparator />
          <MenuItem icon="trash" danger onSelect={() => { close(); deleteTasks([task.id]); }}>
            Delete
          </MenuItem>
        </>
      )}
    </Popover>
  );
}

function BulkBar({ tasks, ids, setSelected, exit }: { tasks: Task[]; ids: string[]; setSelected: (s: Set<string>) => void; exit: () => void }) {
  const s = state.value;
  const today = startOfDay(Date.now()).getTime();
  const all = tasks.length > 0 && ids.length === tasks.length;
  const none = ids.length === 0;
  const clear = () => setSelected(new Set());
  const n = `${ids.length} task${ids.length === 1 ? '' : 's'}`;
  return (
    <div class="flex min-h-[52px] flex-wrap items-center gap-2 border-b border-divider bg-accent-soft/60 px-5 py-2" role="toolbar" aria-label="Bulk actions">
      <input
        type="checkbox"
        class="size-4 accent-[var(--brand)]"
        aria-label={all ? 'Deselect all tasks' : 'Select all tasks'}
        checked={all}
        ref={(el) => {
          if (el) el.indeterminate = !none && !all;
        }}
        onChange={(e) => setSelected(e.currentTarget.checked ? new Set(tasks.map((t) => t.id)) : new Set())}
      />
      <span class="mr-2 text-sm font-medium tabular-nums" aria-live="polite">
        {ids.length} selected
      </span>
      <Button size="sm" icon="check" disabled={none} onClick={() => { bulkUpdate(ids, { status: 'done' }, `Completed ${n}`); clear(); }}>
        Complete
      </Button>
      <BulkMenu disabled={none} label="Status" options={STATUSES.map((x) => ({ value: x, label: STATUS_LABEL[x] }))} onPick={(v) => { bulkUpdate(ids, { status: v as Status }, `Updated ${n}`); clear(); }} />
      <BulkMenu disabled={none} label="Priority" options={PRIORITIES.map((p) => ({ value: p, label: PRIORITY_LABEL[p] }))} onPick={(v) => { bulkUpdate(ids, { priority: v as Priority }, `Updated ${n}`); clear(); }} />
      <BulkMenu disabled={none} label="Category" options={[{ value: '', label: 'Uncategorised' }, ...s.categories.map((c) => ({ value: c.id, label: c.name }))]} onPick={(v) => { bulkUpdate(ids, { categoryId: v || null }, `Updated ${n}`); clear(); }} />
      <BulkMenu disabled={none} label="Assignee" options={s.members.map((m) => ({ value: m.id, label: m.id === SELF_ID ? 'Me' : m.name }))} onPick={(v) => { bulkUpdate(ids, { assigneeId: v }, `Reassigned ${n}`); clear(); }} />
      <BulkMenu
        disabled={none}
        label="Reschedule"
        options={[
          { value: '0', label: 'Today' },
          { value: '1', label: 'Tomorrow' },
          { value: '7', label: 'Next week' },
        ]}
        onPick={(v) => {
          rescheduleTo(ids, addDays(today, Number(v)).getTime(), `Rescheduled ${n}`);
          clear();
        }}
      />
      <Button size="sm" variant="ghost" icon="trash" disabled={none} class="text-danger hover:text-danger" onClick={() => { deleteTasks(ids); clear(); }}>
        Delete
      </Button>
      <Button size="sm" variant="ghost" class="ml-auto" onClick={exit}>
        Done
      </Button>
    </div>
  );
}

function BulkMenu({ label, options, onPick, disabled }: { label: string; options: { value: string; label: string }[]; onPick: (v: string) => void; disabled?: boolean }) {
  return (
    <Popover
      label={`Set ${label.toLowerCase()}`}
      align="start"
      width={200}
      trigger={(p) => (
        <Button size="sm" disabled={disabled} {...p}>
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
