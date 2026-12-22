import './home-mobile.css';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { eventSource } from '../../lib/calendar';
import { ProfileMenu } from '../components/HeaderMenus';
import { TaskMenu } from '../components/TaskItems';
import { CALENDAR_PREFIX } from '../lib/calendar-cache';
import { cachedUpcomingEvents } from '../lib/calendar-client';
import { useCalendarPreferences, calendarSource } from '../lib/calendar-preferences';
import { calendarEpoch, calendarUser } from '../lib/calendar-privacy';
import { providerName } from '../lib/calendar-view';
import { addDays, dateKey, formatDueShort, formatTime, startOfDay, startOfWeek } from '../lib/dates';
import { deadlineGroups } from '../lib/insights-local';
import { MOBILE_QUERY } from '../lib/mobile';
import { categoriesById, completeTask, liveTasks, state } from '../lib/store';
import { anchorTime, EMPTY_FILTER, isDone, isFocusTask, isOverdue, matchesFilter, sortTasks, todayOverview } from '../lib/tasks';
import { PRIORITY_LABEL, type Task } from '../lib/types';
import { openQuickAdd, openTask, planOpen } from '../lib/ui-state';
import { Icon, type IconName } from '../ui/icons';
import { Card, CompleteToggle, categoryColorVar, useMedia } from '../ui/primitives';

const TODAY_LIMIT = 3;
const FOCUS_LIMIT = 2;
const SCHEDULE_LIMIT = 3;
const dashboardDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'full' });

