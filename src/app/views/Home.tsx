import './home-mobile.css';
import { useState } from 'preact/hooks';
import { ParsePreview, parsedToDraft } from '../components/QuickAdd';
import { ProfileMenu } from '../components/HeaderMenus';
import { TaskMenu } from '../components/TaskItems';
import { addDays, DAY, dateKey, formatDateLong, formatDuration, formatTime, startOfDay, startOfWeek } from '../lib/dates';
import { MOBILE_QUERY } from '../lib/mobile';
import { parseQuickAdd } from '../lib/nlp';
import { completeTask, createTask, liveTasks, setStatus, state } from '../lib/store';
import { computeInsights, EMPTY_FILTER, isDone, matchesFilter, sortTasks, todayOverview } from '../lib/tasks';
import { PRIORITY_LABEL, type Task } from '../lib/types';
import { openQuickAdd, openTask, planOpen } from '../lib/ui-state';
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

const MOBILE_TODAY_LIMIT = 3;

function MobileHome() {
  const { profile, settings } = state.value;
  const now = Date.now();
  const tasks = liveTasks.value;
  const today = todayOverview(tasks, now, settings.dailyCapacityMin);
  const { done, total, ratio } = today.progress;
  const firstName = profile.name.trim().split(/\s+/)[0] || 'there';

  const tomorrow = dateKey(addDays(now, 1));
  const upcomingFilter = { ...EMPTY_FILTER, due: 'custom' as const, from: tomorrow };
  const upcoming = tasks.filter((task) => matchesFilter(task, upcomingFilter, now)).length;
  const upcomingHref = `/app/tasks?status=open&due=custom&from=${tomorrow}`;

  const weekStart = startOfWeek(now, settings.weekStart);
  const days = Math.round((startOfDay(now).getTime() - weekStart.getTime()) / DAY) + 1;
  const { completionRate } = computeInsights(tasks, days, now, settings.weekStart);
  const metrics = [
    { label: 'Today', value: total, tone: 'today' },
    { label: 'Upcoming', value: upcoming, tone: 'upcoming' },
    { label: 'Overdue', value: today.overdue.length, tone: 'overdue' },
    { label: 'This Week', value: `${Math.round((completionRate ?? 0) * 100)}%`, tone: 'week' },
  ];

  const remaining = sortTasks(today.remaining, 'priority');
  const completed = [...today.doneToday].sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0));
  const shown = [...completed.slice(0, 1), ...remaining, ...completed.slice(1)].slice(0, MOBILE_TODAY_LIMIT);
  const percent = Math.round((ratio ?? 0) * 100);

  return (
    <div class="mobile-home">
      <div class="flex items-center justify-between gap-2">
        <div class="min-w-0">
          <p class="text-[clamp(18px,5.65vw,22px)] leading-tight font-bold tracking-tight [overflow-wrap:anywhere]">
            {greeting(new Date(now).getHours())}, {firstName} <span aria-hidden="true">👋</span>
          </p>
          <p class="mt-1 text-sm text-secondary">Here’s your focus for today.</p>
        </div>
        <ProfileMenu />
      </div>

      <dl aria-label="Productivity summary" class="mobile-home-metrics">
        {metrics.map(({ label, value, tone }) => (
          <div key={label} data-tone={tone}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>

      <Card class="mobile-home-card">
        <div class="relative">
          <h2 class="pr-11 text-lg leading-tight font-bold tracking-tight">Today's Tasks</h2>
          <a href="/app/tasks" aria-label="View all tasks" class="absolute -top-3 -right-3 grid size-11 place-items-center rounded-lg hover:bg-hover">
            <Icon name="chevronRight" size={19} />
          </a>
          <p class="mt-1 text-sm text-secondary">{done} of {total} completed</p>
          <div class="mobile-home-progress" role="progressbar" aria-label="Today's tasks completed" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
            <div style={{ width: `${percent}%` }} />
          </div>
        </div>
        {shown.length ? (
          <ul class="mt-3 divide-y divide-divider border-t border-divider">
            {shown.map((task) => <MobileTaskRow key={task.id} task={task} />)}
          </ul>
        ) : (
          <p class="mt-3 border-t border-divider pt-3 text-sm text-secondary">No tasks for today yet.</p>
        )}
      </Card>

      <Card class="mobile-home-card">
        <h2 class="mb-2.5 text-lg leading-tight font-bold tracking-tight">Quick Actions</h2>
        <div class="mobile-home-actions">
          <button type="button" data-home-add onClick={() => openQuickAdd()}><Icon name="plus" size={20} /> Add Task</button>
          <button type="button" onClick={() => (planOpen.value = true)}><Icon name="calendar" size={20} /> Plan My Day</button>
          <a href={upcomingHref}><Icon name="clock" size={20} /> Upcoming</a>
          <a href="/app/insights"><Icon name="insights" size={20} /> Insights</a>
        </div>
      </Card>
    </div>
  );
}

function MobileTaskRow({ task }: { task: Task }) {
  const category = state.value.categories.find((item) => item.id === task.categoryId);
  const at = task.startAt ?? task.dueAt;
  const time = at == null ? 'No scheduled time' : task.allDay ? 'All day' : formatTime(at);
  const done = isDone(task);
  return (
    <li class="mobile-home-task">
      <span class="mobile-home-category" aria-hidden="true" style={{ backgroundColor: category ? categoryColorVar(category) : 'var(--divider)' }} />
      <CompleteToggle task={task} onToggle={() => completeTask(task.id)} neutral class="mobile-home-check" />
      <button type="button" class="min-w-0 flex-1 py-1 text-left" onClick={() => openTask(task.id)}>
        <span class={`block truncate text-sm ${done ? 'text-secondary line-through' : 'font-semibold'}`}>{task.title}</span>
        <span class="mt-0.5 block truncate text-xs text-secondary">{category?.name ?? 'Uncategorized'} · {time}</span>
      </button>
      {!done && (
        <span class="mobile-home-priority" data-priority={task.priority} title={`${PRIORITY_LABEL[task.priority]} priority`}>
          <TaskMenu task={task} sheet triggerClass="mobile-home-priority-button" triggerIcon={task.priority === 'high' || task.priority === 'urgent' ? 'flag' : 'circle'} />
          <span class="sr-only">{PRIORITY_LABEL[task.priority]} priority</span>
        </span>
      )}
    </li>
  );
}