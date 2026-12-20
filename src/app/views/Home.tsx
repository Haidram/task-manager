import { useState } from 'preact/hooks';
import { ParsePreview, parsedToDraft } from '../components/QuickAdd';
import { ReschedulePicker } from '../components/ReschedulePicker';
import { TaskMenu } from '../components/TaskItems';
import { dateKey, formatDateLong, formatDuration, formatDueShort, formatTime, formatTimeShort } from '../lib/dates';
import { MOBILE_QUERY } from '../lib/mobile';
import { parseQuickAdd } from '../lib/nlp';
import { completeTask, createTask, liveTasks, rescheduleTo, setStatus, state, truncate } from '../lib/store';
import { isDone, isOverdue, sortTasks, todayOverview } from '../lib/tasks';
import { PRIORITY_LABEL, type Task } from '../lib/types';
import { openTask, planOpen } from '../lib/ui-state';
import { Icon } from '../ui/icons';
import { Button, Card, CardHeader, CompleteToggle, categoryColorVar, EmptyState, useMedia } from '../ui/primitives';

function greeting(hour: number) {
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

export function Home() {
  // Phones get the single-column layout from the mobile design; tablet and desktop keep the dashboard.
  return useMedia(MOBILE_QUERY) ? <MobileHome /> : <DesktopHome />;
}

function DesktopHome() {
  const s = state.value;
  const now = Date.now();
  const tasks = liveTasks.value;
  const today = todayOverview(tasks, now, s.settings.dailyCapacityMin);
  const [prioritySort, setPrioritySort] = useState(true);
  const remaining = sortTasks(today.remaining, prioritySort ? 'priority' : 'due');
  const completed = [...today.doneToday].sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0));
  const schedule = tasks
    .filter((task) => !isDone(task) && (task.startAt ?? task.dueAt) != null && dateKey((task.startAt ?? task.dueAt) as number) === dateKey(now))
    .sort((a, b) => ((a.startAt ?? a.dueAt) as number) - ((b.startAt ?? b.dueAt) as number));
  const firstName = s.profile.name.trim().split(/\s+/)[0] || 'there';
  const dueToday = tasks.filter((task) => !isDone(task) && task.dueAt != null && dateKey(task.dueAt) === dateKey(now));
  const overdue = today.overdue.length;

  return (
    <div class="space-y-5 pb-8">
      <div class="flex flex-wrap items-end justify-between gap-4 pt-4">
        <div>
          <p class="text-[13px] font-medium text-secondary">{formatDateLong(now)}</p>
          <h1 class="mt-1 text-[31px] leading-tight font-bold tracking-[-0.035em]">{greeting(new Date(now).getHours())}, {firstName}</h1>
        </div>
        <Button variant="primary" icon="sparkles" class="h-[46px] rounded-sm px-5" onClick={() => (planOpen.value = true)}>Plan my day</Button>
      </div>

      <InlineQuickAdd />

      <div class="grid items-start gap-5 lg:grid-cols-[minmax(0,1.9fr)_minmax(300px,1fr)]">
        <Card class="overflow-hidden">
          <CardHeader title="Today's tasks" action={<div class="flex items-center gap-3"><span class="text-[13px] text-secondary">{remaining.length} remaining</span><button type="button" onClick={() => setPrioritySort(!prioritySort)} class="rounded-sm border border-divider bg-elevated px-3 py-2 text-xs font-medium text-secondary hover:bg-hover">{prioritySort ? 'Priority ↓' : 'Due date ↑'}</button></div>} />
          {remaining.length ? (
            <ul class="space-y-2 px-4 pb-4 lg:pt-4">
              {remaining.map((task, index) => <TodayTask key={task.id} task={task} featured={index === 0} />)}
            </ul>
          ) : <EmptyState icon="check" title="All clear for today" body="Add a task or enjoy the breathing room." />}
          <div class="border-t border-divider">
            <div class="flex items-center gap-2 px-5 py-3 text-sm font-semibold"><span>Completed</span><span class="text-secondary">{completed.length}</span></div>
            {completed.length ? <ul class="px-4 pb-3">{completed.map((task) => <TodayTask key={task.id} task={task} completed />)}</ul> : <p class="px-5 pb-4 text-xs text-secondary">Completed tasks will appear here.</p>}
          </div>
        </Card>

        <div class="space-y-5">
          <Card>
            <CardHeader title="Daily progress" action={<span class="text-[26px] leading-none font-semibold text-accent">{today.progress.total ? `${Math.round((today.progress.done / today.progress.total) * 100)}%` : '0%'}</span>} />
            <div class="px-5 pb-5">
              <p class="text-[13px] text-secondary">{today.progress.done} of {today.progress.total} tasks completed today</p>
              <div class="mt-4 h-2 overflow-hidden rounded-full bg-hover" role="progressbar" aria-label="Today's tasks completed" aria-valuemin={0} aria-valuemax={100} aria-valuenow={today.progress.total ? Math.round(today.progress.done / today.progress.total * 100) : 0}>
                <div class="h-full rounded-full bg-brand transition-[width] duration-300" style={{ width: `${today.progress.total ? Math.round(today.progress.done / today.progress.total * 100) : 0}%` }} />
              </div>
              <div class="mt-4 flex justify-between text-xs text-secondary"><span>{dueToday.length} due today</span><span>{overdue} overdue</span></div>
            </div>
          </Card>

          <Card>
            <CardHeader title="Today's schedule" action={<a href="/app/calendar" class="text-sm font-semibold text-accent hover:underline">Calendar →</a>} />
            {schedule.length ? <ul class="divide-y divide-divider px-5">{schedule.slice(0, 6).map((task) => <ScheduleRow key={task.id} task={task} />)}</ul> : <p class="px-5 pb-5 text-sm text-secondary">Nothing scheduled today. Add a due time to see it here.</p>}
          </Card>
        </div>
      </div>
    </div>
  );
}

