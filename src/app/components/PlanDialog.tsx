import { PlanTimingDialog, type PlanTiming } from './PlanTimingDialog';
import { useEffect, useRef, useState } from 'preact/hooks';
import { MINUTE, dateKey, formatDateTime, formatDate, formatDateLong, formatTime, formatTimeShort, formatWeekday, relativeDay } from '../lib/dates';
import { suggestDayPlan, overlapsDayPlan, withDayPlanTime, type DayPlan, type DayPlanBlock, type DayPlanEvent } from '../lib/day-plan';
import { MOBILE_QUERY, useBackDismiss, useSwipeToDismiss } from '../lib/mobile';
import { commit, state } from '../lib/store';
import { isDone, live, todayOverview } from '../lib/tasks';
import { openTask, planOpen } from '../lib/ui-state';
import { Button, categoryColorVar, Dialog, IconButton, useMedia } from '../ui/primitives';

export function PlanDialog() {
  return planOpen.value ? <PlanInner /> : null;
}

function PlanInner() {
  const s = state.value;
  const [now] = useState(() => Date.now());
  const today = dateKey(now);
  const eventTasks = s.tasks.filter((task) => task.deletedAt == null && task.startAt != null && dateKey(task.startAt) === today && task.plannedFor !== today);
  const eventIds = new Set(eventTasks.map((task) => task.id));
  const tasks = todayOverview(s.tasks, now, s.settings.dailyCapacityMin).remaining.filter((task) => task.type !== 'perpetual' && !eventIds.has(task.id));
  const events: DayPlanEvent[] = eventTasks.flatMap((task) => {
    if (task.startAt == null) return [];
    const endAt = task.dueAt != null && task.dueAt > task.startAt ? task.dueAt : task.startAt + (task.estimateMin ?? 30) * 60_000;
    return [{ id: task.id, title: task.title, startAt: task.startAt, endAt, categoryId: task.categoryId }];
  });
  const taskKey = tasks.map((task) => `${task.id}:${task.updatedAt}:${task.dueAt}:${task.estimateMin}`).join('|');
  const eventKey = events.map((event) => `${event.id}:${event.startAt}:${event.endAt}`).join('|');
  const [revision, setRevision] = useState(0);
  const [plan, setPlan] = useState<DayPlan | null>(null);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [editedTimes, setEditedTimes] = useState<Record<string, number | null>>({});
  const [timings, setTimings] = useState<Record<string, PlanTiming>>({});
  const [selected, setSelected] = useState<DayPlanBlock | null>(null);
  const [applying, setApplying] = useState(false);
  const applied = useRef(false);
  const small = useMedia(MOBILE_QUERY);

  useEffect(() => {
    setLoading(true);
    const timer = setTimeout(() => {
      setPlan(suggestDayPlan(tasks, events, now, { preservePlannedTimes: small && revision === 0 }, revision % 2 === 1));
      setLoading(false);
    }, 140);
    return () => clearTimeout(timer);
  }, [taskKey, eventKey, now, revision, small]);

  const close = () => { planOpen.value = false; };
  // On phones it's a sheet: Back closes it without applying anything.
  useBackDismiss(small, close);
  // …and swiping it down closes it too.
  const content = useRef<HTMLDivElement>(null);
  useSwipeToDismiss(content, small, close);
  const rawTaskBlocks = plan ? [...plan.blocks.filter((block) => block.kind === 'task'), ...plan.unscheduled] : [];
  // Undated tasks are available for manual scheduling, never auto-filled by the planner.
  const undated: DayPlanBlock[] = (small && editing) || Object.keys(timings).length > 0
    ? s.tasks.filter((task) => live(task) && !isDone(task) && task.type !== 'perpetual'
      && task.plannedFor == null && task.startAt == null && task.dueAt == null
      && ((small && editing) || timings[`task:${task.id}`]))
      .map((task) => ({
        id: `task:${task.id}`, taskId: task.id, kind: 'task', categoryId: task.categoryId,
        title: task.title, durationMin: task.estimateMin ?? 30, startAt: null, endAt: null,
      }))
    : [];
  const taskBlocks = [...rawTaskBlocks, ...undated].map((block): DayPlanBlock => {
    const timing = timings[block.id];
    if (!timing) return block.id in editedTimes ? withDayPlanTime(block, editedTimes[block.id] ?? null) : block;
    const { startAt, dueAt } = timing;
    return {
      ...block, startAt, dueAt, allDay: false, mightBeLate: false,
      endAt: startAt == null ? null : dueAt,
      durationMin: startAt == null ? block.durationMin : Math.round((dueAt - startAt) / MINUTE),
    };
  });
  const deadlineOnly = (block: DayPlanBlock) => timings[block.id]?.startAt === null;
  const fixedBlocks = plan?.blocks.filter((block) => block.kind === 'event') ?? [];
  const scheduled = [...fixedBlocks, ...taskBlocks.filter((block) => block.startAt != null || deadlineOnly(block))].sort((a, b) => (a.startAt ?? a.dueAt ?? 0) - (b.startAt ?? b.dueAt ?? 0));
  const unscheduled = taskBlocks.filter((block) => block.startAt == null && !deadlineOnly(block));
  const included = taskBlocks.filter((block) => block.startAt != null || deadlineOnly(block));
  const counted = new Set(rawTaskBlocks.map((block) => block.id));
  const summaryBlocks = taskBlocks.filter((block) => counted.has(block.id) || timings[block.id]);
  const totalMinutes = plan ? summaryBlocks.reduce((sum, block) => sum + block.durationMin, 0) : tasks.reduce((sum, task) => sum + (task.estimateMin ?? 30), 0);
  // Items that overlap another (for example two calendar events at the same time). Events are locked and never moved.
  const conflicts = new Set(scheduled.filter((block) => scheduled.some((other) => other.id !== block.id && block.startAt != null && overlapsDayPlan(block.startAt, block.durationMin, other))).map((block) => block.id));
  const lateCount = taskBlocks.filter((block) => block.mightBeLate).length;
  const taskCount = plan ? summaryBlocks.length : tasks.length;
  const summary = small
    ? `${taskCount} ${taskCount === 1 ? 'task' : 'tasks'} · ${durationText(totalMinutes)} · ${formatWeekday(now, 'long')}, ${formatDate(now)}`
    : `${formatDateLong(now)} · ${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'} · ${durationText(totalMinutes)}`;

  const planned = new Map(included.flatMap((block) =>
    block.taskId ? [[block.taskId, block] as const] : []));
  const applyPlan = () => {
    if (applied.current || loading || planned.size === 0) return;
    applied.current = true;
    setApplying(true);
    commit('Plan applied', (draft) => {
      for (const task of draft.tasks) {
        const block = planned.get(task.id);
        if (!block || !live(task) || isDone(task)) continue;
        const timing = timings[block.id];
        task.startAt = block.startAt;
        task.plannedFor = block.startAt == null ? null : dateKey(block.startAt);
        if (timing) {
          task.dueAt = timing.dueAt;
          task.allDay = false;
          if (timing.startAt != null) task.estimateMin = block.durationMin;
        }
        task.updatedAt = Date.now();
      }
    });
    close();
  };

  const availableStartTimes = (block: DayPlanBlock) => {
    if (!plan) return [] as number[];
    const occupied = [...fixedBlocks, ...taskBlocks.filter((other) => other.id !== block.id && other.startAt != null)];
    const times: number[] = [];
    for (let time = plan.startAt; time + block.durationMin * 60_000 <= plan.endAt; time += 15 * 60_000) {
      if (!occupied.some((other) => overlapsDayPlan(time, block.durationMin, other))) times.push(time);
    }
    return times;
  };
  const setTime = (id: string, value: string) => setEditedTimes((current) => ({ ...current, [id]: value === '' ? null : Number(value) }));

  return (
    <>
    <Dialog
      open
      onClose={close}
      title="Plan my day"
      description={summary}
      hideTitle
      className="plan-dialog max-w-[540px]"
      footer={
        // Phones: Cancel and Regenerate side by side, Apply plan full width under them. Wider: one row.
        <div class="grid w-full grid-cols-2 gap-3 sm:flex sm:items-center sm:justify-between">
          <Button onClick={close} class="h-10 px-4 max-sm:h-11 max-sm:rounded-[12px] max-sm:border-transparent max-sm:bg-surface max-sm:text-[15px] max-sm:font-semibold">Cancel</Button>
          <div class="contents sm:flex sm:items-center sm:gap-2">
            <Button onClick={() => { setTimings({}); setEditedTimes({}); setRevision((value) => value + 1); }} disabled={applying} class="h-10 px-4 max-sm:h-11 max-sm:rounded-[12px] max-sm:border-transparent max-sm:bg-accent-soft max-sm:text-[15px] max-sm:font-semibold max-sm:text-accent">Regenerate</Button>
            <Button variant="primary" onClick={applyPlan} disabled={applying || loading || planned.size === 0} aria-busy={applying || undefined} class="h-10 px-4 max-sm:col-span-2 max-sm:h-12 max-sm:rounded-[12px] max-sm:text-[16px] max-sm:font-semibold">{applying ? 'Applying…' : 'Apply plan'}</Button>
          </div>
        </div>
      }
    >
      <div ref={content} class="flex h-full flex-col p-[30px] max-sm:px-[18px] max-sm:pt-2 max-sm:pb-4">
        {small && <div class="mx-auto mb-3 h-1 w-10 shrink-0 rounded-full bg-divider" aria-hidden="true" />}
        <div class="flex items-start justify-between gap-4">
          <div class="min-w-0">
            <h2 class="text-[26px] leading-tight font-bold tracking-[-0.03em]">Plan my day</h2>
            <p class="mt-2 text-sm text-secondary max-sm:text-[15px]">{summary}</p>
          </div>
          <IconButton icon="x" label="Close plan" onClick={close} class="size-9 shrink-0 rounded-full max-sm:-mr-2 max-sm:size-11" />
        </div>

        <div class="mt-7 flex items-center justify-between gap-3 max-sm:mt-6">
          <h3 class="text-lg font-semibold max-sm:text-[19px] max-sm:font-bold">Suggested schedule</h3>
          <button type="button" class="rounded-sm px-2 py-1 text-sm font-semibold text-accent hover:bg-hover max-sm:-mr-2 max-sm:min-h-11 max-sm:text-[15px]" aria-pressed={editing} onClick={() => setEditing(!editing)}>
            {editing ? 'Done editing' : 'Edit times'}
          </button>
        </div>

        <div class="mt-3 min-h-0 flex-1 overflow-y-auto">
          {loading ? (
            <div class="space-y-3" role="status" aria-label="Computing suggested plan" aria-busy="true">
              {[0, 1, 2].map((row) => <div key={row} class="h-[68px] animate-shimmer rounded-md border border-divider bg-elevated" />)}
            </div>
          ) : tasks.length + undated.length === 0 ? (
            <div class="flex min-h-40 items-center justify-center text-center text-sm font-medium text-secondary">You're all set for today.</div>
          ) : (
            <>
              <ul class="space-y-[11px]">
                {scheduled.map((block) => (
                  <PlanBlockRow
                    key={block.id}
                    block={block}
                    editing={editing}
                    conflict={conflicts.has(block.id)}
                    small={small}
                    categoryColor={planCategoryColor(block.categoryId)}
                    onEdit={small && editing && block.kind === 'task' ? () => setSelected(block) : undefined}
                    timeOptions={!small && editing && block.kind === 'task' ? availableStartTimes(block) : []}
                    onTimeChange={setTime}
                    onOpen={small && editing ? undefined : block.taskId ? () => { close(); openTask(block.taskId as string); } : undefined}
                  />
                ))}
              </ul>
              {unscheduled.length > 0 && (
                <div class="mt-4 rounded-md border border-divider bg-elevated p-3">
                  <p class="text-[11px] font-semibold tracking-[0.1em] text-secondary">UNSCHEDULED</p>
                  <ul class="mt-2 space-y-2">
                    {unscheduled.map((block) => (
                      <li key={block.id} class="flex items-center gap-3">
                        <span class="min-w-0 flex-1 truncate text-sm font-semibold max-sm:whitespace-normal max-sm:[overflow-wrap:anywhere]">{block.title}</span>
                        <span class="text-xs text-secondary">{durationText(block.durationMin)}</span>
                        {editing && (small
                          ? <Button aria-label={`Set time for ${block.title}`} onClick={() => setSelected(block)} class="min-h-11">Set time</Button>
                          : <PlanTimePicker block={block} options={availableStartTimes(block)} onTimeChange={setTime} />)}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </div>
        {!loading && (conflicts.size > 0 || lateCount > 0) && (
          <p role="status" class="mt-3 text-[13px] font-medium text-warning">
            {[conflicts.size > 0 ? `${conflicts.size} items overlap. Calendar events stay where they are.` : '', lateCount > 0 ? `${lateCount} ${lateCount === 1 ? 'task' : 'tasks'} might finish after the deadline.` : ''].filter(Boolean).join(' ')}
          </p>
        )}
        <p class="mt-4 text-[13px] text-secondary max-sm:text-[15px]">{small ? 'Review the times before applying your plan.' : 'Your calendar stays unchanged until you apply the plan.'}</p>
      </div>
    </Dialog>
    {small && selected && <PlanTimingDialog block={selected} close={() => setSelected(null)} stage={(value) => {
      const next = { ...timings };
      if (value) next[selected.id] = value;
      else {
        delete next[selected.id];
        setEditedTimes((current) => ({ ...current, [selected.id]: null }));
      }
      setTimings(next);
      setSelected(null);
    }} />}
    </>
  );
}

function PlanBlockRow({ block, editing, conflict = false, small = false, categoryColor, timeOptions, onTimeChange, onEdit, onOpen }: { onEdit?: () => void; block: DayPlanBlock; editing: boolean; conflict?: boolean; small?: boolean; categoryColor: string; timeOptions: number[]; onTimeChange: (id: string, value: string) => void; onOpen?: () => void }) {
  const dueText = block.dueAt == null ? '' : block.allDay ? relativeDay(block.dueAt) : small && dateKey(block.dueAt) !== dateKey(Date.now()) ? formatDateTime(block.dueAt) : small ? formatTimeShort(block.dueAt) : formatTime(block.dueAt);
  const taskBlock = block.kind === 'task';
  const [clock, meridiem] = splitTime(block.startAt ?? block.dueAt ?? null);
  return (
    <li class={`relative flex min-h-[68px] items-center gap-3 overflow-hidden rounded-md border px-3 py-2.5 max-sm:min-h-[80px] max-sm:items-start max-sm:gap-4 max-sm:px-4 max-sm:py-3.5 ${taskBlock ? 'border-[var(--highlight-border)] bg-[var(--highlight)]' : 'border-divider bg-surface'}`}>
      <span class="absolute inset-y-3 left-0 w-[3px] rounded-r-full" style={{ backgroundColor: categoryColor }} />
      <div class="w-[90px] shrink-0 pl-1 max-sm:w-[64px] max-sm:pl-0">
        {onEdit ? (
          <Button onClick={onEdit} aria-label={`Edit times for ${block.title}`} class="min-h-11 w-full">Edit</Button>
        ) : editing && taskBlock ? (
          <PlanTimePicker block={block} options={timeOptions} onTimeChange={onTimeChange} />
        ) : (
          <span class={`text-sm font-semibold tabular-nums ${taskBlock ? 'text-accent' : 'text-secondary'} max-sm:block max-sm:text-[16px] ${taskBlock ? '' : 'max-sm:text-ink/90'}`}>
            {block.startAt == null && block.dueAt == null ? 'Unscheduled' : (
              <>
                {clock}
                {meridiem && <span class="max-sm:block max-sm:text-[13px] max-sm:font-medium max-sm:text-secondary"> {meridiem}</span>}
              </>
            )}
          </span>
        )}
      </div>
      <div class="min-w-0 flex-1">
        {onOpen ? <button type="button" onClick={onOpen} class="block max-w-full truncate text-left text-[15px] font-semibold hover:text-accent max-sm:text-[16px] max-sm:whitespace-normal max-sm:[overflow-wrap:anywhere]">{block.title}</button> : <p class="truncate text-[15px] font-semibold max-sm:text-[16px] max-sm:whitespace-normal max-sm:[overflow-wrap:anywhere]">{block.title}</p>}
        <p class="mt-0.5 truncate text-[13px] text-secondary max-sm:mt-1 max-sm:text-[14px] max-sm:whitespace-normal">
          {block.kind === 'event' ? (small ? `${durationText(block.durationMin)} · Calendar event` : `Calendar event · ${durationText(block.durationMin)}`) : block.startAt == null ? `Deadline · ${dueText}` : `${durationText(block.durationMin)}${small && (editing || dateKey(block.startAt) !== dateKey(Date.now())) ? ` · Starts ${formatDateTime(block.startAt)}` : ''}${dueText ? ` · Due ${dueText}` : ''}`}
          {block.mightBeLate && <span class="ml-2 font-medium text-[var(--priority-high)]">Might be late</span>}
          {conflict && <span class="ml-2 font-medium text-warning">Overlaps</span>}
        </p>
      </div>
    </li>
  );
}

/** "10:15 AM" → ["10:15", "AM"]; 24-hour locales keep the whole time in the first part. */
function splitTime(t: number | null): [string, string] {
  if (t == null) return ['', ''];
  const text = formatTime(t);
  const m = text.match(/^(.*?)\s*([AaPp]\.?\s?[Mm]\.?)$/);
  return m ? [m[1] ?? text, m[2] ?? ''] : [text, ''];
}

function PlanTimePicker({ block, options, onTimeChange }: { block: DayPlanBlock; options: number[]; onTimeChange: (id: string, value: string) => void }) {
  return (
    <select aria-label={`Start time for ${block.title}`} value={block.startAt ?? ''} onChange={(event) => onTimeChange(block.id, event.currentTarget.value)} class="h-9 max-w-[90px] rounded-sm border border-divider bg-elevated px-1 text-xs font-semibold text-ink focus-visible:outline-none">
      <option value="">No time</option>
      {options.map((time) => <option key={time} value={time}>{formatTime(time)}</option>)}
    </select>
  );
}

function planCategoryColor(categoryId: string | null) {
  const category = categoryId ? state.value.categories.find((item) => item.id === categoryId) : null;
  return category ? categoryColorVar(category) : 'var(--accent)';
}

function durationText(minutes: number) {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return remainder ? `${hours} hr ${remainder} min` : `${hours} hr`;
}
