import { useState } from 'preact/hooks';
import { ParsePreview, parsedToDraft } from '../components/QuickAdd';
import { TaskRow } from '../components/TaskItems';
import { DAY, addDays, dateKey, formatDateLong, relativeDay, startOfDay } from '../lib/dates';
import { parseQuickAdd } from '../lib/nlp';
import { createTask, liveTasks, rescheduleTo, state } from '../lib/store';
import { computeInsights, deadline, isDone, isOverdue, sortTasks } from '../lib/tasks';
import { planOpen } from '../lib/ui-state';
import { Icon, type IconName } from '../ui/icons';
import { Button, Card, CardHeader, EmptyState } from '../ui/primitives';

function greeting(h: number) {
  if (h < 12) return 'Good morning';
  if (h < 18) return 'Good afternoon';
  return 'Good evening';
}

export function Home() {
  const s = state.value;
  const now = Date.now();
  const tasks = liveTasks.value;
  const open = tasks.filter((t) => !isDone(t));
  const overdue = sortTasks(open.filter((t) => isOverdue(t, now)), 'due');
  const todayKey = dateKey(now);
  const dueToday = open.filter((t) => t.dueAt != null && dateKey(t.dueAt) === todayKey && !isOverdue(t, now));
  const planned = sortTasks(
    tasks.filter((t) => t.plannedFor === todayKey),
    'priority',
  );
  const inProgress = open.filter((t) => t.status === 'in_progress');
  const weekEnd = startOfDay(now).getTime() + 8 * DAY;
  const upcoming = sortTasks(
    open.filter((t) => {
      const d = deadline(t);
      return d != null && d >= now && d < weekEnd;
    }),
    'due',
  ).slice(0, 12);
  const insights = computeInsights(tasks, 7, now, s.settings.weekStart);
  const firstName = s.profile.name.split(' ')[0];

  // Group upcoming by day.
  const groups = new Map<string, typeof upcoming>();
  for (const t of upcoming) {
    const k = dateKey(t.dueAt as number);
    groups.set(k, [...(groups.get(k) ?? []), t]);
  }

  return (
    <div>
      <div class="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p class="text-[15px] font-medium text-secondary">{formatDateLong(now)}</p>
          <h1 class="mt-1 text-[30px] leading-tight font-bold tracking-[-0.035em] sm:text-[36px]">
            {greeting(new Date(now).getHours())}, {firstName}
          </h1>
        </div>
        <Button variant="primary" icon="sparkles" class="h-11 rounded-[12px] px-5" onClick={() => (planOpen.value = true)}>
          Plan My Day
        </Button>
      </div>

      <InlineQuickAdd />

      <div class="mt-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Due today" value={dueToday.length} href="/app/tasks?due=today" icon="clock" tone="bg-warning-soft text-warning" />
        <Stat label="Overdue" value={overdue.length} href="/app/tasks?due=overdue" icon="alert" tone="bg-danger-soft text-danger" />
        <Stat label="In progress" value={inProgress.length} href="/app/tasks?status=in_progress" icon="play" tone="bg-info-soft text-info" />
        <Stat label="Done this week" value={insights.completedThisWeek} href="/app/insights" icon="check" tone="bg-accent-soft text-accent" />
      </div>

      <div class="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div class="space-y-6">
          <Card class="overflow-hidden">
            <CardHeader
              eyebrow="Today"
              title="Today’s plan"
              action={
                planned.length > 0 && (
                  <Button size="sm" variant="ghost" icon="sparkles" onClick={() => (planOpen.value = true)}>
                    Re-plan
                  </Button>
                )
              }
            />
            {planned.length === 0 ? (
              <EmptyState
                icon="sparkles"
                title="No plan yet"
                body="Get a suggested plan based on deadlines, priorities and dependencies."
                action={
                  <Button size="sm" variant="primary" onClick={() => (planOpen.value = true)}>
                    Plan My Day
                  </Button>
                }
              />
            ) : (
              <>
                <div class="flex items-center gap-3 px-5 pt-4 text-sm text-secondary">
                  <span class="tabular-nums">
                    {planned.filter(isDone).length} of {planned.length} done
                  </span>
                  <div class="h-1.5 flex-1 overflow-hidden rounded-full bg-hover" aria-hidden="true">
                    <div class="h-full rounded-full bg-brand transition-[width] duration-300" style={{ width: `${(planned.filter(isDone).length / planned.length) * 100}%` }} />
                  </div>
                </div>
                <ul class="mt-2">
                  {planned.map((t) => (
                    <TaskRow key={t.id} task={t} />
                  ))}
                </ul>
              </>
            )}
          </Card>

          <Card class="overflow-hidden">
            <CardHeader
              eyebrow="Next 7 days"
              title="Upcoming deadlines"
              action={
                <a href="/app/calendar?view=week" class="text-sm font-semibold text-accent underline-offset-4 hover:underline">
                  Open calendar
                </a>
              }
            />
            {upcoming.length === 0 ? (
              <EmptyState icon="calendar" title="Nothing due this week" body="Tasks with due dates in the next 7 days appear here." />
            ) : (
              [...groups.entries()].map(([k, list]) => (
                <div key={k}>
                  <p class="border-b border-divider bg-hover/40 px-5 py-2 text-xs font-semibold text-secondary">{relativeDay(list[0]?.dueAt ?? now)}</p>
                  <ul>
                    {list.map((t) => (
                      <TaskRow key={t.id} task={t} />
                    ))}
                  </ul>
                </div>
              ))
            )}
          </Card>
        </div>

        <div class="space-y-6">
          <Card class="overflow-hidden">
            <CardHeader eyebrow="Needs attention" title={`Overdue (${overdue.length})`} />
            {overdue.length === 0 ? (
              <EmptyState icon="check" title="Nothing overdue" body="You’re on top of your deadlines." />
            ) : (
              <>
                <div class="flex flex-wrap gap-2 border-b border-divider px-5 py-3">
                  <Button size="sm" onClick={() => rescheduleTo(overdue.map((t) => t.id), startOfDay(now).getTime(), `Moved ${overdue.length} overdue tasks to today`)}>
                    Move All to Today
                  </Button>
                  <Button size="sm" onClick={() => rescheduleTo(overdue.map((t) => t.id), addDays(startOfDay(now), 1).getTime(), `Moved ${overdue.length} overdue tasks to tomorrow`)}>
                    Tomorrow
                  </Button>
                </div>
                <ul>
                  {overdue.slice(0, 6).map((t) => (
                    <TaskRow key={t.id} task={t} />
                  ))}
                </ul>
                {overdue.length > 6 && (
                  <a href="/app/tasks?due=overdue" class="block border-t border-divider px-5 py-3 text-sm font-medium text-accent hover:underline">
                    View all {overdue.length} overdue tasks →
                  </a>
                )}
              </>
            )}
          </Card>

          <Card>
            <CardHeader
              eyebrow="Last 7 days"
              title="Momentum"
              action={
                <a href="/app/insights" class="text-sm font-semibold text-accent underline-offset-4 hover:underline">
                  Insights
                </a>
              }
            />
            <div class="px-5 py-5">
              <div class="flex h-24 items-end gap-2" aria-hidden="true">
                {insights.perDay.map((d, i) => {
                  const max = Math.max(1, ...insights.perDay.map((x) => x.completed));
                  return (
                    <div key={d.key} class="flex flex-1 flex-col items-center gap-1">
                      <div class={`w-full rounded-[7px] ${i === insights.perDay.length - 1 ? 'bg-brand' : 'bg-accent-soft'}`} style={{ height: `${Math.max(6, (d.completed / max) * 80)}px` }} />
                    </div>
                  );
                })}
              </div>
              <p class="mt-4 text-sm text-secondary">
                <span class="font-bold text-ink tabular-nums">{insights.completedCount}</span> tasks completed in the last 7 days.
                {insights.onTimeRate != null && (
                  <>
                    {' '}
                    <span class="font-bold text-ink tabular-nums">{Math.round(insights.onTimeRate * 100)}%</span> on time.
                  </>
                )}
              </p>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}

function Stat({ label, value, href, icon, tone }: { label: string; value: number; href: string; icon: IconName; tone: string }) {
  return (
    <a href={href} class="group flex items-center gap-4 rounded-lg border border-divider bg-elevated p-4 transition-colors hover:border-accent/50">
      <span class={`inline-flex size-11 shrink-0 items-center justify-center rounded-[12px] ${tone}`}>
        <Icon name={icon} size={21} />
      </span>
      <span class="min-w-0">
        <span class="block text-[26px] leading-none font-bold tracking-[-0.03em] tabular-nums">{value}</span>
        <span class="mt-1 block truncate text-sm text-secondary">{label}</span>
      </span>
    </a>
  );
}

function InlineQuickAdd() {
  const [text, setText] = useState('');
  const s = state.value;
  const parsed = parseQuickAdd(text, { categories: s.categories, members: s.members });
  return (
    <form
      class="rounded-lg border border-divider bg-elevated p-2 transition-[border-color,box-shadow] focus-within:border-accent/60 focus-within:shadow-float"
      autocomplete="off"
      onSubmit={(e) => {
        e.preventDefault();
        if (!parsed.title) return;
        createTask(parsedToDraft(parsed));
        setText('');
      }}
    >
      <div class="flex items-center gap-2">
        <Icon name="plus" size={18} class="ml-2 text-mute" />
        <label for="home-quick-add" class="sr-only">
          Quick add a task
        </label>
        <input
          id="home-quick-add"
          name="quick-add"
          class="h-10 min-w-0 flex-1 bg-transparent text-[15px] placeholder:text-mute focus-visible:outline-none"
          placeholder="Add a task… try “Email Diego tomorrow 10am #work !high”"
          value={text}
          onInput={(e) => setText(e.currentTarget.value)}
        />
        <Button size="sm" variant="primary" type="submit" disabled={!parsed.title}>
          Add
        </Button>
      </div>
      {text.trim() && parsed.tokens.length > 0 && (
        <div class="px-2 pt-1 pb-1" aria-live="polite">
          <ParsePreview parsed={parsed} />
        </div>
      )}
    </form>
  );
}