function InlineQuickAdd() {
  const [text, setText] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [priority, setPriority] = useState('');
  const s = state.value;
  const parsed = parseQuickAdd(text, { categories: s.categories, members: s.members });
  return <form class="rounded-md border border-divider bg-elevated px-3 py-1.5 transition-[border-color,box-shadow] focus-within:border-accent focus-within:shadow-[0_0_0_3px_color-mix(in_oklab,var(--ring),transparent_82%)]" autocomplete="off" onSubmit={(e) => { e.preventDefault(); if (!parsed.title) return; const draft = parsedToDraft(parsed); if (dueDate) { draft.dueAt = new Date(`${dueDate}T12:00:00`).getTime(); draft.allDay = true; } if (priority) draft.priority = priority as Task['priority']; createTask(draft); setText(''); setDueDate(''); setPriority(''); }}>
    <div class="flex min-h-11 items-center gap-2"><Icon name="plus" size={18} class="text-secondary" /><label for="home-quick-add" class="sr-only">Add a task</label><input id="home-quick-add" name="quick-add" class="h-10 min-w-0 flex-1 bg-transparent text-sm placeholder:text-mute focus-visible:outline-none" placeholder="Add a task…" value={text} onInput={(e) => setText(e.currentTarget.value)} /><label class="sr-only" for="home-quick-date">Due date</label><input id="home-quick-date" type="date" aria-label="Due date" class="hidden h-8 w-[116px] rounded-sm border border-divider bg-elevated px-2 text-xs text-secondary sm:block" value={dueDate} onInput={(e) => setDueDate(e.currentTarget.value)} /><label class="sr-only" for="home-quick-priority">Priority</label><select id="home-quick-priority" aria-label="Priority" class="hidden h-8 rounded-sm border border-divider bg-elevated px-2 text-xs text-secondary sm:block" value={priority} onChange={(e) => setPriority(e.currentTarget.value)}><option value="">Priority</option><option value="urgent">Urgent</option><option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option></select><Button size="sm" variant="primary" type="submit" disabled={!parsed.title} class="rounded-sm px-4">Add</Button></div>
    {text.trim() && parsed.tokens.length > 0 && <div class="pb-2 pl-8" aria-live="polite"><ParsePreview parsed={parsed} /></div>}
  </form>;
}

