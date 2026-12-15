import { useState } from 'preact/hooks';
import { ParsePreview, parsedToDraft } from '../components/QuickAdd';
import { TaskRow } from '../components/TaskItems';
import { useAnalytics } from '../lib/analytics';
import { DAY, addDays, dateKey, formatDateLong, formatDuration, formatWeekday, relativeDay, startOfDay } from '../lib/dates';
import { parseQuickAdd } from '../lib/nlp';
import { change } from '../lib/periods';
import { createTask, liveTasks, rescheduleTo, state } from '../lib/store';
import { deadline, isDone, sortTasks, todayOverview } from '../lib/tasks';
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
  const today = todayOverview(tasks, now, s.settings.dailyCapacityMin);
  const overdue = sortTasks(today.overdue, 'due');
  const todayKey = dateKey(now);
  const planned = sortTasks(
    tasks.filter((t) => t.plannedFor === todayKey),
    'priority',
  );
  const weekEnd = startOfDay(now).getTime() + 8 * DAY;
  const upcoming = sortTasks(
    tasks.filter((t) => {
      const d = deadline(t);
      return !isDone(t) && d != null && d >= now && d < weekEnd;
    }),
    'due',
  ).slice(0, 12);
  const week = useAnalytics(7).data;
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
        <Stat label="Due today" value={today.dueToday.length} href="/app/tasks?due=today" icon="clock" tone="bg-warning-soft text-warning" />
        <Stat label="Overdue" value={overdue.length} href="/app/tasks?due=overdue" icon="alert" tone="bg-danger-soft text-danger" />
        <Stat label="Completed today" value={today.doneToday.length} href="/app/tasks?status=done&sort=updated" icon="check" tone="bg-accent-soft text-accent" />
        <Stat label={`Pending · ${today.inProgress} in progress`} value={today.pending} href="/app/tasks" icon="play" tone="bg-info-soft text-info" />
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
          <DailyProgress today={today} streak={week?.streak.current ?? null} />
          <Workload today={today} />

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
            <Momentum data={week} />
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

type Overview = ReturnType<typeof todayOverview>;

function DailyProgress({ today, streak }: { today: Overview; streak: number | null }) {
  const { done, total, ratio } = today.progress;
  const percent = ratio == null ? 0 : Math.round(ratio * 100);
  return (
    <Card>
      <CardHeader eyebrow="Today" title="Daily progress" />
      <div class="px-5 py-5">
        <div class="flex items-baseline justify-between gap-3">
          <p class="text-[34px] leading-none font-bold tracking-[-0.03em] tabular-nums">{total ? `${percent}%` : '—'}</p>
          <p class="text-sm text-secondary tabular-nums">{total ? `${done} of ${total} done` : 'Nothing scheduled today'}</p>
        </div>
        <div class="mt-3 h-2 overflow-hidden rounded-full bg-hover" role="progressbar" aria-label="Today’s tasks completed" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
          <div class="h-full rounded-full bg-brand transition-[width] duration-300" style={{ width: `${percent}%` }} />
        </div>
        <dl class="mt-4 grid grid-cols-3 gap-3 text-sm">
          <Fact label="Remaining" value={String(today.remaining.length)} />
          <Fact label="Habit logs" value={String(today.loggedToday)} />
          <Fact label="Streak" value={streak == null ? '—' : `${streak} day${streak === 1 ? '' : 's'}`} />
        </dl>
      </div>
    </Card>
  );
}

