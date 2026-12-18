import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { type BoardColumn, type BoardSlot, type BoardSortKey, beforeIdAt, boardColumns, keyboardSlot, previewColumns } from '../lib/kanban';
import { arrangeColumn, categoriesById, liveTasks, membersById, moveTask, tasksById, toast, truncate } from '../lib/store';
import type { SortDir } from '../lib/task-table';
import { sortTasks } from '../lib/tasks';
import type { Status, Task } from '../lib/types';
import { SELF_ID } from '../lib/types';
import { openQuickAdd, openTask } from '../lib/ui-state';
import { Avatar, IconButton } from '../ui/primitives';
import { assigneeLabel, CategoryText, DueText, PriorityText } from './TaskCells';
import { TaskMenu } from './TaskItems';

/** Sentence-case column names, as in the status pills. */
const COLUMN_LABEL: Record<Status, string> = { todo: 'To do', in_progress: 'In progress', done: 'Done' };
const COLUMN_TONE: Record<Status, string> = { todo: 'text-ink', in_progress: 'text-info', done: 'text-accent' };
const HELP_ID = 'kanban-help';

interface Props {
  /** Tasks that pass the search and filters. */
  tasks: Task[];
  sort: { key: BoardSortKey; dir: SortDir };
  /** Columns the status filter leaves out show a note instead of cards. */
  shown: (s: Status) => boolean;
  /** Reordering a sorted column keeps the order on screen and switches the board to manual order. */
  onManualOrder: () => void;
}

/** Interactive controls inside a card handle their own clicks and keys. */
const fromControl = (e: Event) => !!(e.target as HTMLElement).closest('button, a, input, select, label, [role="menu"], [role="dialog"]');

