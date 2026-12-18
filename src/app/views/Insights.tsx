import { useState } from 'preact/hooks';
import { type Analytics, type Breakdown, useAnalytics } from '../lib/analytics';
import { formatDateLong, formatWeekday } from '../lib/dates';
import {
  type ActivityBar,
  activitySeries,
  deadlineSplit,
  formatRange,
  formatSpan,
  type Grain,
  habits,
  isEmptyInsights,
  kpis,
  labelEvery,
  periodBounds,
  periodWords,
  RANGES,
  type RangeDays,
  yTicks,
} from '../lib/insights';
import { change, dayToMs } from '../lib/periods';
import { categoriesById, state, tasksById } from '../lib/store';
import { PRIORITY_LABEL, type Priority } from '../lib/types';
import { getParam, openQuickAdd, setParams } from '../lib/ui-state';
import { Button, Card, CardHeader, EmptyState, px, Segmented, Skeleton, useMedia } from '../ui/primitives';

const PRIORITY_ORDER = ['urgent', 'high', 'medium', 'low'];
const DEFAULT_RANGE: RangeDays = 7;
/** Daily bars for short ranges, weekly once a day would be too thin to read. */
const defaultGrain = (days: number): Grain => (days > 30 ? 'week' : 'day');

const pct = (v: number | null) => (v == null ? '—' : `${Math.round(v * 100)}%`);

function readRange(): RangeDays {
  const v = Number(getParam('range', String(DEFAULT_RANGE)));
  return (RANGES.find((r) => r.days === v)?.days ?? DEFAULT_RANGE) as RangeDays;
}

export function Insights() {
  const [range, setRange] = useState<RangeDays>(readRange);
  const [grain, setGrain] = useState<Grain>(() => defaultGrain(range));
  const { data, error } = useAnalytics(range);
  const hasTasks = state.value.tasks.some((t) => !t.deletedAt);
  const bounds = data && periodBounds(data);

  const pickRange = (v: string) => {
    const days = Number(v) as RangeDays;
    setRange(days);
    setGrain(defaultGrain(days));
    setParams({ range: days === DEFAULT_RANGE ? null : String(days) });
  };

  return (
    <div>
      <div class="mb-6 flex flex-wrap items-center justify-between gap-x-6 gap-y-4">
        <div class="flex min-w-0 flex-wrap items-baseline gap-x-8 gap-y-1">
          <h1 class="text-[31px] leading-tight font-bold tracking-[-0.03em]">Insights</h1>
          {bounds ? (
            <p class="text-[13px] text-secondary tabular-nums">
              <span class="sr-only">Showing </span>
              {formatRange(bounds.start, bounds.end)}
            </p>
          ) : (
            !error && <Skeleton class="h-4 w-28 motion-reduce:animate-none" />
          )}
        </div>
        <Segmented
          label="Time range"
          value={String(range)}
          onChange={pickRange}
          options={RANGES.map((r) => ({ value: String(r.days), label: r.label }))}
          className="h-[42px] w-full sm:w-[360px]"
          optionClassName="flex-1 justify-center"
        />
      </div>

      {error && !data && (
        <p role="alert" class="mb-4 rounded-md border border-danger/40 bg-danger-soft px-4 py-3 text-sm text-danger">
          {error}
        </p>
      )}
      {data ? (
        isEmptyInsights(data) && !hasTasks ? (
          <section class="rounded-md border border-divider bg-elevated">
            <EmptyState
              icon="insights"
              title="No insights yet"
              body="Add and complete a few tasks. Your activity, deadlines and streaks will show up here."
              action={
                <Button variant="primary" icon="plus" onClick={() => openQuickAdd()}>
                  Add Task
                </Button>
              }
            />
          </section>
        ) : (
          <Report data={data} grain={grain} setGrain={setGrain} />
        )
      ) : (
        !error && <LoadingSkeleton />
      )}
    </div>
  );
}

