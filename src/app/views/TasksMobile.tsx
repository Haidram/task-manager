import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { MobileActionBar } from '../components/MobileChrome';
import { assigneeLabel, CategoryText, DueText, PriorityText } from '../components/TaskCells';
import { TaskMenu } from '../components/TaskItems';
import { addDays, startOfDay } from '../lib/dates';
import { type BoardSortKey, boardColumns } from '../lib/kanban';
import { textFieldFocused, useBackDismiss, useSwipeToDismiss } from '../lib/mobile';
import { bulkUpdate, categoriesById, completeTask, deleteTasks, liveTasks, moveTask, rescheduleTo, state, tasksById, toast, truncate } from '../lib/store';
import { activeCount, DEFAULT_FILTER, DUE_LABEL, DUE_OPTIONS } from '../lib/task-filters';
import type { SortDir } from '../lib/task-table';
import { blockers, type DueFilter, isDone, matchesFilter, type TaskFilter } from '../lib/tasks';
import { PRIORITIES, PRIORITY_LABEL, type Priority, SELF_ID, type Status, STATUSES, type Task } from '../lib/types';
import { getParam, openQuickAdd, openTask, setParams } from '../lib/ui-state';
import { Icon } from '../ui/icons';
import { CompleteToggle, Dialog, MenuItem, MenuLabel, MenuSeparator, Popover, Segmented } from '../ui/primitives';

/*
 * Tasks on phones (< 640px): frame 10 (List), frame 11 (Kanban) and frame 12 (the filter sheet). The page above owns
 * the view, filter and sort, so both views and tablet/desktop share them (and the URL keeps them across reloads).
 */

type View = 'list' | 'kanban';

/** Status names on the phone: "Doing" fits three equal tabs at 320px. */
const STATUS_SHORT: Record<Status, string> = { todo: 'To do', in_progress: 'Doing', done: 'Done' };
const STATUS_OPTION: Record<TaskFilter['status'], string> = { any: 'All statuses', open: 'Open', todo: 'To do', in_progress: 'In progress', done: 'Done' };
/** The list heading names what the open part of the list holds. */
const LIST_HEADING: Record<TaskFilter['status'], string> = { any: 'Open', open: 'Open', todo: 'To do', in_progress: 'In progress', done: 'Completed' };
/** Completed tasks render in pages, so a long history doesn't make one huge list. */
const DONE_PAGE = 50;

/** Filters set from the sheet: the popover filters plus status and any search carried in the URL. */
export function mobileFilterCount(f: TaskFilter): number {
  return activeCount(f) + (f.status !== DEFAULT_FILTER.status ? 1 : 0) + (f.q ? 1 : 0);
}

export interface MobileTasksProps {
  view: View;
  setView: (v: View) => void;
  filter: TaskFilter;
  applyFilter: (f: TaskFilter) => void;
  sort: { key: BoardSortKey; dir: SortDir };
  sortLabel: string;
  sortAria: string;
  toggleSort: () => void;
  /** Tasks that pass the filter, in list order. */
  rows: Task[];
  /** Tasks that pass the filter (unsorted), for the board. */
  matching: Task[];
}

export function MobileTasks(p: MobileTasksProps) {
  const [filtersOpen, setFiltersOpen] = useState(false);
  const n = mobileFilterCount(p.filter);
  return (
    <div data-mobile-tasks data-view={p.view} class="pb-2">
      <h1 class="sr-only">Tasks</h1>
      <Segmented
        label="Task view"
        value={p.view}
        onChange={p.setView}
        className="flex h-[52px] w-full rounded-[14px] p-1"
        optionClassName="h-11 min-w-0 flex-1 justify-center rounded-[11px] px-0 text-[15px] font-semibold"
        options={[
          { value: 'list', label: 'List' },
          { value: 'kanban', label: 'Kanban' },
        ]}
      />
      <div class="mt-4 grid grid-cols-2 gap-2.5">
        <button
          type="button"
          aria-haspopup="dialog"
          class={`inline-flex h-11 min-w-0 items-center justify-center gap-1.5 rounded-[12px] border border-divider bg-elevated px-3 text-[15px] font-semibold hover:bg-hover ${n ? 'text-accent' : ''}`}
          onClick={() => setFiltersOpen(true)}
        >
          Filters
          {n > 0 ? (
            <span class="tabular-nums">
              <span aria-hidden="true">· </span>
              {n}
              <span class="sr-only"> active</span>
            </span>
          ) : (
            <Icon name="plus" size={15} />
          )}
        </button>
        <button
          type="button"
          aria-label={p.sortAria}
          class="inline-flex h-11 min-w-0 items-center justify-center gap-1.5 truncate rounded-[12px] border border-divider bg-elevated px-3 text-[15px] font-semibold hover:bg-hover"
          onClick={p.toggleSort}
        >
          {p.sortLabel}
        </button>
      </div>

      {p.view === 'list' ? <MobileList {...p} openFilters={() => setFiltersOpen(true)} /> : <MobileBoard {...p} />}

      <FilterSheet open={filtersOpen} filter={p.filter} onApply={p.applyFilter} onClose={() => setFiltersOpen(false)} />
    </div>
  );
}