export function KanbanBoard({ tasks, sort, shown, onManualOrder }: Props) {
  const sorted = sort.key !== 'manual';
  const base = boardColumns(tasks, sort.key, sort.dir, {
    categoryName: (id) => categoriesById.value.get(id)?.name,
    assigneeName: assigneeLabel,
  });

  // Pointer drag uses native HTML5 drag and drop, as the Calendar does.
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<BoardSlot | null>(null);
  // Keyboard drag: the card is "picked up" and previewed at `slot` until it's dropped or cancelled.
  const [lifted, setLifted] = useState<{ id: string; origin: BoardSlot; slot: BoardSlot } | null>(null);
  const [message, setMessage] = useState('');
  const boardRef = useRef<HTMLDivElement>(null);
  const focusId = useRef<string | null>(null);

  const columns = lifted ? previewColumns(base, lifted.id, lifted.slot) : base;
  const titleOf = (id: string) => tasksById.value.get(id)?.title ?? 'task';
  const slotOf = (id: string): BoardSlot | null => {
    for (const c of base) {
      const index = c.tasks.findIndex((t) => t.id === id);
      if (index !== -1) return { status: c.status, index };
    }
    return null;
  };
  const describe = (slot: BoardSlot) => `${COLUMN_LABEL[slot.status]}, position ${slot.index + 1} of ${columns.find((c) => c.status === slot.status)?.tasks.length ?? 1}`;

  /**
   * Drop a card at `slot`. Moves are optimistic: the store applies them at once and syncs in the
   * background, and a refused or failed move leaves the card where it was. Returns true if it moved.
   */
  const drop = (id: string, slot: BoardSlot): boolean => {
    const from = slotOf(id);
    if (!from || (from.status === slot.status && from.index === slot.index)) return false;
    const title = truncate(titleOf(id));
    try {
      if (!sorted) moveTask(id, slot.status, beforeIdAt(base, id, slot));
      else if (from.status !== slot.status) moveTask(id, slot.status, null);
      else {
        // Reordering a sorted column: what's on screen becomes the manual order. Cards the filters hide follow in their old order.
        const visible = previewColumns(base, id, slot).find((c) => c.status === slot.status)?.tasks.map((t) => t.id) ?? [];
        const seen = new Set(visible);
        const others = sortTasks(liveTasks.value.filter((t) => t.status === slot.status && !seen.has(t.id)), 'manual').map((t) => t.id);
        arrangeColumn([...visible, ...others], `Moved “${title}”`);
        onManualOrder();
      }
    } catch {
      toast(`Couldn’t move “${title}”. Try again.`, { kind: 'error' });
      return false;
    }
    // The store can refuse a move (a blocked or perpetual task can't go to Done) and says why in a toast.
    return tasksById.value.get(id)?.status === slot.status;
  };
  const dropMessage = (id: string, slot: BoardSlot, from: BoardSlot | null) => {
    const title = titleOf(id);
    if (from && from.status === slot.status && from.index === slot.index) return `Dropped “${title}” where it was.`;
    if (!drop(id, slot)) return `“${title}” couldn’t be moved to ${COLUMN_LABEL[slot.status]}.`;
    const reordered = sorted && from?.status === slot.status;
    return `Moved “${title}” to ${COLUMN_LABEL[slot.status]}.${reordered ? ' The board now uses manual order.' : ''}`;
  };

  // Keep focus on the card that's being moved with the keyboard, even when it changes column.
  useLayoutEffect(() => {
    const id = focusId.current;
    if (!id) return;
    const el = boardRef.current?.querySelector<HTMLElement>(`[data-card="${CSS.escape(id)}"]`);
    if (el && document.activeElement !== el) el.focus();
    if (!lifted) focusId.current = null;
  });

  // A task that disappears (deleted, filtered out) while picked up cancels the move.
  useEffect(() => {
    if (lifted && !slotOf(lifted.id)) setLifted(null);
  });

  const onCardKey = (t: Task) => (e: KeyboardEvent) => {
    if (fromControl(e)) return;
    if (lifted?.id !== t.id) {
      if (e.key === 'Enter') {
        e.preventDefault();
        openTask(t.id);
      } else if (e.key === ' ') {
        e.preventDefault();
        const origin = slotOf(t.id);
        if (!origin) return;
        focusId.current = t.id;
        setLifted({ id: t.id, origin, slot: origin });
        setMessage(`Picked up “${t.title}”. ${describe(origin)}. Use the arrow keys to move it, Space to drop, Escape to cancel.`);
      }
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setLifted(null);
      setMessage(`Move cancelled. “${t.title}” is back in ${COLUMN_LABEL[lifted.origin.status]}.`);
    } else if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      focusId.current = t.id;
      setLifted(null);
      setMessage(dropMessage(t.id, lifted.slot, lifted.origin));
    } else if (e.key.startsWith('Arrow')) {
      e.preventDefault();
      const next = keyboardSlot(columns, lifted.slot, e.key, lifted.origin, sorted);
      if (next) {
        setLifted({ ...lifted, slot: next });
        setMessage(sorted && next.status !== lifted.origin.status ? `${COLUMN_LABEL[next.status]}. The sort places it when dropped.` : describe(next));
      } else {
        setMessage(`Can’t move further that way. ${describe(lifted.slot)}.`);
      }
    }
  };

  /** Where a pointer drag over a card would drop: before it, or after it past its midpoint. */
  const overCard = (col: BoardColumn, t: Task, e: DragEvent) => {
    if (!dragId) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    const from = slotOf(dragId);
    const rest = col.tasks.filter((x) => x.id !== dragId);
    let index: number;
    // On a sorted board a card joining another column is placed by the sort.
    if (sorted && from?.status !== col.status) index = rest.length;
    else if (t.id === dragId) index = from?.index ?? 0;
    else {
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      index = rest.findIndex((x) => x.id === t.id) + (e.clientY > r.top + r.height / 2 ? 1 : 0);
    }
    if (over?.status !== col.status || over.index !== index) setOver({ status: col.status, index });
  };
  const endDrag = () => {
    setDragId(null);
    setOver(null);
  };

  return (
    <div
      ref={boardRef}
      aria-describedby={HELP_ID}
      class="grid h-[clamp(420px,calc(100dvh-263px),880px)] grid-cols-3 gap-[15px] max-[1099px]:-mx-4 max-[1099px]:flex max-[1099px]:snap-x max-[1099px]:snap-mandatory max-[1099px]:scroll-px-4 max-[1099px]:overflow-x-auto max-[1099px]:px-4 max-[1099px]:pb-2 sm:max-[1099px]:-mx-6 sm:max-[1099px]:scroll-px-6 sm:max-[1099px]:px-6"
    >
      <p id={HELP_ID} class="sr-only">
        Press Space on a card to pick it up, the arrow keys to move it, then Space to drop it or Escape to cancel. Press Enter to open a card. The card’s actions menu also has Move to.
      </p>
      {columns.map((col) => {
        const visible = shown(col.status);
        const fromStatus = dragId ? slotOf(dragId)?.status : null;
        const isOver = !!dragId && over?.status === col.status;
        const rest = dragId ? col.tasks.filter((t) => t.id !== dragId) : col.tasks;
        // A line marks the landing spot; when the sort will place the card, the column outline does.
        const markerAt = isOver && (!sorted || fromStatus === col.status) ? over.index : -1;
        const count = col.tasks.length + col.hidden;
        return (
          <section
            key={col.status}
            aria-labelledby={`col-${col.status}`}
            class={`flex min-h-0 min-w-0 flex-col rounded-[16px] border bg-panel transition-colors max-[1099px]:w-[min(344px,85vw)] max-[1099px]:shrink-0 max-[1099px]:snap-start ${isOver && fromStatus !== col.status ? 'border-accent/50' : 'border-divider'}`}
            onDragOver={(e) => {
              if (!dragId) return;
              e.preventDefault();
              if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
              if (over?.status !== col.status) setOver({ status: col.status, index: fromStatus === col.status ? (slotOf(dragId)?.index ?? 0) : rest.length });
            }}
            onDragLeave={(e) => {
              if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null) && over?.status === col.status) setOver(null);
            }}
            onDrop={(e) => {
              e.preventDefault();
              if (dragId && over) setMessage(dropMessage(dragId, over, slotOf(dragId)));
              endDrag();
            }}
          >
            <header class="flex h-[57px] shrink-0 items-center gap-2.5 pr-3 pl-[17px]">
              <h2 id={`col-${col.status}`} class={`min-w-[112px] text-[18px] leading-6 font-semibold ${COLUMN_TONE[col.status]}`}>
                {COLUMN_LABEL[col.status]}
              </h2>
              <span class="inline-flex h-6 min-w-[26px] items-center justify-center rounded-[9px] bg-status-todo-bg px-1.5 text-[13px] font-semibold text-ink tabular-nums">
                {count}
                <span class="sr-only"> {count === 1 ? 'task' : 'tasks'}</span>
              </span>
              <IconButton icon="plus" size="sm" class="ml-auto" label={`Add task to ${COLUMN_LABEL[col.status]}`} onClick={() => openQuickAdd('', { status: col.status })} />
            </header>
            <ul class="flex min-h-0 flex-1 flex-col gap-[13px] overflow-y-auto overscroll-contain px-[11px] pb-3" aria-labelledby={`col-${col.status}`}>
              {!visible ? (
                <li class="flex flex-1 items-center justify-center rounded-[12px] border border-dashed border-divider px-4 py-8 text-center text-sm text-mute">Hidden by the status filter</li>
              ) : (
                col.tasks.map((t) => {
                  const dragging = t.id === dragId;
                  const i = rest.indexOf(t);
                  return (
                    <li
                      key={t.id}
                      class={`relative shrink-0 ${dragging ? 'opacity-40' : ''}`}
                      draggable={!lifted}
                      onDragStart={(e) => {
                        setDragId(t.id);
                        setMessage('');
                        e.dataTransfer?.setData('text/plain', t.id);
                        if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
                      }}
                      onDragEnd={endDrag}
                      onDragOver={(e) => overCard(col, t, e)}
                    >
                      {!dragging && markerAt === i && <span aria-hidden="true" class="pointer-events-none absolute inset-x-1 -top-[7.5px] h-0.5 rounded-full bg-accent" />}
                      <Card
                        task={t}
                        lifted={lifted?.id === t.id}
                        onKeyDown={onCardKey(t)}
                        onBlur={() => {
                          // Leaving a picked-up card (Tab, a click elsewhere) cancels the move. Re-renders refocus it first.
                          setTimeout(() => {
                            if ((document.activeElement as HTMLElement | null)?.dataset.card !== t.id) setLifted((l) => (l?.id === t.id ? null : l));
                          }, 0);
                        }}
                      />
                    </li>
                  );
                })
              )}
              {visible && markerAt === rest.length && rest.length > 0 && <li aria-hidden="true" class="-my-[5.5px] h-0.5 shrink-0 rounded-full bg-accent" />}
              {visible && col.tasks.length === 0 && (
                <li class={`flex min-h-[100px] flex-1 items-center justify-center rounded-[12px] border border-dashed px-4 py-8 text-center text-sm ${isOver ? 'border-accent/50 text-ink' : 'border-divider text-mute'}`}>
                  {dragId ? `Drop here to move to ${COLUMN_LABEL[col.status]}` : col.status === 'done' ? 'Completed tasks land here' : 'No tasks. Drag one here or press +'}
                </li>
              )}
              {visible && col.hidden > 0 && (
                <li class="shrink-0 px-2 py-1 text-center text-xs text-mute">
                  <a href="/app/tasks?status=done&sort=updated" class="hover:text-ink hover:underline">
                    +{col.hidden} older completed tasks
                  </a>
                </li>
              )}
            </ul>
          </section>
        );
      })}
      <p class="sr-only" aria-live="assertive" aria-atomic="true">
        {message}
      </p>
    </div>
  );
}