function TodayTask({ task, featured = false, completed = false }: { task: Task; featured?: boolean; completed?: boolean }) {
  const category = task.categoryId ? state.value.categories.find((item) => item.id === task.categoryId)?.name : 'Uncategorized';
  const time = task.dueAt == null ? (completed && task.completedAt != null ? `Completed ${formatTime(task.completedAt)}` : 'No due time') : `Due ${formatTime(task.dueAt)}`;
  const priorityColor = task.priority === 'urgent' || task.priority === 'high' ? 'text-[var(--priority-high)]' : task.priority === 'medium' ? 'text-[var(--priority-medium)]' : 'text-secondary';
  return <li class={`rounded-sm border p-3 ${featured && !completed ? 'border-[var(--highlight-border)] bg-[var(--highlight)]' : 'border-transparent bg-transparent hover:bg-hover/50'}`}>
    {featured && !completed && <p class="mb-2 text-[11px] font-semibold tracking-[0.12em] text-accent">UP NEXT</p>}
    <div class="flex items-center gap-3"><CompleteToggle task={task} onToggle={() => completeTask(task.id)} />
      <button type="button" class={`min-w-0 flex-1 truncate text-left text-sm font-semibold hover:text-accent ${completed ? 'text-secondary line-through' : ''}`} onClick={() => openTask(task.id)}>{task.title}</button>
      {!completed && <span class={`hidden text-xs font-medium sm:inline ${priorityColor}`}>{task.priority}</span>}
      {!completed && <Button size="sm" variant={featured ? 'primary' : 'secondary'} class="h-8" onClick={() => setStatus(task.id, 'in_progress')}>▷ Start</Button>}
      <TaskMenu task={task} />
    </div>
    <p class="mt-1 pl-8 text-xs text-secondary">{category} · {time}{completed && task.completedAt != null ? '' : ''}</p>
  </li>;
}

function ScheduleRow({ task }: { task: Task }) {
  const at = (task.startAt ?? task.dueAt) as number;
  const category = task.categoryId ? state.value.categories.find((item) => item.id === task.categoryId) : null;
  const color = category ? categoryColorVar(category) : 'var(--accent)';
  return <li class="flex items-center gap-3 py-3"><span class="w-[68px] shrink-0 text-xs tabular-nums text-secondary">{formatTime(at)}</span><span class="h-10 w-[3px] shrink-0 rounded-full" style={{ backgroundColor: color }} /><span class="min-w-0 flex-1"><span class="block truncate text-sm font-semibold">{task.title}</span><span class="text-xs text-secondary">{formatDuration(task.estimateMin ?? 30)}</span></span></li>;
}

/* ---------------- Phone layout (Mobile UI v4, frame 01) ---------------- */

/** Rows shown under Today's tasks before "View all". */
const MOBILE_TODAY_LIMIT = 5;

/** Today's timed items: the same selection the desktop "Today's schedule" card uses. */
function todaysSchedule(tasks: Task[], now: number) {
  return tasks
    .filter((task) => !isDone(task) && (task.startAt ?? task.dueAt) != null && dateKey((task.startAt ?? task.dueAt) as number) === dateKey(now))
    .sort((a, b) => ((a.startAt ?? a.dueAt) as number) - ((b.startAt ?? b.dueAt) as number));
}