/* ---------------- Frame 10: List ---------------- */

function MobileList({ rows, filter, applyFilter, openFilters }: MobileTasksProps & { openFilters: () => void }) {
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [showDone, setShowDone] = useState(getParam('completed') === '1');
  const [doneLimit, setDoneLimit] = useState(DONE_PAGE);
  const doneRef = useRef<HTMLElement>(null);
  const scrollDone = useRef(false);

  const open = rows.filter((t) => !isDone(t));
  // Most recently completed first.
  const done = rows.filter(isDone).sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0));
  const onlyDone = filter.status === 'done';
  const doneAllowed = filter.status === 'any' || onlyDone;
  const main = onlyDone ? done : open;
  const visible = selectMode ? (showDone && !onlyDone ? [...main, ...done] : main) : main;
  const ids = [...selected].filter((id) => visible.some((t) => t.id === id));

  const toggleDone = () => {
    const next = !showDone;
    setShowDone(next);
    setParams({ completed: next ? '1' : null });
    scrollDone.current = next;
  };
  useEffect(() => {
    if (!scrollDone.current || !doneRef.current) return;
    scrollDone.current = false;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    doneRef.current.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
  }, [showDone]);

  const exitSelect = () => {
    setSelectMode(false);
    setSelected(new Set());
  };
  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };

  const anyTasks = liveTasks.value.length > 0;
  const heading = LIST_HEADING[filter.status];

  return (
    <>
      <div class="mt-6 mb-3 flex min-h-11 items-center justify-between gap-3">
        <h2 class="text-[21px] font-bold tracking-[-0.02em] tabular-nums">
          {heading} <span aria-hidden="true">·</span>
          <span class="sr-only">,</span> {main.length}
          <span class="sr-only"> {main.length === 1 ? 'task' : 'tasks'}</span>
        </h2>
        {main.length + (showDone ? done.length : 0) > 0 && (
          <button
            type="button"
            aria-pressed={selectMode}
            class="inline-flex min-h-11 shrink-0 items-center px-1 text-[16px] font-semibold text-accent hover:underline"
            onClick={() => (selectMode ? exitSelect() : setSelectMode(true))}
          >
            {selectMode ? 'Cancel' : 'Select tasks'}
          </button>
        )}
      </div>

      {main.length === 0 ? (
        <EmptyList anyTasks={anyTasks} filtered={mobileFilterCount(filter) > 0} onlyDone={onlyDone} openFilters={openFilters} reset={() => applyFilter({ ...DEFAULT_FILTER })} />
      ) : (
        <RowList tasks={main} label={heading} selectMode={selectMode} selected={selected} toggle={toggle} limit={onlyDone ? doneLimit : undefined} more={() => setDoneLimit((l) => l + DONE_PAGE)} />
      )}

      {doneAllowed && !onlyDone && showDone && done.length > 0 && (
        <section ref={doneRef} aria-labelledby="m-tasks-done" class="mt-6 scroll-mt-24">
          <h2 id="m-tasks-done" class="mb-3 text-[19px] font-bold tracking-[-0.02em] text-secondary tabular-nums">
            Completed <span aria-hidden="true">·</span> {done.length}
          </h2>
          <RowList tasks={done} label="Completed" selectMode={selectMode} selected={selected} toggle={toggle} limit={doneLimit} more={() => setDoneLimit((l) => l + DONE_PAGE)} />
        </section>
      )}

      {selectMode ? (
        <BulkBar visible={visible} ids={ids} setSelected={setSelected} exit={exitSelect} />
      ) : (
        <MobileActionBar
          start={
            doneAllowed &&
            !onlyDone && (
              <button
                type="button"
                aria-expanded={showDone}
                disabled={done.length === 0}
                class="inline-flex min-h-11 max-w-full items-center gap-1.5 rounded-[12px] pr-2 text-[17px] text-secondary hover:text-ink disabled:opacity-60 disabled:hover:text-secondary"
                onClick={toggleDone}
              >
                <span class="truncate tabular-nums">
                  Completed <span aria-hidden="true">·</span>
                  <span class="sr-only">,</span> {done.length}
                </span>
                <Icon name="chevronDown" size={16} class={`shrink-0 transition-transform ${showDone ? 'rotate-180' : ''}`} />
              </button>
            )
          }
        />
      )}
    </>
  );
}

