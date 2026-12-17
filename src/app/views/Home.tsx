import { useState } from 'preact/hooks';
import { ParsePreview, parsedToDraft } from '../components/QuickAdd';
import { TaskMenu } from '../components/TaskItems';
import { dateKey, formatDateLong, formatDuration, formatTime } from '../lib/dates';
import { parseQuickAdd } from '../lib/nlp';
import { completeTask, createTask, liveTasks, setStatus, state } from '../lib/store';
import { isDone, sortTasks, todayOverview } from '../lib/tasks';
import type { Task } from '../lib/types';
import { openTask, planOpen } from '../lib/ui-state';
import { Icon } from '../ui/icons';
import { Button, Card, CardHeader, CompleteToggle, EmptyState } from '../ui/primitives';

function greeting(hour: number) {
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

export function Home() {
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
            <ul class="space-y-2 px-4 pb-4">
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
  const category = (task.categoryId ? state.value.categories.find((item) => item.id === task.categoryId)?.name : '')?.toLowerCase() ?? '';
  const color = category.includes('work') ? 'var(--category-work)' : category.includes('product') ? 'var(--category-product)' : category.includes('personal') ? 'var(--category-personal)' : 'var(--accent)';
  return <li class="flex items-center gap-3 py-3"><span class="w-[68px] shrink-0 text-xs tabular-nums text-secondary">{formatTime(at)}</span><span class="h-10 w-[3px] shrink-0 rounded-full" style={{ backgroundColor: color }} /><span class="min-w-0 flex-1"><span class="block truncate text-sm font-semibold">{task.title}</span><span class="text-xs text-secondary">{formatDuration(task.estimateMin ?? 30)}</span></span></li>;
}
