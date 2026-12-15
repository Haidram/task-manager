import { useState } from 'preact/hooks';
import { type Analytics, type Breakdown, useAnalytics } from '../lib/analytics';
import { formatDate, formatDateLong, formatMonthYear, formatWeekday } from '../lib/dates';
import { bucketSeries, change, dayToMs } from '../lib/periods';
import { categoriesById, state, tasksById } from '../lib/store';
import { PRIORITY_LABEL, type Priority } from '../lib/types';
import { Card, CardHeader, EmptyState, PageHeader, Segmented } from '../ui/primitives';

type Range = '7' | '30' | '90' | '365';
type Grain = 'day' | 'week' | 'month';

const RANGE_LABEL: Record<Range, string> = { '7': '7 days', '30': '30 days', '90': '90 days', '365': 'year' };
const GRAINS: Record<Range, Grain[]> = { '7': ['day'], '30': ['day', 'week'], '90': ['day', 'week', 'month'], '365': ['week', 'month'] };
const GRAIN_LABEL: Record<Grain, string> = { day: 'Daily', week: 'Weekly', month: 'Monthly' };
const PRIORITY_ORDER = ['urgent', 'high', 'medium', 'low'];

const pct = (v: number | null) => (v == null ? '—' : `${Math.round(v * 100)}%`);
const num = (v: number, digits = 0) => v.toLocaleString(undefined, { maximumFractionDigits: digits });
/** Difference between two ratios (shown in percentage points). */
const diff = (a: number | null, b: number | null) => (a == null || b == null ? null : a - b);

function duration(ms: number | null): string {
  if (ms == null) return '—';
  const h = ms / 3600_000;
  if (h < 1) return `${Math.max(1, Math.round(h * 60))}m`;
  if (h < 48) return `${num(h, 1)}h`;
  return `${num(h / 24, 1)}d`;
}

export function Insights() {
  const [range, setRange] = useState<Range>('30');
  const [grain, setGrain] = useState<Grain>('day');
  const { data, error } = useAnalytics(Number(range));
  const grains = GRAINS[range];
  const g = grains.includes(grain) ? grain : (grains[grains.length - 1] as Grain);

  return (
    <div>
      <PageHeader
        title="Insights"
        description="Productivity, deadlines and habits, from your task history."
        actions={
          <Segmented
            label="Time range"
            value={range}
            onChange={setRange}
            options={[
              { value: '7', label: '7 days' },
              { value: '30', label: '30 days' },
              { value: '90', label: '90 days' },
              { value: '365', label: '1 year' },
            ]}
          />
        }
      />
      {error && !data && (
        <p role="alert" class="mb-4 rounded-md border border-danger/40 bg-danger-soft px-4 py-3 text-sm text-danger">
          {error}
        </p>
      )}
      {data ? <Report data={data} range={range} grain={g} grains={grains} setGrain={setGrain} /> : !error && <Skeleton />}
    </div>
  );
}

function Skeleton() {
  return (
    <div aria-busy="true">
      <p class="sr-only" role="status">
        Loading insights…
      </p>
      <div class="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} class="h-[106px] animate-pulse rounded-md border border-divider bg-hover/50 motion-reduce:animate-none" />
        ))}
      </div>
      <div class="mt-6 h-72 animate-pulse rounded-lg border border-divider bg-hover/50 motion-reduce:animate-none" />
    </div>
  );
}

function Report({ data, range, grain, grains, setGrain }: { data: Analytics; range: Range; grain: Grain; grains: Grain[]; setGrain: (g: Grain) => void }) {
  const { current: c, previous: p } = data;
  return (
    <>
      <div class="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label="Completed" value={num(c.completed)} delta={change(c.completed, p.completed)} hint={`${num(p.completed)} in the previous ${RANGE_LABEL[range]}`} />
        <Tile label="Created" value={num(c.created)} delta={change(c.created, p.created)} neutral hint={`${c.completed - c.created >= 0 ? '+' : '−'}${num(Math.abs(c.completed - c.created))} net completed`} />
        <Tile label="Completion rate" value={pct(c.completionRate)} delta={diff(c.completionRate, p.completionRate)} points hint="Passed deadlines that are done" />
        <Tile label="Deadline adherence" value={pct(c.adherence)} delta={diff(c.adherence, p.adherence)} points hint={`${c.deadlinesMissed} of ${c.deadlinesDue} missed or late`} />
        <Tile label="Avg. completion time" value={duration(c.avgCompletionMs)} delta={change(c.avgCompletionMs, p.avgCompletionMs)} invert hint="Created → completed" />
        <Tile label="Reschedules" value={num(c.reschedules)} delta={change(c.reschedules, p.reschedules)} invert hint={`${c.rescheduledTasks} task${c.rescheduledTasks === 1 ? '' : 's'} · ${c.postponed} postponed`} />
        <Tile label="Completion streak" value={`${data.streak.current}d`} hint={`Longest ${data.streak.longest}d in the last year`} />
        <Tile label="Recurring consistency" value={pct(c.consistency)} delta={diff(c.consistency, p.consistency)} points hint={`${c.recurringMet} of ${c.recurringDue} on schedule`} />
      </div>

      <Productivity data={data} range={range} grain={grain} grains={grains} setGrain={setGrain} />

      <div class="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-2">
        <BreakdownCard title="By category" rows={data.byCategory} name={(k) => (k == null ? 'Uncategorised' : (categoriesById.value.get(k)?.name ?? 'Deleted category'))} />
        <BreakdownCard
          title="By priority"
          rows={[...data.byPriority].sort((a, b) => PRIORITY_ORDER.indexOf(a.key ?? '') - PRIORITY_ORDER.indexOf(b.key ?? ''))}
          name={(k) => PRIORITY_LABEL[k as Priority] ?? String(k)}
        />
        <ProductiveDays data={data} />
        <Deadlines data={data} range={range} />
      </div>
      <Recurring data={data} />
    </>
  );
}