function EmptyList({ anyTasks, filtered, onlyDone, openFilters, reset }: { anyTasks: boolean; filtered: boolean; onlyDone: boolean; openFilters: () => void; reset: () => void }) {
  const msg = !anyTasks ? 'No tasks yet. Add one with the button below.' : filtered ? 'No tasks match these filters.' : onlyDone ? 'No completed tasks yet.' : 'Nothing open. Nice work.';
  return (
    <div class="rounded-[16px] border border-divider bg-elevated px-4 py-6 text-center">
      <p class="text-[15px] text-secondary">{msg}</p>
      {anyTasks && filtered && (
        <div class="mt-3 flex justify-center gap-2">
          <button type="button" class="h-11 rounded-[12px] border border-divider px-4 text-[15px] font-semibold hover:bg-hover" onClick={openFilters}>
            Edit filters
          </button>
          <button type="button" class="h-11 rounded-[12px] px-4 text-[15px] font-semibold text-accent hover:bg-hover" onClick={reset}>
            Reset all
          </button>
        </div>
      )}
    </div>
  );
}

function RowList({ tasks, label, selectMode, selected, toggle, limit, more }: { tasks: Task[]; label: string; selectMode: boolean; selected: Set<string>; toggle: (id: string) => void; limit?: number; more: () => void }) {
  const shown = limit != null ? tasks.slice(0, limit) : tasks;
  const rest = tasks.length - shown.length;
  return (
    <>
      <ul aria-label={label} data-task-list class="divide-y divide-divider overflow-hidden rounded-[16px] border border-divider bg-elevated px-3">
        {shown.map((t) => (
          <Row key={t.id} task={t} selectMode={selectMode} checked={selected.has(t.id)} toggle={() => toggle(t.id)} />
        ))}
      </ul>
      {rest > 0 && (
        <button type="button" class="mt-2 h-11 w-full rounded-[12px] text-[15px] font-semibold text-accent hover:bg-hover" onClick={more}>
          Show {Math.min(rest, DONE_PAGE)} more
        </button>
      )}
    </>
  );
}

function Row({ task, selectMode, checked, toggle }: { task: Task; selectMode: boolean; checked: boolean; toggle: () => void }) {
  const done = isDone(task);
  const blocked = blockers(task, tasksById.value).length > 0;
  const who = assigneeLabel(task.assigneeId);
  const cat = task.categoryId ? categoriesById.value.get(task.categoryId) : null;
  return (
    <li data-task-row={task.id} class={`-mx-3 flex items-start gap-1 px-1.5 py-1 ${checked ? 'bg-accent-soft' : ''}`}>
      <span class="flex size-11 shrink-0 items-center justify-center">
        {selectMode ? (
          // A square checkbox for selection, so it never reads as the round completion control.
          <input type="checkbox" class="size-5 accent-[var(--brand)]" checked={checked} aria-label={`Select “${task.title}”`} onChange={toggle} />
        ) : (
          <CompleteToggle task={task} blocked={blocked} neutral onToggle={() => completeTask(task.id)} class="size-[22px] before:absolute before:-inset-[11px] before:content-['']" />
        )}
      </span>
      <button type="button" class="min-w-0 flex-1 rounded-[10px] py-2.5 text-left focus-visible:outline-2 focus-visible:outline-ring" aria-pressed={selectMode ? checked : undefined} onClick={selectMode ? toggle : () => openTask(task.id)}>
        <span class={`block text-[16px] leading-snug font-semibold [overflow-wrap:anywhere] ${done ? 'text-mute line-through' : ''}`}>{task.title}</span>
        <span class="mt-1 flex flex-wrap items-center gap-x-1.5 text-[14px] leading-5">
          <PriorityText priority={task.priority} />
          <span aria-hidden="true" class="text-mute">
            ·
          </span>
          <DueText task={task} />
          <span aria-hidden="true" class="text-mute">
            ·
          </span>
          {cat ? <CategoryText task={task} /> : <span class="text-mute">No category</span>}
          <span class="sr-only">
            , TM-{task.seq}, assigned to {who}
          </span>
        </span>
      </button>
      {!selectMode && <TaskMenu task={task} size="md" sheet triggerClass="size-11 shrink-0" info={`TM-${task.seq} · ${who === 'Me' ? 'Assigned to me' : `Assigned to ${who}`}`} />}
    </li>
  );
}

