import { useEffect, useState } from 'preact/hooks';
import { dateKey, formatDateLong, formatTime, relativeDay } from '../lib/dates';
import { suggestDayPlan, overlapsDayPlan, withDayPlanTime, type DayPlan, type DayPlanBlock, type DayPlanEvent } from '../lib/day-plan';
import { commit, state } from '../lib/store';
import { todayOverview } from '../lib/tasks';
import { openTask, planOpen } from '../lib/ui-state';
import { Button, Dialog, IconButton } from '../ui/primitives';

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

  useEffect(() => {
    setLoading(true);
    const timer = setTimeout(() => {
      setPlan(suggestDayPlan(tasks, events, now, {}, revision % 2 === 1));
      setLoading(false);
    }, 140);
    return () => clearTimeout(timer);
  }, [taskKey, eventKey, now, revision]);

  const close = () => { planOpen.value = false; };
  const rawTaskBlocks = plan ? [...plan.blocks.filter((block) => block.kind === 'task'), ...plan.unscheduled] : [];
  const taskBlocks = rawTaskBlocks.map((block) => (block.id in editedTimes ? withDayPlanTime(block, editedTimes[block.id] ?? null) : block));
  const fixedBlocks = plan?.blocks.filter((block) => block.kind === 'event') ?? [];
  const scheduled = [...fixedBlocks, ...taskBlocks.filter((block) => block.startAt != null)].sort((a, b) => (a.startAt ?? 0) - (b.startAt ?? 0));
  const unscheduled = taskBlocks.filter((block) => block.startAt == null);
  const totalMinutes = plan ? rawTaskBlocks.reduce((sum, block) => sum + block.durationMin, 0) : tasks.reduce((sum, task) => sum + (task.estimateMin ?? 30), 0);

  const applyPlan = () => {
    const applied = new Map(taskBlocks.filter((block) => block.startAt != null && block.taskId).map((block) => [block.taskId as string, block.startAt as number]));
    if (applied.size === 0) return;
    commit('Plan applied', (draft) => {
      for (const task of draft.tasks) {
        const startAt = applied.get(task.id);
        if (startAt == null) continue;
        task.startAt = startAt;
        task.plannedFor = today;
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
    <Dialog
      open
      onClose={close}
      title="Plan my day"
      description={`${formatDateLong(now)} · ${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'} · ${durationText(totalMinutes)}`}
      hideTitle
      className="plan-dialog max-w-[540px]"
      footer={
        <div class="flex w-full items-center justify-between gap-3">
          <Button onClick={close} class="h-10 px-4">Cancel</Button>
          <div class="flex items-center gap-2">
            <Button onClick={() => { setEditedTimes({}); setRevision((value) => value + 1); }} class="h-10 px-4">Regenerate</Button>
            <Button variant="primary" onClick={applyPlan} disabled={loading || !taskBlocks.some((block) => block.startAt != null && block.taskId)} class="h-10 px-4">Apply plan</Button>
          </div>
        </div>
      }
    >
      <div class="flex h-full flex-col p-[30px]">
        <div class="flex items-start justify-between gap-4">
          <div>
            <h2 class="text-[26px] leading-tight font-bold tracking-[-0.03em]">Plan my day</h2>
            <p class="mt-2 text-sm text-secondary">{formatDateLong(now)} · {tasks.length} {tasks.length === 1 ? 'task' : 'tasks'} · {durationText(totalMinutes)}</p>
          </div>
          <IconButton icon="x" label="Close plan" onClick={close} class="size-9 shrink-0 rounded-full" />
        </div>

        <div class="mt-7 flex items-center justify-between gap-3">
          <h3 class="text-lg font-semibold">Suggested schedule</h3>
          <button type="button" class="rounded-sm px-2 py-1 text-sm font-semibold text-accent hover:bg-hover" aria-pressed={editing} onClick={() => setEditing(!editing)}>
            {editing ? 'Done editing' : 'Edit times'}
          </button>
        </div>

        <div class="mt-3 min-h-0 flex-1 overflow-y-auto">
          {loading ? (
            <div class="space-y-3" role="status" aria-label="Computing suggested plan" aria-busy="true">
              {[0, 1, 2].map((row) => <div key={row} class="h-[68px] animate-shimmer rounded-md border border-divider bg-elevated" />)}
            </div>
          ) : tasks.length === 0 ? (
            <div class="flex min-h-40 items-center justify-center text-center text-sm font-medium text-secondary">You're all set for today.</div>
          ) : (
            <>
              <ul class="space-y-[11px]">
                {scheduled.map((block) => (
                  <PlanBlockRow
                    key={block.id}
                    block={block}
                    editing={editing}
                    categoryColor={planCategoryColor(block.categoryId)}
                    timeOptions={block.kind === 'task' ? availableStartTimes(block) : []}
                    onTimeChange={setTime}
                    onOpen={block.taskId ? () => { close(); openTask(block.taskId as string); } : undefined}
                  />
                ))}
              </ul>
              {unscheduled.length > 0 && (
                <div class="mt-4 rounded-md border border-divider bg-elevated p-3">
                  <p class="text-[11px] font-semibold tracking-[0.1em] text-secondary">UNSCHEDULED</p>
                  <ul class="mt-2 space-y-2">
                    {unscheduled.map((block) => (
                      <li key={block.id} class="flex items-center gap-3">
                        <span class="min-w-0 flex-1 truncate text-sm font-semibold">{block.title}</span>
                        <span class="text-xs text-secondary">{durationText(block.durationMin)}</span>
                        {editing && <PlanTimePicker block={block} options={availableStartTimes(block)} onTimeChange={setTime} />}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </div>
        <p class="mt-4 text-[13px] text-secondary">Your calendar stays unchanged until you apply the plan.</p>
      </div>
    </Dialog>
  );
}

function PlanBlockRow({ block, editing, categoryColor, timeOptions, onTimeChange, onOpen }: { block: DayPlanBlock; editing: boolean; categoryColor: string; timeOptions: number[]; onTimeChange: (id: string, value: string) => void; onOpen?: () => void }) {
  const dueText = block.dueAt == null ? '' : block.allDay ? relativeDay(block.dueAt) : formatTime(block.dueAt);
  const taskBlock = block.kind === 'task';
  return (
    <li class={`relative flex min-h-[68px] items-center gap-3 overflow-hidden rounded-md border px-3 py-2.5 ${taskBlock ? 'border-[var(--highlight-border)] bg-[var(--highlight)]' : 'border-divider bg-surface'}`}>
      <span class="absolute inset-y-3 left-0 w-[3px] rounded-r-full" style={{ backgroundColor: categoryColor }} />
      <div class="w-[90px] shrink-0 pl-1">
        {editing && taskBlock ? <PlanTimePicker block={block} options={timeOptions} onTimeChange={onTimeChange} /> : <span class={`text-sm font-semibold tabular-nums ${taskBlock ? 'text-accent' : 'text-secondary'}`}>{block.startAt == null ? 'Unscheduled' : formatTime(block.startAt)}</span>}
      </div>
      <div class="min-w-0 flex-1">
        {onOpen ? <button type="button" onClick={onOpen} class="block max-w-full truncate text-left text-[15px] font-semibold hover:text-accent">{block.title}</button> : <p class="truncate text-[15px] font-semibold">{block.title}</p>}
        <p class="mt-0.5 truncate text-[13px] text-secondary">
          {block.kind === 'event' ? `Calendar event · ${durationText(block.durationMin)}` : `${durationText(block.durationMin)}${dueText ? ` · Due ${dueText}` : ''}`}
          {block.mightBeLate && <span class="ml-2 font-medium text-[var(--priority-high)]">Might be late</span>}
        </p>
      </div>
    </li>
  );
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
  const name = category?.name.toLowerCase() ?? '';
  if (name.includes('work')) return 'var(--category-work)';
  if (name.includes('product')) return 'var(--category-product)';
  if (name.includes('personal')) return 'var(--category-personal)';
  if (category?.color === 'blue') return 'var(--category-work)';
  if (category?.color === 'violet') return 'var(--category-product)';
  if (category?.color === 'amber' || category?.color === 'teal') return 'var(--category-personal)';
  return 'var(--accent)';
}

function durationText(minutes: number) {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return remainder ? `${hours} hr ${remainder} min` : `${hours} hr`;
}