function Tile({ label, value, hint, delta, invert, neutral, points }: { label: string; value: string; hint?: string; delta?: number | null; invert?: boolean; neutral?: boolean; points?: boolean }) {
  const d = delta ?? 0;
  const shown = delta != null && Math.abs(d) >= 0.005;
  const tone = !shown || neutral ? 'text-secondary' : (invert ? d < 0 : d > 0) ? 'text-accent' : 'text-danger';
  return (
    <div class="rounded-md border border-divider bg-elevated p-4">
      <p class="truncate text-[13px] text-secondary">{label}</p>
      <p class="mt-2 flex flex-wrap items-baseline gap-x-2">
        <span class="text-[28px] leading-none font-bold tracking-[-0.03em] tabular-nums">{value}</span>
        {shown && (
          <span class={`text-xs font-semibold tabular-nums ${tone}`}>
            <span aria-hidden="true">{d > 0 ? '▲' : '▼'}</span>
            <span class="sr-only">{d > 0 ? 'Up' : 'Down'}</span> {Math.abs(Math.round(d * 100))}
            {points ? ' pts' : '%'}
            <span class="sr-only"> from the previous period</span>
          </span>
        )}
      </p>
      {hint && <p class="mt-1.5 truncate text-xs text-mute">{hint}</p>}
    </div>
  );
}