/** Replaces the Add task row while selecting. Selection and completion stay separate: nothing completes until "Complete". */
function BulkBar({ visible, ids, setSelected, exit }: { visible: Task[]; ids: string[]; setSelected: (s: Set<string>) => void; exit: () => void }) {
  if (textFieldFocused.value) return null;
  const s = state.value;
  const all = visible.length > 0 && ids.length === visible.length;
  const none = ids.length === 0;
  const clear = () => setSelected(new Set());
  const n = `${ids.length} task${ids.length === 1 ? '' : 's'}`;
  const today = startOfDay(Date.now()).getTime();
  const apply = (patch: Partial<Task>, label: string) => {
    bulkUpdate(ids, patch, label);
    clear();
  };
  return (
    <div
      role="toolbar"
      aria-label="Bulk actions"
      data-mobile-bulk
      class="fixed inset-x-0 z-30 flex items-center gap-1.5 border-t border-divider bg-surface/95 px-[18px] py-2 backdrop-blur-md sm:hidden"
      style={{ bottom: 'calc(64px + env(safe-area-inset-bottom))' }}
    >
      <label class="flex min-h-11 min-w-0 flex-1 items-center gap-2.5">
        <input
          type="checkbox"
          class="size-5 shrink-0 accent-[var(--brand)]"
          checked={all}
          ref={(el) => {
            if (el) el.indeterminate = !none && !all;
          }}
          onChange={(e) => setSelected(e.currentTarget.checked ? new Set(visible.map((t) => t.id)) : new Set())}
        />
        <span class="sr-only">{all ? 'Deselect all' : 'Select all'}</span>
        <span class="truncate text-[15px] font-semibold tabular-nums" aria-live="polite">
          {ids.length} selected
        </span>
      </label>
      <button type="button" disabled={none} class="h-11 shrink-0 rounded-[12px] bg-brand px-3.5 text-[15px] font-semibold text-on-inverse disabled:opacity-50" onClick={() => apply({ status: 'done' }, `Completed ${n}`)}>
        Complete
      </button>
      <Popover
        label="More bulk actions"
        sheet
        width={240}
        trigger={(p) => (
          <button {...p} type="button" disabled={none} aria-label="More bulk actions" class="inline-flex size-11 shrink-0 items-center justify-center rounded-[12px] border border-divider bg-elevated disabled:opacity-50">
            <Icon name="more" size={18} />
          </button>
        )}
      >
        {(close) => {
          const pick = (patch: Partial<Task>, label: string) => () => {
            close();
            apply(patch, label);
          };
          return (
            <>
              <MenuLabel>Move to</MenuLabel>
              {STATUSES.map((st) => (
                <MenuItem key={st} class="min-h-11" onSelect={pick({ status: st }, `Updated ${n}`)}>
                  {STATUS_OPTION[st]}
                </MenuItem>
              ))}
              <MenuSeparator />
              <MenuLabel>Priority</MenuLabel>
              {PRIORITIES.map((pr) => (
                <MenuItem key={pr} class="min-h-11" onSelect={pick({ priority: pr }, `Updated ${n}`)}>
                  {PRIORITY_LABEL[pr]}
                </MenuItem>
              ))}
              <MenuSeparator />
              <MenuLabel>Category</MenuLabel>
              {s.categories.map((c) => (
                <MenuItem key={c.id} class="min-h-11" onSelect={pick({ categoryId: c.id }, `Updated ${n}`)}>
                  {c.name}
                </MenuItem>
              ))}
              <MenuItem class="min-h-11" onSelect={pick({ categoryId: null }, `Updated ${n}`)}>
                Uncategorised
              </MenuItem>
              {s.members.length > 1 && (
                <>
                  <MenuSeparator />
                  <MenuLabel>Assignee</MenuLabel>
                  {s.members.map((m) => (
                    <MenuItem key={m.id} class="min-h-11" onSelect={pick({ assigneeId: m.id }, `Reassigned ${n}`)}>
                      {m.id === SELF_ID ? 'Me' : m.name}
                    </MenuItem>
                  ))}
                </>
              )}
              <MenuSeparator />
              <MenuLabel>Reschedule</MenuLabel>
              {(
                [
                  [0, 'Today'],
                  [1, 'Tomorrow'],
                  [7, 'Next week'],
                ] as const
              ).map(([d, label]) => (
                <MenuItem
                  key={d}
                  icon="calendar"
                  class="min-h-11"
                  onSelect={() => {
                    close();
                    rescheduleTo(ids, addDays(today, d).getTime(), `Rescheduled ${n}`);
                    clear();
                  }}
                >
                  {label}
                </MenuItem>
              ))}
              <MenuSeparator />
              <MenuItem
                icon="trash"
                danger
                class="min-h-11"
                onSelect={() => {
                  close();
                  deleteTasks(ids);
                  clear();
                }}
              >
                Move to Trash
              </MenuItem>
            </>
          );
        }}
      </Popover>
      <button type="button" class="h-11 shrink-0 rounded-[12px] px-2.5 text-[15px] font-semibold text-secondary hover:text-ink" onClick={exit}>
        Done
      </button>
    </div>
  );
}