function greeting(hour: number) {
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

export function Home() {
  const mobile = useMedia(MOBILE_QUERY);
  const { profile, settings } = state.value;
  const now = Date.now();
  const tasks = liveTasks.value;
  const today = todayOverview(tasks, now, settings.dailyCapacityMin);
  const { done, total, ratio } = today.progress;
  const firstName = profile.name.trim().split(/\s+/)[0] || 'there';

  const tomorrow = addDays(startOfDay(now), 1);
  const upcomingFilter = { ...EMPTY_FILTER, due: 'custom' as const, from: dateKey(tomorrow) };
  const upcoming = tasks.filter((task) => matchesFilter(task, upcomingFilter, now)).length;
  const upcomingHref = `/app/tasks?status=open&due=custom&from=${upcomingFilter.from}`;

  const weekStart = startOfWeek(now, settings.weekStart).getTime();
  const week = deadlineGroups(tasks, weekStart, tomorrow.getTime(), now);
  const weekDone = week.onTime.length + week.late.length;
  const weekPercent = week.passed ? Math.round(weekDone / week.passed * 100) : 0;
  const metrics: { label: string; value: number | string; tone: string; icon: IconName; href: string }[] = [
    { label: 'Today', value: total, tone: 'today', icon: 'calendar', href: '/app/tasks?due=today-plan' },
    { label: 'Upcoming', value: upcoming, tone: 'upcoming', icon: 'layers', href: upcomingHref },
    { label: 'Overdue', value: today.overdue.length, tone: 'overdue', icon: 'alert', href: '/app/tasks?status=open&due=overdue' },
    { label: 'This Week', value: `${weekPercent}%`, tone: 'week', icon: 'target', href: '/app/tasks?due=week' },
  ];

  const remaining = sortTasks(today.remaining, 'priority');
  const completed = [...today.doneToday].sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0));
  const shown = [...completed.slice(0, 1), ...remaining, ...completed.slice(1)].slice(0, TODAY_LIMIT);
  const shownIds = new Set(shown.map(({ id }) => id));
  const focus = mobile ? [] : sortTasks(tasks.filter((task) => !shownIds.has(task.id) && isFocusTask(task, now)), 'priority')
    .sort((a, b) => Number(isOverdue(b, now)) - Number(isOverdue(a, now)))
    .slice(0, FOCUS_LIMIT);
  const percent = Math.round((ratio ?? 0) * 100);

  return (
    <div class="home-dashboard">
      <div class="home-primary">
        <div class="home-greeting flex items-center justify-between gap-3">
          <div class="min-w-0">
            {mobile ? (
              <p class="home-greeting-title">{greeting(new Date(now).getHours())}, {firstName} <span aria-hidden="true">👋</span></p>
            ) : (
              <h1 class="home-greeting-title">{greeting(new Date(now).getHours())}, {firstName} <span aria-hidden="true">👋</span></h1>
            )}
            <p class="mt-1 text-sm text-secondary">Here’s your focus for today.</p>
          </div>
          {mobile ? <ProfileMenu /> : (
            <time dateTime={dateKey(now)} class="inline-flex shrink-0 items-center gap-2 text-sm font-medium text-secondary">
              <Icon name="calendar" size={18} />{dashboardDate.format(now)}
            </time>
          )}
        </div>

        <dl aria-label="Productivity summary" class="home-metrics">
          {metrics.map(({ label, value, tone, icon, href }) => (
            <div key={label} data-tone={tone}>
              <Icon name={icon} size={27} class="home-metric-icon" />
              <dt><a href={href} aria-label={`${label}, ${value}`}>{label}</a></dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>

        <Card class="home-card">
          <div class="home-card-heading">
            <h2>Today's Tasks</h2>
            <DashboardLink href="/app/tasks" label="View all tasks" compact />
          </div>
          <p class="mt-1 text-sm text-secondary" aria-live="polite">{done} of {total} completed</p>
          <div class="mt-2.5 flex items-center gap-4">
            <DashboardProgress percent={percent} label="Today's tasks completed" />
            <span class="hidden text-sm font-semibold text-accent tabular-nums sm:inline">{percent}%</span>
          </div>
          {shown.length ? (
            <ul class="home-task-list">
              {shown.map((task) => <DashboardTaskRow key={task.id} task={task} mobile={mobile} now={now} />)}
            </ul>
          ) : <p class="home-empty">No tasks for today yet.</p>}
        </Card>

        {!mobile && (
          <Card class="home-card">
            <div class="home-card-heading">
              <h2><Icon name="target" size={24} class="text-accent" />My Focus</h2>
              <DashboardLink href="/app/tasks?status=open&due=focus" label="View focus tasks" />
            </div>
            <p class="mt-1 text-sm text-secondary">High-priority tasks due soon or overdue.</p>
            {focus.length ? (
              <ul class="home-task-list">
                {focus.map((task) => <DashboardTaskRow key={task.id} task={task} mobile={false} now={now} focus />)}
              </ul>
            ) : <p class="home-empty">No additional focus tasks.</p>}
          </Card>
        )}
      </div>

      <div class="home-widgets">
        <Card class="home-card">
          <div class="home-card-heading"><h2>Quick Actions</h2></div>
          <div class="home-actions">
            <button type="button" data-home-add aria-label={mobile ? undefined : 'Add Task from Quick Actions'} onClick={() => openQuickAdd()}><Icon name="plus" size={22} />Add Task</button>
            <button type="button" onClick={() => (planOpen.value = true)}><Icon name="calendar" size={22} />Plan My Day</button>
            <a href={upcomingHref}><Icon name="clock" size={22} />Upcoming</a>
            <a href="/app/insights"><Icon name="bars" size={22} />Insights</a>
          </div>
        </Card>
        {!mobile && (
          <>
            <Card class="home-card">
              <div class="home-card-heading">
                <h2><Icon name="bars" size={21} class="text-accent" />This Week</h2>
                <p class="text-sm text-secondary"><strong class="text-accent">{weekPercent}%</strong> complete</p>
              </div>
              <div class="mt-4 flex">
                <DashboardProgress percent={weekPercent} label="This week's passed deadlines completed" />
              </div>
              <p class="mt-3 text-sm text-secondary">{weekDone} completed <span aria-hidden="true">·</span> {week.overdue.length} remaining</p>
              <p class="mt-1 text-xs text-secondary">Deadlines that have passed this week</p>
            </Card>
            <UpcomingSchedule tasks={tasks} now={now} />
          </>
        )}
      </div>
    </div>
  );
}

function DashboardLink({ href, label, compact }: { href: string; label: string; compact?: boolean }) {
  return (
    <a href={href} aria-label={label} class={`home-section-link ${compact ? 'home-section-link-compact' : ''}`}>
      <span>{label}</span><Icon name="arrowRight" size={16} class="hidden sm:block" />
      <Icon name="chevronRight" size={19} class="sm:hidden" />
    </a>
  );
}

function DashboardProgress({ percent, label }: { percent: number; label: string }) {
  return (
    <div class="home-progress" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
      <div style={{ width: `${percent}%` }} />
    </div>
  );
}

function DashboardTaskRow({ task, mobile, now, focus = false }: { task: Task; mobile: boolean; now: number; focus?: boolean }) {
  const category = categoriesById.value.get(task.categoryId ?? '');
  const at = anchorTime(task);
  const done = isDone(task);
  let time = 'No scheduled time';
  if (focus && task.dueAt != null) time = `Due ${formatDueShort(task.dueAt, task.allDay, now)}`;
  else if (at != null) {
    if (dateKey(at) !== dateKey(now)) time = formatDueShort(at, task.allDay, now);
    else if (task.allDay) time = 'All day';
    else if (task.startAt != null && task.dueAt != null && task.startAt < task.dueAt) {
      time = `${formatTime(task.startAt)} – ${formatTime(task.dueAt)}`;
    } else time = formatTime(at);
  }
  const color = category ? categoryColorVar(category) : 'var(--secondary)';
  return (
    <li class="home-task-row" data-focus={focus || undefined}>
      {!focus && <span class="home-category-stripe" aria-hidden="true" style={{ backgroundColor: color }} />}
      <CompleteToggle task={task} onToggle={() => completeTask(task.id)} neutral class="home-task-check" />
      <button type="button" class="home-task-open min-w-0 flex-1 py-1 text-left" onClick={() => openTask(task.id)}>
        <span class={`block truncate text-sm ${done ? 'text-secondary line-through' : 'font-semibold'}`}>{task.title}</span>
        <span class="home-task-meta">
          <span class="flex min-w-0 items-center gap-1.5">
            <span class="home-color-dot" aria-hidden="true" style={{ backgroundColor: color }} />
            <span class="truncate">{category?.name ?? 'Uncategorized'}</span>
          </span>
          <span aria-hidden="true" class="sm:hidden">·</span>
          <span class="flex min-w-0 items-center gap-1.5">
            <Icon name={focus ? 'calendar' : 'clock'} size={13} class="hidden sm:block" />
            <span class="truncate">{time}</span>
          </span>
        </span>
      </button>
      {!focus && (mobile ? !done && (
        <span class="home-priority-menu" data-priority={task.priority} title={`${PRIORITY_LABEL[task.priority]} priority`}>
          <TaskMenu task={task} sheet triggerClass="home-priority-button" triggerIcon={task.priority === 'high' || task.priority === 'urgent' ? 'flag' : 'circle'} />
          <span class="sr-only">{PRIORITY_LABEL[task.priority]} priority</span>
        </span>
      ) : (
        <span class="home-priority" data-priority={task.priority}>{PRIORITY_LABEL[task.priority]}</span>
      ))}
    </li>
  );
}

function UpcomingSchedule({ tasks, now }: { tasks: Task[]; now: number }) {
  const user = calendarUser.value;
  const epoch = calendarEpoch.value;
  const [cacheVersion, setCacheVersion] = useState(0);
  const { prefs, visible } = useCalendarPreferences(user);
  useEffect(() => {
    if (!user) return;
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key.startsWith(CALENDAR_PREFIX)) setCacheVersion((version) => version + 1);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [user]);

  const dayStart = startOfDay(now).getTime();
  const cached = useMemo(() => user ? cachedUpcomingEvents(user, dayStart) : [], [user, epoch, dayStart, cacheVersion]);
  const taskItems = tasks.flatMap((task) => {
    const at = anchorTime(task);
    if (isDone(task) || at == null || (task.allDay ? dateKey(at) < dateKey(now) : at < now)) return [];
    const category = categoriesById.value.get(task.categoryId ?? '');
    return [{ id: task.id, title: task.title, at, allDay: task.allDay, color: categoryColorVar(category), source: category?.name ?? 'Uncategorized',
      icon: 'tasks' as const, taskId: task.id }];
  });
  const events = cached.flatMap(({ event, account, calendar, startAt, end }) => {
    if (end <= now) return [];
    const source = calendarSource(account, calendar, prefs);
    if (!visible(source.key)) return [];
    return [{ id: eventSource(event), title: event.title, at: event.allDay ? Math.max(startAt, dayStart) : startAt, allDay: event.allDay, color: source.color,
      source: `${providerName(event.provider)} · ${source.label}`, icon: 'calendar' as const, taskId: null }];
  });
  const schedule = [...taskItems, ...events].sort((a, b) => a.at - b.at).slice(0, SCHEDULE_LIMIT);

  return (
    <Card class="home-card">
      <div class="home-card-heading">
        <h2><Icon name="calendar" size={21} />Upcoming</h2>
        <DashboardLink href="/app/calendar" label="View calendar" />
      </div>
      {schedule.length ? (
        <ul class="home-schedule">
          {schedule.map((item) => {
            const content = (
              <>
                <span class="home-schedule-icon"><Icon name={item.icon} size={20} /></span>
                <span class="min-w-0 flex-1">
                  <span class="block truncate text-sm font-semibold">{item.title}</span>
                  <span class="block truncate text-xs text-secondary">{formatDueShort(item.at, item.allDay, now)}{item.allDay ? ' · All day' : ''}</span>
                  <span class="block truncate text-xs text-secondary">{item.taskId ? 'Task · ' : ''}{item.source}</span>
                </span>
                <span class="home-color-dot" style={{ backgroundColor: item.color }} aria-hidden="true" />
              </>
            );
            const taskId = item.taskId;
            return (
              <li key={item.id}>
                {taskId ? <button type="button" class="home-schedule-item" onClick={() => openTask(taskId)}>{content}</button>
                  : <a class="home-schedule-item" href={`/app/calendar?view=day&date=${dateKey(item.at)}`}>{content}</a>}
              </li>
            );
          })}
        </ul>
      ) : <p class="home-empty">Nothing coming up.</p>}
    </Card>
  );
}