function Productivity({ data, range, grain, grains, setGrain }: { data: Analytics; range: Range; grain: Grain; grains: Grain[]; setGrain: (g: Grain) => void }) {
  const weekStart = state.value.settings.weekStart;
  const label = grain === 'month' ? formatMonthYear : grain === 'week' ? (ms: number) => `Week of ${formatDate(ms)}` : formatDate;
  const buckets = bucketSeries(data.series, data.start, grain, weekStart, label);
  const max = Math.max(1, ...buckets.map((b) => Math.max(b.completed, b.created)));
  const c = data.current;
  const trend = data.trendPerWeek;
  const flat = Math.abs(trend) < 0.1;
  return (
    <Card class="mt-6">
      <CardHeader
        eyebrow={`Last ${RANGE_LABEL[range]}`}
        title="Created vs. completed"
        action={grains.length > 1 && <Segmented label="Group by" value={grain} onChange={setGrain} options={grains.map((x) => ({ value: x, label: GRAIN_LABEL[x] }))} />}
      />
      <dl class="grid grid-cols-2 gap-3 border-b border-divider px-5 py-4 text-sm sm:grid-cols-4">
        <Stat label="Completed per day" value={num(c.perDay, 1)} />
        <Stat label="Per week" value={num(c.perDay * 7, 1)} />
        <Stat label="Per month" value={num(c.perDay * 30, 1)} />
        <Stat label="Trend" value={flat ? 'Steady' : `${trend > 0 ? 'Up' : 'Down'} ${num(Math.abs(trend), 1)}/week`} tone={flat ? '' : trend > 0 ? 'text-accent' : 'text-danger'} />
      </dl>
      <div class="px-4 pt-4 pb-3">
        <div class="mb-3 flex gap-4 text-xs text-secondary">
          <span class="inline-flex items-center gap-1.5">
            <span class="size-2.5 rounded-[3px] bg-brand" aria-hidden="true" />
            Completed
          </span>
          <span class="inline-flex items-center gap-1.5">
            <span class="size-2.5 rounded-[3px] bg-accent-soft ring-1 ring-accent/40 ring-inset" aria-hidden="true" />
            Created
          </span>
        </div>
        <div class="flex h-48 items-end gap-[3px] border-b border-divider" role="img" aria-label={`Bar chart of tasks created and completed per ${grain}: ${c.created} created and ${c.completed} completed in total.`}>
          {buckets.map((b) => (
            <div key={b.key} class="group flex h-full min-w-0 flex-1 items-end gap-px" title={`${b.label}: ${b.completed} completed, ${b.created} created`}>
              <div class="w-1/2 rounded-t-[3px] bg-brand transition-opacity group-hover:opacity-75" style={{ height: b.completed ? `${(b.completed / max) * 100}%` : '2px' }} />
              <div class="w-1/2 rounded-t-[3px] bg-accent-soft ring-1 ring-accent/40 ring-inset transition-opacity group-hover:opacity-75" style={{ height: b.created ? `${(b.created / max) * 100}%` : '2px' }} />
            </div>
          ))}
        </div>
        <div class="mt-1.5 flex justify-between gap-3 text-[11px] text-mute tabular-nums">
          <span class="truncate">{buckets[0]?.label}</span>
          <span class="truncate">{buckets[buckets.length - 1]?.label}</span>
        </div>
        <details class="mt-3 text-sm">
          <summary class="cursor-pointer text-secondary hover:text-ink">Show as table</summary>
          <div class="mt-2 max-h-72 overflow-auto">
            <table class="w-full text-left text-xs tabular-nums">
              <thead class="sticky top-0 bg-elevated text-mute">
                <tr>
                  <th class="py-1 font-medium">{grain === 'day' ? 'Date' : grain === 'week' ? 'Week' : 'Month'}</th>
                  <th class="py-1 text-right font-medium">Created</th>
                  <th class="py-1 text-right font-medium">Completed</th>
                </tr>
              </thead>
              <tbody>
                {buckets.map((b) => (
                  <tr key={b.key} class="border-t border-divider">
                    <td class="py-1">{b.label}</td>
                    <td class="py-1 text-right">{b.created}</td>
                    <td class="py-1 text-right">{b.completed}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      </div>
    </Card>
  );
}

function Stat({ label, value, tone = '' }: { label: string; value: string; tone?: string }) {
  return (
    <div class="min-w-0">
      <dt class="truncate text-xs text-mute">{label}</dt>
      <dd class={`mt-0.5 truncate font-semibold tabular-nums ${tone}`}>{value}</dd>
    </div>
  );
}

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
                          <span class="block h-full rounded-full bg-brand" style={{ width: `${(r.completed / max) * 100}%` }} />
                        </span>
                        {r.completed}
                      </span>
                    </td>
                    <td class={`py-2 text-right text-xs ${delta == null || delta === 0 ? 'text-mute' : delta > 0 ? 'text-accent' : 'text-danger'}`}>
                      {delta == null ? 'New' : `${delta > 0 ? '+' : delta < 0 ? '−' : ''}${Math.abs(Math.round(delta * 100))}%`}
                    </td>
                    <td class="py-2 text-right">{pct(r.withDue ? r.onTime / r.withDue : null)}</td>
                    <td class="py-2 text-right">{duration(r.avgCompletionMs)}</td>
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
              <span class={`block h-full rounded-full ${d === best && data.weekdays[d] ? 'bg-brand' : 'bg-accent/60'}`} style={{ width: `${((data.weekdays[d] ?? 0) / max) * 100}%` }} />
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

function Deadlines({ data, range }: { data: Analytics; range: Range }) {
  const { current: c, previous: p } = data;
  const rows: [string, string, string][] = [
    ['Deadlines passed', num(c.deadlinesDue), num(p.deadlinesDue)],
    ['Met on time', num(c.deadlinesDue - c.deadlinesMissed), num(p.deadlinesDue - p.deadlinesMissed)],
    ['Missed or late', num(c.deadlinesMissed), num(p.deadlinesMissed)],
    ['Completed tasks on time', pct(c.onTimeRate), pct(p.onTimeRate)],
    ['Reschedules', num(c.reschedules), num(p.reschedules)],
    ['Postponed', num(c.postponed), num(p.postponed)],
    ['Reopened', num(c.reopened), num(p.reopened)],
    ['Active days', `${c.activeDays} of ${data.days}`, `${p.activeDays} of ${data.days}`],
  ];
  return (
    <Card>
      <CardHeader title="Deadlines and rescheduling" />
      <div class="px-5 py-3">
        <table class="w-full text-left text-sm tabular-nums">
          <thead class="text-xs text-mute">
            <tr>
              <th class="py-1.5 font-medium">
                <span class="sr-only">Measure</span>
              </th>
              <th class="py-1.5 text-right font-medium">Last {RANGE_LABEL[range]}</th>
              <th class="py-1.5 text-right font-medium">Previous</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([label, cur, prev]) => (
              <tr key={label} class="border-t border-divider">
                <th scope="row" class="py-2 font-normal text-secondary">
                  {label}
                </th>
                <td class="py-2 text-right font-semibold">{cur}</td>
                <td class="py-2 text-right text-secondary">{prev}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function Recurring({ data }: { data: Analytics }) {
  const titles = tasksById.value;
  return (
    <Card class="mt-6">
      <CardHeader eyebrow="Habits and repeating tasks" title="Recurring consistency" />
      {data.recurring.length === 0 ? (
        <EmptyState icon="repeat" title="No repeating tasks completed" body="Completions of recurring and perpetual tasks in this period appear here." />
      ) : (
        <div class="overflow-x-auto px-5 py-3">
          <table class="w-full min-w-[440px] text-left text-sm tabular-nums">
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
                  <td class="max-w-[260px] truncate py-2 pr-3">{titles.get(r.seriesId)?.title || <span class="text-mute">Deleted task</span>}</td>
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