/* ---------------- Frame 11: Kanban ---------------- */

function readColumn(): Status {
  const c = getParam('col');
  return (STATUSES as readonly string[]).includes(c) ? (c as Status) : 'todo';
}

function MobileBoard({ matching, sort, filter, applyFilter }: MobileTasksProps) {
  const [col, setColState] = useState<Status>(readColumn);
  const [message, setMessage] = useState('');
  const listRef = useRef<HTMLUListElement>(null);
  const columns = boardColumns(matching, sort.key, sort.dir, {
    categoryName: (id) => categoriesById.value.get(id)?.name,
    assigneeName: assigneeLabel,
  });
  const shown = (st: Status) => filter.status === 'any' || filter.status === st || (filter.status === 'open' && st !== 'done');
  const current = columns.find((c) => c.status === col) ?? columns[0];
  const count = (st: Status) => {
    const c = columns.find((x) => x.status === st);
    return shown(st) && c ? c.tasks.length + c.hidden : 0;
  };

  const setCol = (st: Status) => {
    setColState(st);
    setParams({ col: st === 'todo' ? null : st });
  };

  /** Optimistic like the board's drag: the store applies it at once, and refuses blocked or perpetual moves with a toast. */
  const move = (task: Task, to: Status) => {
    if (task.status === to) return;
    const title = truncate(task.title);
    try {
      moveTask(task.id, to, null);
    } catch {
      toast(`Couldn’t move “${title}”. Try again.`, { kind: 'error' });
    }
    const moved = tasksById.value.get(task.id)?.status === to;
    setMessage(moved ? `Moved “${title}” to ${STATUS_SHORT[to]}.` : `“${title}” stayed in ${STATUS_SHORT[task.status]}.`);
    // The card leaves this column; keep focus in the list instead of losing it to the page.
    if (moved) requestAnimationFrame(() => listRef.current?.focus());
  };

  return (
    <>
      <Segmented
        label="Status"
        value={col}
        onChange={setCol}
        className="mt-4 flex h-[52px] w-full rounded-[14px] p-1"
        optionClassName="h-11 min-w-0 flex-1 justify-center rounded-[11px] px-0 text-[15px] font-semibold tabular-nums"
        options={STATUSES.map((st) => ({ value: st, label: `${STATUS_SHORT[st]} ${count(st)}` }))}
      />

      <ul ref={listRef} tabIndex={-1} aria-label={`${STATUS_SHORT[col]} tasks`} data-board-column={col} class="mt-4 space-y-3 focus:outline-none">
        {!shown(col) ? (
          <li class="rounded-[16px] border border-dashed border-divider px-4 py-6 text-center text-[15px] text-secondary">
            Hidden by the status filter.
            <button type="button" class="mt-2 block w-full min-h-11 font-semibold text-accent" onClick={() => applyFilter({ ...filter, status: 'any' })}>
              Show all statuses
            </button>
          </li>
        ) : current && current.tasks.length === 0 ? (
          <li class="rounded-[16px] border border-dashed border-divider px-4 py-6 text-center text-[15px] text-secondary">
            {col === 'done' ? 'Completed tasks land here.' : 'No tasks here.'}
          </li>
        ) : (
          current?.tasks.map((t) => <BoardCard key={t.id} task={t} onMove={(to) => move(t, to)} />)
        )}
        {shown(col) && current && current.hidden > 0 && (
          <li class="text-center text-[14px]">
            <a href="/app/tasks?status=done&sort=updated" class="inline-flex min-h-11 items-center text-secondary hover:text-ink hover:underline">
              +{current.hidden} older completed tasks
            </a>
          </li>
        )}
      </ul>
      <p class="sr-only" aria-live="polite" aria-atomic="true">
        {message}
      </p>

      <MobileActionBar onAdd={() => openQuickAdd('', col === 'done' ? {} : { status: col })} />
    </>
  );
}