function Workload({ today }: { today: Overview }) {
  const c = today.capacity;
  const cap = Math.max(1, c.capacityMin);
  const used = c.doneMin + c.scheduledMin;
  const scale = Math.max(cap, ...today.week.map((d) => d.minutes));
  const pct = (m: number) => `${Math.min(100, (m / Math.max(cap, used)) * 100)}%`;
  const over = c.overMin > 0;
  return (
    <Card>
      <CardHeader
        eyebrow="Capacity"
        title="Workload"
        action={
          <a href="/app/settings" class="text-sm font-semibold text-accent underline-offset-4 hover:underline">
            {formatDuration(c.capacityMin)}/day
          </a>
        }
      />
      <div class="px-5 py-5">
        <p class="text-sm text-secondary">
          {over ? (
            <span class="font-semibold text-danger">{formatDuration(c.overMin)} over capacity</span>
          ) : (
            <>
              <span class="font-bold text-ink tabular-nums">{formatDuration(c.availableMin)}</span> available today
            </>
          )}
        </p>
        <div class="mt-3 flex h-2 overflow-hidden rounded-full bg-hover" role="img" aria-label={`Today: ${formatDuration(c.doneMin)} done and ${formatDuration(c.scheduledMin)} still scheduled, of ${formatDuration(c.capacityMin)} capacity.`}>
          <div class="h-full bg-brand" style={{ width: pct(c.doneMin) }} />
          <div class={`h-full opacity-60 ${over ? 'bg-danger' : 'bg-accent'}`} style={{ width: pct(c.scheduledMin) }} />
        </div>
        <div class="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-secondary">
          <span class="inline-flex items-center gap-1.5">
            <span class="size-2 rounded-full bg-brand" aria-hidden="true" />
            Done {formatDuration(c.doneMin)}
          </span>
          <span class="inline-flex items-center gap-1.5">
            <span class={`size-2 rounded-full opacity-60 ${over ? 'bg-danger' : 'bg-accent'}`} aria-hidden="true" />
            Scheduled {formatDuration(c.scheduledMin)}
          </span>
        </div>
        {c.unestimated > 0 && (
          <p class="mt-2 text-xs text-mute">
            {c.unestimated} task{c.unestimated === 1 ? '' : 's'} without an estimate count as 30m.
          </p>
        )}

        <p class="mt-5 mb-2 text-xs font-semibold text-secondary">Next 7 days</p>
        <div class="relative flex h-16 items-end gap-2">
          <div class="pointer-events-none absolute inset-x-0 border-t border-dashed border-mute" style={{ bottom: `${(cap / scale) * 100}%` }} aria-hidden="true" />
          {today.week.map((d, i) => (
            <span
              key={d.key}
              class={`block flex-1 rounded-[5px] ${d.minutes > c.capacityMin ? 'bg-danger/70' : i === 0 ? 'bg-brand' : 'bg-accent-soft'}`}
              style={{ height: `${Math.max(6, (d.minutes / scale) * 100)}%` }}
              title={`${relativeDay(d.date)}: ${formatDuration(d.minutes)}, ${d.count} task${d.count === 1 ? '' : 's'}`}
            />
          ))}
        </div>
        <ul class="mt-1 flex gap-2" aria-label="Scheduled work for the next 7 days">
          {today.week.map((d) => (
            <li key={d.key} class="flex-1 text-center text-[11px] text-mute">
              <span aria-hidden="true">{formatWeekday(d.date, 'narrow')}</span>
              <span class="sr-only">
                {relativeDay(d.date)}: {formatDuration(d.minutes)} scheduled{d.minutes > c.capacityMin ? ', over capacity' : ''}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </Card>
  );
}

function Momentum({ data }: { data: ReturnType<typeof useAnalytics>['data'] }) {
  if (!data) {
    return (
      <div class="px-5 py-5" aria-busy="true">
        <div class="h-24 animate-pulse rounded-md bg-hover motion-reduce:animate-none" />
        <p class="mt-4 text-sm text-mute">Loading your week…</p>
      </div>
    );
  }
  const days = data.series.slice(-7);
  const max = Math.max(1, ...days.map((d) => d.completed));
  const delta = change(data.current.completed, data.previous.completed);
  return (
    <div class="px-5 py-5">
      <div class="flex h-24 items-end gap-2" role="img" aria-label={`Tasks completed per day over the last 7 days: ${days.map((d) => d.completed).join(', ')}.`}>
        {days.map((d, i) => (
          <div key={d.day} class="flex flex-1 flex-col items-center gap-1">
            <div class={`w-full rounded-[7px] ${i === days.length - 1 ? 'bg-brand' : 'bg-accent-soft'}`} style={{ height: `${Math.max(6, (d.completed / max) * 80)}px` }} />
          </div>
        ))}
      </div>
      <p class="mt-4 text-sm text-secondary">
        <span class="font-bold text-ink tabular-nums">{data.current.completed}</span> tasks completed
        {delta != null && delta !== 0 && (
          <span class={delta > 0 ? 'text-accent' : 'text-danger'}>
            {' '}
            ({delta > 0 ? '+' : '−'}
            {Math.abs(Math.round(delta * 100))}% vs. the week before)
          </span>
        )}
        .
        {data.current.onTimeRate != null && (
          <>
            {' '}
            <span class="font-bold text-ink tabular-nums">{Math.round(data.current.onTimeRate * 100)}%</span> on time.
          </>
        )}
      </p>
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div class="min-w-0">
      <dt class="truncate text-xs text-mute">{label}</dt>
      <dd class="mt-0.5 font-semibold tabular-nums">{value}</dd>
    </div>
  );
}