/* ---------------- Loading ---------------- */

function LoadingSkeleton() {
  const block = 'rounded-md border border-divider bg-elevated';
  const bar = 'animate-shimmer rounded-sm bg-hover motion-reduce:animate-none';
  return (
    <div aria-busy="true">
      <p class="sr-only" role="status">
        Loading insights…
      </p>
      <div class="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} class={`${block} h-[117px] p-[18px]`}>
            <div class={`${bar} h-3.5 w-24`} />
            <div class={`${bar} mt-3 h-7 w-14`} />
            <div class={`${bar} mt-3 h-3 w-36`} />
          </div>
        ))}
      </div>
      <div class="mt-5 grid grid-cols-1 gap-[17px] xl:grid-cols-[664fr_381fr]">
        <div class={`${block} h-[298px] p-5`}>
          <div class={`${bar} h-5 w-32`} />
          <div class={`${bar} mt-[72px] h-[144px]`} />
        </div>
        <div class={`${block} h-[298px] p-5`}>
          <div class={`${bar} h-5 w-44`} />
          <div class={`${bar} mt-6 h-2.5`} />
          <div class={`${bar} mt-6 h-24`} />
        </div>
      </div>
      <div class={`${block} mt-5 h-[114px]`} />
    </div>
  );
}

/* ---------------- Report ---------------- */

function Report({ data, grain, setGrain }: { data: Analytics; grain: Grain; setGrain: (g: Grain) => void }) {
  return (
    <>
      <div class="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
        {kpis(data).map((k) => (
          <section key={k.label} class="min-w-0 rounded-md border border-divider bg-elevated p-[18px] xl:h-[117px]">
            <h2 class="truncate text-sm font-medium text-secondary">{k.label}</h2>
            <p class="mt-1 text-[31px] leading-[1.2] font-bold tracking-[-0.03em] tabular-nums">{k.value}</p>
            <p class="mt-1.5 truncate text-[13px] text-secondary">{k.sub}</p>
          </section>
        ))}
      </div>

      <div class="mt-5 grid grid-cols-1 gap-[17px] xl:grid-cols-[664fr_381fr]">
        <TaskActivity data={data} grain={grain} setGrain={setGrain} />
        <DeadlineBreakdown data={data} />
      </div>

      <TimingAndHabits data={data} />

      <div class="mt-10 grid grid-cols-1 gap-6 lg:grid-cols-2">
        <BreakdownCard title="By category" rows={data.byCategory} name={(k) => (k == null ? 'Uncategorised' : (categoriesById.value.get(k)?.name ?? 'Deleted category'))} />
        <BreakdownCard
          title="By priority"
          rows={[...data.byPriority].sort((a, b) => PRIORITY_ORDER.indexOf(a.key ?? '') - PRIORITY_ORDER.indexOf(b.key ?? ''))}
          name={(k) => PRIORITY_LABEL[k as Priority] ?? String(k)}
        />
        <ProductiveDays data={data} />
        <Recurring data={data} />
      </div>
    </>
  );
}

/* ---------------- Task activity ---------------- */

function TaskActivity({ data, grain, setGrain }: { data: Analytics; grain: Grain; setGrain: (g: Grain) => void }) {
  const bars = activitySeries(data, grain, state.value.settings.weekStart);
  return (
    <section class="flex min-w-0 flex-col rounded-md border border-divider bg-elevated px-5 pt-3.5 pb-4 xl:min-h-[298px]">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h2 class="text-[19px] font-bold tracking-[-0.02em]">Task activity</h2>
        <Segmented
          label="Group by"
          value={grain}
          onChange={setGrain}
          options={[
            { value: 'day', label: 'Daily' },
            { value: 'week', label: 'Weekly' },
          ]}
          className="h-[42px] w-[168px]"
          optionClassName="flex-1 justify-center"
        />
      </div>
      <ul class="mt-1 flex gap-8 text-[13px] text-secondary" aria-label="Legend">
        <li class="inline-flex items-center gap-2">
          <span class="size-[9px] rounded-[2px] bg-chart-created" aria-hidden="true" />
          Created
        </li>
        <li class="inline-flex items-center gap-2">
          <span class="size-[9px] rounded-[2px] bg-chart-completed" aria-hidden="true" />
          Completed
        </li>
      </ul>
      <BarChart bars={bars} grain={grain} />
    </section>
  );
}