interface CardProps {
  task: Task;
  lifted: boolean;
  onKeyDown: (e: KeyboardEvent) => void;
  onBlur: () => void;
}

/** Frame 08: 320px wide, 12px radius; category + menu, title, then priority, due and assignee. */
function Card({ task, lifted, onKeyDown, onBlur }: CardProps) {
  const titleId = `card-title-${task.id}`;
  return (
    <article
      data-card={task.id}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the card is a keyboard drag source (Space) and opens the task (Enter); it holds its own menu button, so it can't be a <button>.
      tabIndex={0}
      aria-roledescription="draggable task"
      aria-labelledby={titleId}
      aria-describedby={HELP_ID}
      class={`flex min-h-[132px] cursor-grab flex-col rounded-[12px] border bg-elevated px-[15px] pt-3 pb-[17px] transition-[border-color,box-shadow] outline-none select-none hover:border-accent/40 hover:shadow-float focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing ${lifted ? 'border-accent shadow-float ring-2 ring-ring' : 'border-divider'}`}
      onClick={(e) => {
        if (!lifted && !fromControl(e)) openTask(task.id);
      }}
      onKeyDown={onKeyDown}
      onBlur={onBlur}
    >
      <div class="flex h-[18px] items-center justify-between gap-2 text-[13px] leading-[18px]">
        <span class="min-w-0 truncate">
          <CategoryText task={task} />
        </span>
        <div class="-mr-2">
          <TaskMenu task={task} />
        </div>
      </div>
      <h3 id={titleId} class="mt-3 line-clamp-2 text-[15px] leading-5 font-semibold break-words text-ink">
        {task.title}
      </h3>
      <div class="mt-auto flex items-center pt-[21px] text-[13px] leading-[18px]">
        <span class="w-20 shrink-0">
          <PriorityText priority={task.priority} />
        </span>
        <span class="min-w-0 truncate">
          <DueText task={task} />
        </span>
        <span class="ml-auto pl-2">
          <Assignee id={task.assigneeId} />
        </span>
      </div>
    </article>
  );
}

function Assignee({ id }: { id: string }) {
  return (
    <>
      {id === SELF_ID ? (
        <span aria-hidden="true" class="inline-flex size-7 items-center justify-center rounded-full bg-accent-soft text-[12px] font-medium text-accent">
          Me
        </span>
      ) : (
        <Avatar member={membersById.value.get(id)} size={28} />
      )}
      <span class="sr-only">Assigned to {assigneeLabel(id)}</span>
    </>
  );
}