function BoardCard({ task, onMove }: { task: Task; onMove: (to: Status) => void }) {
  const titleId = `m-card-${task.id}`;
  return (
    <li data-board-card={task.id} class="rounded-[16px] border border-divider bg-elevated px-4 pt-3.5 pb-3.5">
      <div class="flex items-start justify-between gap-3 text-[15px] leading-5">
        <span class="min-w-0 [overflow-wrap:anywhere]">
          <CategoryText task={task} />
        </span>
        <span class="shrink-0 font-semibold">
          <PriorityText priority={task.priority} />
        </span>
      </div>
      <div class="mt-2 flex items-end justify-between gap-3">
        <div class="min-w-0 flex-1">
          <button type="button" id={titleId} class="block text-left text-[18px] leading-snug font-semibold [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-ring" onClick={() => openTask(task.id)}>
            {task.title}
          </button>
          <p class="mt-2 text-[15px] text-secondary">
            <DueText task={task} />
          </p>
        </div>
        <Popover
          label={`Move “${task.title}” to`}
          sheet
          width={220}
          trigger={(p) => (
            <button {...p} type="button" aria-describedby={titleId} class="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-[12px] bg-accent-soft px-4 text-[15px] font-semibold text-accent hover:brightness-110">
              Move to
              <Icon name="chevronDown" size={15} />
            </button>
          )}
        >
          {(close) => (
            <>
              <MenuLabel>Move to</MenuLabel>
              {STATUSES.map((st) => (
                <MenuItem
                  key={st}
                  class="min-h-11"
                  checked={task.status === st}
                  onSelect={() => {
                    close();
                    onMove(st);
                  }}
                >
                  {STATUS_OPTION[st]}
                </MenuItem>
              ))}
            </>
          )}
        </Popover>
      </div>
    </li>
  );
}

/* ---------------- Frame 12: filter sheet ---------------- */

/** One sheet for List and Kanban. Changes are staged until "Show N tasks"; closing it any other way drops them. */
function FilterSheet({ open, filter, onApply, onClose }: { open: boolean; filter: TaskFilter; onApply: (f: TaskFilter) => void; onClose: () => void }) {
  const body = useRef<HTMLDivElement>(null);
  useBackDismiss(open, onClose);
  useSwipeToDismiss(body, open, onClose);
  return (
    <Dialog open={open} onClose={onClose} title="Task filters" className="sheet-dialog filter-sheet">
      <div ref={body}>
        <FilterForm
          initial={filter}
          onApply={(f) => {
            onApply(f);
            onClose();
          }}
        />
      </div>
    </Dialog>
  );
}