function BarChart({ bars, grain }: { bars: ActivityBar[]; grain: Grain }) {
  const [active, setActive] = useState<number | null>(null);
  const n = bars.length;
  const ticks = yTicks(Math.max(0, ...bars.map((b) => Math.max(b.created, b.completed))));
  const top = ticks[ticks.length - 1] ?? 1;
  const narrow = useMedia('(max-width: 639px)');
  const every = labelEvery(n, narrow ? 4 : 8);
  // Two 18px bars 5px apart when there's room; thinner, closer bars for long ranges (scrolling past ~90 groups).
  const gap = n > 40 ? 1 : n > 16 ? 2 : 5;
  const minWidth = n > 90 ? px(n * 6) : undefined;
  const h = (v: number) => `${(v / top) * 100}%`;
  const created = bars.reduce((a, b) => a + b.created, 0);
  const completed = bars.reduce((a, b) => a + b.completed, 0);
  const shown = active == null ? null : bars[active];
  const unit = grain === 'day' ? 'day' : 'week';

  const onKey = (e: KeyboardEvent) => {
    if (!n) return;
    const keys: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, Home: -n, End: n };
    const step = keys[e.key];
    if (step == null) return;
    e.preventDefault();
    setActive((i) => Math.min(n - 1, Math.max(0, (i ?? (step > 0 ? -1 : n)) + step)));
  };

  return (
    <div class="mt-4 flex flex-1 flex-col">
      <div class="flex">
        {/* Y axis */}
        <div class="relative mr-3 h-[144px] w-6 shrink-0 text-right text-xs text-secondary tabular-nums" aria-hidden="true">
          {ticks.map((t) => (
            <span key={t} class="absolute right-0 translate-y-1/2 leading-none" style={{ bottom: h(t) }}>
              {t}
            </span>
          ))}
        </div>
        <div class={`min-w-0 flex-1 ${minWidth ? 'overflow-x-auto' : ''}`}>
          <div class="relative" style={{ minWidth }}>
            <div
              class="relative h-[144px] rounded-[3px] focus-visible:outline-offset-4"
              role="img"
              // biome-ignore lint/a11y/noNoninteractiveTabindex: the plot is focusable so arrow keys can step through the bars and show their values.
              tabIndex={0}
              aria-label={`Bar chart of tasks created and completed per ${unit}: ${created} created and ${completed} completed in total. Use the arrow keys to read each ${unit}.`}
              onKeyDown={onKey}
              onBlur={() => setActive(null)}
              onMouseMove={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                if (n && r.width) setActive(Math.min(n - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * n))));
              }}
              onMouseLeave={() => setActive(null)}
            >
              {ticks.map((t) => (
                <div key={t} class="absolute inset-x-0 h-px bg-divider" style={{ bottom: h(t) }} aria-hidden="true" />
              ))}
              <div class="absolute inset-0 flex items-end">
                {bars.map((b, i) => (
                  <div
                    key={b.key}
                    class={`flex h-full min-w-0 flex-1 items-end justify-center rounded-t-[4px] transition-colors ${active === i ? 'bg-hover/60' : ''}`}
                    style={{ gap: px(gap), paddingInline: px(gap) }}
                  >
                    <div class="relative min-w-px flex-[0_1_18px] rounded-t-[3px] bg-chart-created" style={{ height: h(b.created) }} />
                    <div class="relative min-w-px flex-[0_1_18px] rounded-t-[3px] bg-chart-completed" style={{ height: h(b.completed) }} />
                  </div>
                ))}
              </div>
              {shown && active != null && (
                <div
                  class="pointer-events-none absolute top-0 z-10 w-max rounded-sm border border-divider bg-elevated px-3 py-2 text-xs shadow-float"
                  style={{
                    left: `${((active + 0.5) / n) * 100}%`,
                    transform: `translateX(${active < n * 0.2 ? '-12%' : active > n * 0.8 ? '-88%' : '-50%'})`,
                  }}
                  aria-live="polite"
                >
                  <p class="font-semibold text-ink">{shown.title}</p>
                  <p class="mt-1 flex items-center gap-2 text-secondary tabular-nums">
                    <span class="size-2 rounded-[2px] bg-chart-created" aria-hidden="true" />
                    Created <span class="ml-auto pl-3 font-semibold text-ink">{shown.created}</span>
                  </p>
                  <p class="mt-0.5 flex items-center gap-2 text-secondary tabular-nums">
                    <span class="size-2 rounded-[2px] bg-chart-completed" aria-hidden="true" />
                    Completed <span class="ml-auto pl-3 font-semibold text-ink">{shown.completed}</span>
                  </p>
                </div>
              )}
            </div>
            {/* X axis */}
            <div class="flex h-6 items-end text-xs text-secondary tabular-nums" aria-hidden="true">
              {bars.map((b, i) => (
                <div key={b.key} class="relative h-full min-w-0 flex-1">
                  {i % every === 0 && <span class="absolute bottom-0 left-1/2 -translate-x-1/2 whitespace-nowrap">{b.label}</span>}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
      <details class="mt-3 text-[13px]">
        <summary class="w-fit cursor-pointer text-secondary hover:text-ink">Show as table</summary>
        <div class="mt-2 max-h-60 overflow-auto">
          <table class="w-full text-left text-xs tabular-nums">
            <thead class="sticky top-0 bg-elevated text-mute">
              <tr>
                <th class="py-1 font-medium">{grain === 'day' ? 'Date' : 'Week'}</th>
                <th class="py-1 text-right font-medium">Created</th>
                <th class="py-1 text-right font-medium">Completed</th>
              </tr>
            </thead>
            <tbody>
              {bars.map((b) => (
                <tr key={b.key} class="border-t border-divider">
                  <td class="py-1">{b.title}</td>
                  <td class="py-1 text-right">{b.created}</td>
                  <td class="py-1 text-right">{b.completed}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

/* ---------------- Deadline breakdown ---------------- */

function DeadlineBreakdown({ data }: { data: Analytics }) {
  const d = deadlineSplit(data.current);
  const rows = [
    { label: 'On time', n: d.onTime, color: 'bg-chart-completed' },
    { label: 'Finished late', n: d.late, color: 'bg-chart-late' },
    { label: 'Still overdue', n: d.overdue, color: 'bg-chart-overdue' },
  ];
  return (
    <section class="flex min-w-0 flex-col rounded-md border border-divider bg-elevated p-5 xl:min-h-[298px]">
      <h2 class="text-[19px] font-bold tracking-[-0.02em]">Deadline breakdown</h2>
      <p class="mt-1.5 text-[13px] text-secondary">
        {d.passed.toLocaleString('en-US')} {d.passed === 1 ? 'deadline' : 'deadlines'} passed {periodWords(data.days).current}
      </p>
      <div
        class="mt-5 flex h-2.5 gap-[3px]"
        role="img"
        aria-label={d.passed ? rows.map((r) => `${r.label}: ${r.n}`).join(', ') : 'No deadlines passed in this period'}
      >
        {d.passed ? (
          rows.filter((r) => r.n > 0).map((r) => <span key={r.label} class={`h-full min-w-1 rounded-full ${r.color}`} style={{ flexGrow: r.n, flexBasis: 0 }} />)
        ) : (
          <span class="h-full flex-1 rounded-full bg-hover" />
        )}
      </div>
      <ul class="mt-5 space-y-3 text-sm">
        {rows.map((r) => (
          <li key={r.label} class="flex items-center gap-3">
            <span class={`size-[9px] shrink-0 rounded-[2px] ${r.color}`} aria-hidden="true" />
            <span class="min-w-0 flex-1 truncate">{r.label}</span>
            <span class="font-medium tabular-nums">{r.n}</span>
          </li>
        ))}
      </ul>
      {d.overdue > 0 && (
        <div class="mt-auto pt-6">
          <a
            href="/app/tasks?due=overdue"
            class="inline-flex h-[42px] w-full items-center justify-center gap-1.5 rounded-sm bg-accent-soft text-sm font-semibold text-accent transition-colors hover:bg-accent-soft/70"
          >
            Review overdue {d.overdue === 1 ? 'task' : 'tasks'}
            <span aria-hidden="true">→</span>
          </a>
        </div>
      )}
    </section>
  );
}

/* ---------------- Timing and habits ---------------- */

function TimingAndHabits({ data }: { data: Analytics }) {
  // Rules between items: vertical in a row, horizontal between the two rows of the 2 × 2 grid.
  const rule = 'before:absolute before:inset-y-5 before:left-0 before:w-px before:bg-divider';
  const cell = [
    '',
    rule,
    'border-t border-divider xl:border-t-0 xl:before:absolute xl:before:inset-y-5 xl:before:left-0 xl:before:w-px xl:before:bg-divider',
    `border-t border-divider xl:border-t-0 ${rule}`,
  ];
  return (
    <section class="mt-5 rounded-md border border-divider bg-elevated" aria-labelledby="habits-title">
      <h2 id="habits-title" class="sr-only">
        Timing and habits
      </h2>
      <dl class="grid grid-cols-2 xl:h-[114px] xl:grid-cols-4">
        {habits(data).map((x, i) => (
          <div key={x.label} class={`relative flex min-w-0 flex-col justify-center px-5 py-4 ${cell[i]}`}>
            <dt class="truncate text-[13px] text-secondary">{x.label}</dt>
            <dd class="mt-1.5 truncate text-[22px] leading-tight font-bold tracking-[-0.02em] tabular-nums">{x.value}</dd>
            <dd class="mt-1.5 text-[13px] text-secondary sm:truncate">{x.sub}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/* ---------------- Breakdowns (kept from the previous Insights page) ---------------- */

function BreakdownCard({ title, rows, name }: { title: string; rows: Breakdown[]; name: (key: string | null) => string }) {
  const max = Math.max(1, ...rows.map((r) => r.completed));
  return (
    <Card>
      <CardHeader title={title} />
      {rows.length === 0 ? (
        <EmptyState icon="insights" title="No completions yet" body="Tasks completed in this period or the one before appear here." />
      ) : (
        <div class="overflow-x-auto px-5 py-3">
          <table class="w-full min-w-[380px] text-left text-sm tabular-nums">
            <thead class="text-xs text-mute">
              <tr>
                <th class="py-1.5 font-medium">Name</th>
                <th class="py-1.5 font-medium">Completed</th>
                <th class="py-1.5 text-right font-medium">Change</th>
                <th class="py-1.5 text-right font-medium">On time</th>
                <th class="py-1.5 text-right font-medium">Avg. time</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const delta = change(r.completed, r.previous);
                return (
                  <tr key={r.key ?? 'none'} class="border-t border-divider">
                    <td class="max-w-[140px] truncate py-2 pr-3 text-secondary">{name(r.key)}</td>
                    <td class="py-2 pr-3">
                      <span class="flex items-center gap-2">
                        <span class="h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-hover sm:w-24" aria-hidden="true">
                          <span class="block h-full rounded-full bg-chart-completed" style={{ width: `${(r.completed / max) * 100}%` }} />
                        </span>
                        {r.completed}
                      </span>
                    </td>
                    <td class={`py-2 text-right text-xs ${delta == null || delta === 0 ? 'text-mute' : delta > 0 ? 'text-accent' : 'text-danger'}`}>
                      {delta == null ? 'New' : `${delta > 0 ? '+' : delta < 0 ? '−' : ''}${Math.abs(Math.round(delta * 100))}%`}
                    </td>
                    <td class="py-2 text-right">{pct(r.withDue ? r.onTime / r.withDue : null)}</td>
                    <td class="py-2 text-right whitespace-nowrap">{formatSpan(r.avgCompletionMs)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function ProductiveDays({ data }: { data: Analytics }) {
  const weekStart = state.value.settings.weekStart;
  const days = Array.from({ length: 7 }, (_, i) => (i + weekStart) % 7);
  const max = Math.max(1, ...data.weekdays);
  const best = data.weekdays.indexOf(Math.max(...data.weekdays));
  return (
    <Card>
      <CardHeader title="Most productive days" />
      <ul class="space-y-2.5 px-5 pt-4">
        {days.map((d) => (
          <li key={d} class="grid grid-cols-[96px_1fr_32px] items-center gap-3 text-sm">
            <span class="text-secondary">{formatWeekday(new Date(2024, 0, 7 + d).getTime(), 'long')}</span>
            <span class="h-2 overflow-hidden rounded-full bg-hover" aria-hidden="true">
              <span class={`block h-full rounded-full ${d === best && data.weekdays[d] ? 'bg-chart-completed' : 'bg-chart-completed/50'}`} style={{ width: `${((data.weekdays[d] ?? 0) / max) * 100}%` }} />
            </span>
            <span class="text-right tabular-nums">{data.weekdays[d]}</span>
          </li>
        ))}
      </ul>
      <div class="mt-4 border-t border-divider px-5 py-3">
        <p class="text-xs font-semibold text-secondary">Best days</p>
        {data.topDays.length === 0 ? (
          <p class="mt-1 text-sm text-mute">No completions in this period.</p>
        ) : (
          <ol class="mt-1 space-y-1 text-sm">
            {data.topDays.map((d) => (
              <li key={d.day} class="flex justify-between gap-3">
                <span class="truncate">{formatDateLong(dayToMs(d.day))}</span>
                <span class="text-secondary tabular-nums">{d.completed} done</span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </Card>
  );
}

function Recurring({ data }: { data: Analytics }) {
  const titles = tasksById.value;
  return (
    <Card>
      <CardHeader eyebrow="Habits and repeating tasks" title="Recurring consistency" />
      {data.recurring.length === 0 ? (
        <EmptyState icon="repeat" title="No repeating tasks completed" body="Completions of recurring and perpetual tasks in this period appear here." />
      ) : (
        <div class="overflow-x-auto px-5 py-3">
          <table class="w-full min-w-[400px] text-left text-sm tabular-nums">
            <thead class="text-xs text-mute">
              <tr>
                <th class="py-1.5 font-medium">Task</th>
                <th class="py-1.5 text-right font-medium">Completed</th>
                <th class="py-1.5 text-right font-medium">On schedule</th>
                <th class="py-1.5 text-right font-medium">Active days</th>
                <th class="py-1.5 text-right font-medium">Previous</th>
              </tr>
            </thead>
            <tbody>
              {data.recurring.map((r) => (
                <tr key={r.seriesId} class="border-t border-divider">
                  <td class="max-w-[220px] truncate py-2 pr-3">{titles.get(r.seriesId)?.title || <span class="text-mute">Deleted task</span>}</td>
                  <td class="py-2 text-right font-semibold">{r.completed}</td>
                  <td class="py-2 text-right">{pct(r.completed ? r.onSchedule / r.completed : null)}</td>
                  <td class="py-2 text-right">{r.activeDays}</td>
                  <td class="py-2 text-right text-secondary">{r.previous}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