function MobileHome() {
  const s = state.value;
  const now = Date.now();
  const tasks = liveTasks.value;
  const today = todayOverview(tasks, now, s.settings.dailyCapacityMin);
  // Same ordering as the desktop list's default (priority first).
  const remaining = sortTasks(today.remaining, 'priority');
  const completed = [...today.doneToday].sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0));
  const schedule = todaysSchedule(tasks, now);
  const firstName = s.profile.name.trim().split(/\s+/)[0] || 'there';
  const { done, total } = today.progress;
  // An empty day shows 0% rather than dividing by zero.
  const percent = total > 0 ? Math.round((done / total) * 100) : 0;
  const [upNext, ...rest] = remaining;
  const shown = rest.slice(0, MOBILE_TODAY_LIMIT - 1);

  return (
    <div class="space-y-6 pt-1">
      <div>
        <p class="text-[15px] text-secondary">{formatDateLong(now)}</p>
        <h1 class="mt-1 text-[30px] leading-[1.15] font-bold tracking-[-0.035em] [overflow-wrap:anywhere]">
          {greeting(new Date(now).getHours())}, {firstName}
        </h1>
      </div>

      <button
        type="button"
        onClick={() => (planOpen.value = true)}
        class="flex h-11 w-full items-center justify-center gap-2 rounded-[12px] bg-accent-soft text-[15px] font-semibold text-accent transition-colors hover:bg-[color-mix(in_oklab,var(--accent-soft),var(--accent)_12%)]"
      >
        Plan my day
      </button>

      <section aria-label="Today’s progress" class="rounded-md border border-divider bg-elevated px-4 py-4">
        <div class="flex items-baseline justify-between gap-3">
          <p class="text-[17px] font-semibold tracking-[-0.01em] tabular-nums">{total > 0 ? `${done} of ${total} ${total === 1 ? 'task' : 'tasks'} done` : 'No tasks for today yet'}</p>
          <p class="text-[17px] font-bold text-accent tabular-nums">{percent}%</p>
        </div>
        <div
          class="mt-4 h-2 overflow-hidden rounded-full bg-hover"
          role="progressbar"
          aria-label="Today’s tasks completed"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
        >
          <div class="h-full rounded-full bg-brand transition-[width] duration-300" style={{ width: `${percent}%` }} />
        </div>
      </section>

      <section aria-labelledby="m-today-heading">
        <div class="mb-3 flex items-center justify-between gap-3">
          <h2 id="m-today-heading" class="text-[20px] font-bold tracking-[-0.02em]">Today’s tasks</h2>
          <a href="/app/tasks" class="inline-flex min-h-11 items-center gap-0.5 text-[15px] font-semibold text-accent">
            View all
            <Icon name="chevronRight" size={16} />
          </a>
        </div>
        {upNext ? (
          <ul class="space-y-3">
            <MobileTaskRow task={upNext} upNext now={now} />
            {shown.map((task) => (
              <MobileTaskRow key={task.id} task={task} now={now} />
            ))}
            {rest.length > shown.length && (
              <li>
                <a href="/app/tasks" class="flex min-h-11 items-center justify-center rounded-md border border-divider text-sm font-semibold text-accent">
                  {rest.length - shown.length} more today
                </a>
              </li>
            )}
          </ul>
        ) : (
          <p class="rounded-md border border-divider bg-elevated px-4 py-5 text-[15px] text-secondary">
            {completed.length ? 'All done for today. Nice work.' : 'Nothing due today. Tap + to add a task.'}
          </p>
        )}
        {completed.length > 0 && (
          <details class="group mt-3 rounded-md border border-divider bg-elevated">
            <summary class="flex min-h-11 cursor-pointer list-none items-center gap-2 px-4 text-[15px] font-semibold [&::-webkit-details-marker]:hidden">
              Completed <span class="text-secondary tabular-nums">· {completed.length}</span>
              <Icon name="chevronDown" size={16} class="ml-auto text-secondary transition-transform group-open:rotate-180" />
            </summary>
            <ul class="divide-y divide-divider border-t border-divider">
              {completed.map((task) => (
                <li key={task.id} class="flex items-center gap-3 px-4 py-2">
                  <CompleteToggle task={task} onToggle={() => completeTask(task.id)} class={TOGGLE_HIT} />
                  <button type="button" class="min-h-11 min-w-0 flex-1 truncate text-left text-[15px] text-secondary line-through" onClick={() => openTask(task.id)}>
                    {task.title}
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>

      <section aria-labelledby="m-schedule-heading">
        <div class="mb-3 flex items-center justify-between gap-3">
          <h2 id="m-schedule-heading" class="text-[20px] font-bold tracking-[-0.02em]">Schedule</h2>
          <a href="/app/calendar" class="inline-flex min-h-11 items-center gap-0.5 text-[15px] font-semibold text-accent">
            Calendar
            <Icon name="chevronRight" size={16} />
          </a>
        </div>
        {schedule.length ? (
          <ul class="space-y-2">
            {schedule.slice(0, 6).map((task) => (
              <MobileScheduleRow key={task.id} task={task} />
            ))}
          </ul>
        ) : (
          <p class="rounded-md border border-divider bg-elevated px-4 py-4 text-[15px] text-secondary">Nothing scheduled today.</p>
        )}
      </section>
    </div>
  );
}

/** Keeps the 22px ring but gives it a 44px touch target. */
const TOGGLE_HIT = "size-[22px] before:absolute before:-inset-[11px] before:content-['']";

function dueText(task: Task, now: number): string {
  if (task.dueAt == null) return '';
  if (isOverdue(task, now)) return `Overdue · ${formatDueShort(task.dueAt, task.allDay, now)}`;
  if (dateKey(task.dueAt) === dateKey(now)) return task.allDay ? 'Due today' : `Due ${formatTimeShort(task.dueAt)}`;
  return `Due ${formatDueShort(task.dueAt, task.allDay, now)}`;
}

function MobileTaskRow({ task, upNext = false, now }: { task: Task; upNext?: boolean; now: number }) {
  const category = task.categoryId ? state.value.categories.find((item) => item.id === task.categoryId) : null;
  const due = dueText(task, now);
  const overdue = task.dueAt != null && isOverdue(task, now);
  const meta = [category?.name ?? null, due || null, task.priority === 'urgent' || task.priority === 'high' ? PRIORITY_LABEL[task.priority] : null].filter(Boolean).join(' · ');
  const started = task.status === 'in_progress';
  return (
    <li class={`rounded-md border px-4 pt-3 pb-4 ${upNext ? 'border-[var(--highlight-border)] bg-[var(--highlight)]' : 'border-divider bg-elevated'}`}>
      {upNext && <p class="mb-2 text-[12px] font-bold tracking-[0.08em] text-accent">UP NEXT</p>}
      <div class="flex items-start gap-3">
        <span class="flex h-11 shrink-0 items-center">
          <CompleteToggle task={task} onToggle={() => completeTask(task.id)} class={TOGGLE_HIT} />
        </span>
        <div class="min-w-0 flex-1 py-2.5">
          <button type="button" class="block w-full text-left text-[17px] leading-snug font-semibold tracking-[-0.01em] [overflow-wrap:anywhere]" onClick={() => openTask(task.id)}>
            {task.title}
          </button>
          {meta && (
            <p
              class={`mt-1 text-[15px] [overflow-wrap:anywhere] ${overdue ? 'text-danger' : upNext ? 'text-ink/85' : ''}`}
              style={!overdue && !upNext && category ? { color: categoryColorVar(category) } : undefined}
            >
              {meta}
            </p>
          )}
        </div>
        <TaskMenu task={task} size="md" sheet triggerClass="-mr-2 size-11 shrink-0" />
      </div>
      {upNext && (
        <div class="mt-3 grid grid-cols-2 gap-3">
          {started ? (
            <button type="button" class={UP_NEXT_PRIMARY} onClick={() => completeTask(task.id)}>
              Mark done
            </button>
          ) : (
            <button type="button" class={UP_NEXT_PRIMARY} onClick={() => setStatus(task.id, 'in_progress')}>
              Start task
            </button>
          )}
          <ReschedulePicker
            sheet
            label={`Reschedule “${task.title}”`}
            triggerClass="h-11 rounded-[12px] border border-divider bg-surface text-[15px] font-semibold text-ink transition-colors hover:bg-hover"
            onPick={(day, when) => rescheduleTo([task.id], day.getTime(), `Rescheduled “${truncate(task.title)}” to ${when}`)}
            onCustom={() => openTask(task.id)}
          />
        </div>
      )}
    </li>
  );
}

const UP_NEXT_PRIMARY = 'h-11 rounded-[12px] bg-brand text-[15px] font-semibold text-on-inverse transition-colors hover:bg-brand-hover';

function MobileScheduleRow({ task }: { task: Task }) {
  const at = (task.startAt ?? task.dueAt) as number;
  // A real start–end interval when there is one, otherwise the task's estimate.
  const minutes = task.startAt != null && task.dueAt != null && task.dueAt > task.startAt ? Math.round((task.dueAt - task.startAt) / 60_000) : task.estimateMin;
  return (
    <li>
      <button type="button" onClick={() => openTask(task.id)} class="flex min-h-14 w-full items-center gap-4 rounded-md border border-divider bg-elevated px-4 py-3 text-left transition-colors hover:bg-hover">
        <span class="w-[60px] shrink-0 text-[15px] text-[var(--info)] tabular-nums">{task.allDay ? 'All day' : formatTimeShort(at)}</span>
        <span class="min-w-0 flex-1 text-[15px] [overflow-wrap:anywhere]">{task.title}</span>
        {minutes != null && minutes > 0 && <span class="shrink-0 text-[13px] font-medium text-secondary tabular-nums">{minutes < 60 ? `${minutes} min` : formatDuration(minutes)}</span>}
      </button>
    </li>
  );
}