function FilterForm({ initial, onApply }: { initial: TaskFilter; onApply: (f: TaskFilter) => void }) {
  const [draft, setDraft] = useState(initial);
  const set = (patch: Partial<TaskFilter>) => setDraft((d) => ({ ...d, ...patch }));
  const s = state.value;
  // Counted in memory over the tasks already loaded: no request per change.
  const count = liveTasks.value.filter((t) => matchesFilter(t, draft, Date.now(), s.settings.weekStart)).length;
  const changed = mobileFilterCount(draft) > 0;

  return (
    <form
      class="px-[18px] pb-[max(18px,env(safe-area-inset-bottom))]"
      onSubmit={(e) => {
        e.preventDefault();
        onApply(draft);
      }}
    >
      <div class="flex justify-end">
        <button type="button" disabled={!changed} class="min-h-11 rounded-[10px] px-1 text-[16px] font-semibold text-accent hover:underline disabled:text-mute disabled:no-underline" onClick={() => setDraft({ ...DEFAULT_FILTER })}>
          Reset all
        </button>
      </div>
      {draft.q && (
        <p class="mb-3 flex items-center justify-between gap-2 rounded-[12px] border border-divider px-3 py-1 text-[14px] text-secondary">
          <span class="min-w-0 [overflow-wrap:anywhere]">Search: “{draft.q}”</span>
          <button type="button" aria-label="Remove search" class="inline-flex size-11 shrink-0 items-center justify-center" onClick={() => set({ q: '' })}>
            <Icon name="x" size={16} />
          </button>
        </p>
      )}
      <div class="space-y-3.5">
        <SheetSelect
          label="Status"
          value={draft.status}
          onChange={(v) => set({ status: v as TaskFilter['status'] })}
          options={(['any', 'open', ...STATUSES] as TaskFilter['status'][]).map((v) => ({ value: v, label: STATUS_OPTION[v] }))}
        />
        <SheetSelect
          label="Priority"
          value={draft.priority}
          onChange={(v) => set({ priority: v as TaskFilter['priority'] })}
          options={[{ value: 'any', label: 'Any priority' }, ...PRIORITIES.map((pr: Priority) => ({ value: pr, label: PRIORITY_LABEL[pr] }))]}
        />
        <SheetSelect
          label="Category"
          value={draft.category}
          onChange={(v) => set({ category: v })}
          options={[{ value: 'any', label: 'All categories' }, ...s.categories.map((c) => ({ value: c.id, label: c.name })), { value: 'none', label: 'Uncategorised' }]}
        />
        <SheetSelect
          label="Assignee"
          value={draft.assignee}
          onChange={(v) => set({ assignee: v })}
          options={[{ value: 'any', label: 'Anyone' }, { value: SELF_ID, label: 'Me' }, ...s.members.filter((m) => m.id !== SELF_ID).map((m) => ({ value: m.id, label: m.name }))]}
        />
        <SheetSelect
          label="Due date"
          value={draft.due}
          onChange={(v) => set(v === 'custom' ? { due: v } : { due: v as DueFilter, from: '', to: '' })}
          options={DUE_OPTIONS.map((d) => ({ value: d, label: DUE_LABEL[d] }))}
        />
        {draft.due === 'custom' && (
          <fieldset class="grid grid-cols-2 gap-3">
            <legend class="sr-only">Custom due range</legend>
            <DateField label="From" value={draft.from} max={draft.to || undefined} onChange={(from) => set({ from })} />
            <DateField label="To" value={draft.to} min={draft.from || undefined} onChange={(to) => set({ to })} />
          </fieldset>
        )}
      </div>
      <p class="mt-4 min-h-5 text-center text-[14px] text-secondary" aria-live="polite">
        {count === 0 ? 'No tasks match these filters.' : ''}
      </p>
      <button type="submit" class="mt-2 h-12 w-full rounded-[12px] bg-brand text-[16px] font-semibold text-on-inverse tabular-nums hover:bg-brand-hover">
        Show {count} {count === 1 ? 'task' : 'tasks'}
      </button>
    </form>
  );
}

function SheetSelect({ label, value, options, onChange }: { label: string; value: string; options: { value: string; label: string }[]; onChange: (v: string) => void }) {
  const id = useId();
  return (
    <div>
      <label for={id} class="mb-2 block text-[15px] text-secondary">
        {label}
      </label>
      <div class="relative">
        <select
          id={id}
          value={value}
          onChange={(e) => onChange(e.currentTarget.value)}
          class="h-12 w-full cursor-pointer appearance-none truncate rounded-[12px] border border-divider bg-surface px-10 text-center text-[16px] font-semibold text-ink [text-align-last:center] focus-visible:border-ring focus-visible:outline-2 focus-visible:outline-ring"
        >
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <Icon name="chevronDown" size={16} class="pointer-events-none absolute top-1/2 right-4 -translate-y-1/2 text-secondary" />
      </div>
    </div>
  );
}

function DateField({ label, value, onChange, min, max }: { label: string; value: string; onChange: (v: string) => void; min?: string; max?: string }) {
  const id = useId();
  return (
    <div>
      <label for={id} class="mb-2 block text-[15px] text-secondary">
        {label}
      </label>
      <input id={id} type="date" class="field h-12 bg-surface text-[16px]" value={value} min={min} max={max} onInput={(e) => onChange(e.currentTarget.value)} />
    </div>
  );
}

