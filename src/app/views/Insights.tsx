import { MobileActivity, MobileOverview, MobileWorkload, Disclosure } from './InsightsMobile';
import { MOBILE_QUERY } from '../lib/mobile';
import type { ComponentChildren } from 'preact';
import { useEffect, useId, useState } from 'preact/hooks';
import { ReschedulePicker } from '../components/ReschedulePicker';
import { MobileChoice } from '../components/MobileChoice';
import { type Analytics, type AnalyticsRequest, useAnalytics } from '../lib/analytics';
import { addDays, dateKey, formatDate, formatDueShort, formatWeekday, fromDateKey, startOfDay, startOfWeek } from '../lib/dates';
import { activitySeries, type ActivityBar, formatRange, formatSpan, type Grain, labelEvery, RANGES, type RangeDays, yTicks } from '../lib/insights';
import {
  type DeadlineGroups,
  deadlineGroups,
  type InsightFilter,
  matchesInsightFilter,
  NO_FILTER,
  overdueNow,
  type Summary,
  summarize,
  upcomingWorkload,
  type WorkloadDay,
} from '../lib/insights-local';
import { dayToMs } from '../lib/periods';
import { categoriesById, rescheduleTo, state, tasksById, truncate } from '../lib/store';
import { PRIORITIES, PRIORITY_LABEL, type Priority, type Task } from '../lib/types';
import { getParam, openQuickAdd, openTask, setParams } from '../lib/ui-state';
import { Icon, type IconName } from '../ui/icons';
import { Button, buttonClass, Popover, px, Segmented, useMedia } from '../ui/primitives';

/* ---------------- URL state ---------------- */

type RangeKey = `${RangeDays}` | 'custom';
const DEFAULT_RANGE: RangeDays = 7;
/** Furthest back a custom range may start, matching the server's history window. */
const MAX_BACK_DAYS = 400;
const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

interface View {
  range: RangeKey;
  from: string;
  to: string;
  filter: InsightFilter;
}

function readView(): View {
  const r = getParam('range', String(DEFAULT_RANGE));
  const from = getParam('from');
  const to = getParam('to');
  const custom = r === 'custom' && DATE_KEY.test(from) && DATE_KEY.test(to) && from <= to;
  const preset = RANGES.find((x) => String(x.days) === r)?.days ?? DEFAULT_RANGE;
  const priority = getParam('priority');
  return {
    range: custom ? 'custom' : (String(preset) as RangeKey),
    from: custom ? from : '',
    to: custom ? to : '',
    filter: {
      category: getParam('category') || 'any',
      priority: PRIORITIES.includes(priority as Priority) ? priority : 'any',
      assignee: getParam('assignee') || 'any',
    },
  };
}

function writeView(v: View) {
  setParams({
    range: v.range === String(DEFAULT_RANGE) ? null : v.range,
    from: v.range === 'custom' ? v.from : null,
    to: v.range === 'custom' ? v.to : null,
    category: v.filter.category === 'any' ? null : v.filter.category,
    priority: v.filter.priority === 'any' ? null : v.filter.priority,
    assignee: v.filter.assignee === 'any' ? null : v.filter.assignee,
  });
}

const daysBetween = (from: string, to: string) => Math.round((fromDateKey(to).getTime() - fromDateKey(from).getTime()) / 86_400_000) + 1;

function toRequest(v: View): AnalyticsRequest {
  const f = v.filter;
  return {
    days: v.range === 'custom' ? daysBetween(v.from, v.to) : Number(v.range),
    ...(v.range === 'custom' ? { from: v.from, to: v.to } : {}),
    ...(f.category !== 'any' ? { category: f.category } : {}),
    ...(f.priority !== 'any' ? { priority: f.priority } : {}),
    ...(f.assignee !== 'any' ? { assignee: f.assignee } : {}),
  };
}

/** The period's first and last local days as ms, known before the server answers. */
function localBounds(v: View, now: number): { start: number; end: number } {
  if (v.range === 'custom') return { start: fromDateKey(v.from).getTime(), end: Math.min(fromDateKey(v.to).getTime(), startOfDay(now).getTime()) };
  const end = startOfDay(now).getTime();
  return { start: addDays(end, 1 - Number(v.range)).getTime(), end };
}

const filterCount = (f: InsightFilter) => (['category', 'priority', 'assignee'] as const).filter((k) => f[k] !== 'any').length;

/** Tasks page URL with the same filters, plus extras. */
function tasksHref(f: InsightFilter, extra: Record<string, string>): string {
  const p = new URLSearchParams(extra);
  if (f.category !== 'any') p.set('category', f.category);
  if (f.priority !== 'any') p.set('priority', f.priority);
  if (f.assignee !== 'any') p.set('assignee', f.assignee);
  return `/app/tasks?${p}`;
}

/** "this week" / "last week" for 7 days, otherwise "the previous N days". */
function words(days: number, custom: boolean) {
  if (!custom && days === 7) return { previous: 'last week', previousShort: 'previous 7 days' };
  if (!custom && days === 365) return { previous: 'the year before', previousShort: 'previous year' };
  return { previous: `the previous ${days} days`, previousShort: `previous ${days} days` };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
const pct = (part: number, whole: number) => `${Math.round((part / whole) * 100)}%`;
const CARD = 'min-w-0 rounded-md border border-divider bg-elevated';
const H2 = 'text-[19px] font-bold tracking-[-0.02em]';
const LINK = 'inline-flex items-center gap-1 rounded-sm text-sm font-semibold text-accent hover:underline';

/* ---------------- Page ---------------- */

export function Insights() {
  const mobile = useMedia(MOBILE_QUERY);
  const [view, setView] = useState<View>(readView);
  const [grain, setGrain] = useState<Grain | null>(null);
  const now = Date.now();
  const tasks = state.value.tasks;
  const hasTasks = tasks.some((t) => !t.deletedAt);
  const request = toRequest(view);
  // Nothing to aggregate on an account with no tasks: skip the request and show the onboarding.
  const { data, error, loading, retry } = useAnalytics(request, hasTasks);
  const bounds = localBounds(view, now);
  const custom = view.range === 'custom';

  const update = (patch: Partial<View>) => {
    const next = { ...view, ...patch };
    setView(next);
    writeView(next);
    if (patch.range || patch.from) setGrain(null);
  };
  const reset = () => update({ filter: NO_FILTER, range: String(DEFAULT_RANGE) as RangeKey, from: '', to: '' });
  const filtered = filterCount(view.filter) > 0;

  return (
    <div>
      {mobile ? (
        <div class="insight-controls">
          <h1 class="sr-only">Insights</h1>
          <Popover sheet label="Time range" kind="dialog" width={340}
            panelClass="insight-range rounded-md border border-divider bg-elevated p-4 shadow-float"
            trigger={(props) => (
              <button type="button" {...props}>
                {formatRange(bounds.start, bounds.end)} <Icon name="chevronDown" size={15} />
              </button>
            )}>
            {(close) => (
              <>
                <div class="mb-4 grid grid-cols-2 gap-2">
                  {RANGES.map(({ days, label }) => (
                    <Button key={days} data-autofocus={days === 7 || undefined} aria-pressed={view.range === String(days)} onClick={() => {
                      update({ range: String(days) as RangeKey, from: '', to: '' });
                      close();
                    }}>{label}</Button>
                  ))}
                </div>
                <CustomRangeForm initialFrom={dateKey(bounds.start)} initialTo={dateKey(bounds.end)}
                  min={dateKey(addDays(now, -MAX_BACK_DAYS))} max={dateKey(now)} onCancel={close}
                  onApply={(from, to) => { update({ range: 'custom', from, to }); close(); }} />
              </>
            )}
          </Popover>
          <FiltersButton filter={view.filter} onChange={(filter) => update({ filter })} mobile />
        </div>
      ) : (
        <div class="mb-5 flex flex-wrap items-center justify-between gap-x-6 gap-y-4">
          <div class="flex min-w-0 flex-wrap items-baseline gap-x-6 gap-y-1">
            <h1 class="text-[31px] leading-tight font-bold tracking-[-0.03em] max-sm:sr-only">Insights</h1>
            <p class="text-[13px] text-secondary tabular-nums">
              <span class="sr-only">Showing </span>
              {formatRange(bounds.start, bounds.end)}
              {loading && data && <span class="ml-2 text-mute">Updating…</span>}
            </p>
          </div>
          <div class="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <FiltersButton filter={view.filter} onChange={(filter) => update({ filter })} />
            <RangePicker view={view} now={now} onPreset={(r) => update({ range: r, from: '', to: '' })} onCustom={(from, to) => update({ range: 'custom', from, to })} />
          </div>
        </div>
      )}
      {mobile && loading && data && <p role="status">Updating…</p>}
      {(filtered || custom) && <ActiveFilters view={view} onChange={update} onReset={reset} />}

      {!hasTasks ? (
        <Onboarding mobile={mobile} />
      ) : error && !data ? (
        <section role="alert" class={`${CARD} flex flex-wrap items-center gap-4 px-5 py-4`}>
          <Icon name="alert" size={20} class="text-danger" />
          <div class="min-w-0 flex-1">
            <p class="text-sm font-semibold">Insights couldn’t load</p>
            <p class="mt-0.5 text-[13px] text-secondary">{error} Your tasks are safe; only the figures are missing.</p>
          </div>
          <Button onClick={retry} icon="refresh">
            Try Again
          </Button>
        </section>
      ) : !data ? (
        <LoadingSkeleton />
      ) : (
        <>
          {error && (
            <p role="status" class="mb-4 flex items-center gap-2 text-[13px] text-warning">
              <Icon name="alert" size={14} />
              Showing saved figures. {error}
              <button type="button" class="font-semibold underline-offset-2 hover:underline" onClick={retry}>
                Retry
              </button>
            </p>
          )}
          <Dashboard
            mobile={mobile}
            data={data}
            now={now}
            filter={view.filter}
            custom={custom}
            grain={grain ?? (data.days > 30 ? 'week' : 'day')}
            setGrain={setGrain}
            onReset={reset}
            onExplore={view.range === '7' && !filtered ? () => update({ range: '30' }) : undefined}
          />
        </>
      )}
    </div>
  );
}

/* ---------------- Range and filters ---------------- */

function RangePicker({ view, now, onPreset, onCustom }: { view: View; now: number; onPreset: (r: RangeKey) => void; onCustom: (from: string, to: string) => void }) {
  const custom = view.range === 'custom';
  return (
    <div class="flex w-full min-w-0 items-center gap-1 rounded-[12px] border border-divider bg-elevated p-1 sm:w-auto">
      <Segmented
        label="Time range"
        value={custom ? ('' as RangeKey) : view.range}
        onChange={onPreset}
        options={RANGES.map((r) => ({ value: String(r.days) as RangeKey, label: r.label }))}
        className="h-[34px] min-w-0 flex-1 border-0! bg-transparent! p-0! sm:w-[320px]"
        optionClassName="flex-1 justify-center whitespace-nowrap px-1 max-sm:text-[13px]"
      />
      <CustomRange view={view} now={now} onApply={onCustom} />
    </div>
  );
}

function CustomRange({ view, now, onApply }: { view: View; now: number; onApply: (from: string, to: string) => void }) {
  const custom = view.range === 'custom';
  const today = dateKey(now);
  const min = dateKey(addDays(now, -MAX_BACK_DAYS));
  const label = custom ? `${formatDate(fromDateKey(view.from).getTime())} – ${formatDate(fromDateKey(view.to).getTime())}` : 'Custom';
  return (
    <Popover
      label="Custom date range"
      kind="dialog"
      width={300}
      panelClass="rounded-md border border-divider bg-elevated p-4 shadow-float"
      trigger={(p) => (
        <button
          type="button"
          class={`inline-flex h-[34px] shrink-0 items-center rounded-sm px-2 text-sm whitespace-nowrap max-sm:text-[13px] sm:px-3 transition-colors duration-150 ${custom ? 'bg-accent-soft font-semibold text-accent' : 'text-secondary hover:bg-hover hover:text-ink'}`}
          {...p}
        >
          {custom && <span class="sr-only">Custom range: </span>}
          {label}
        </button>
      )}
    >
      {(close) => <CustomRangeForm initialFrom={view.from || dateKey(addDays(now, -13))} initialTo={view.to || today} min={min} max={today} onApply={(f, t) => {
            onApply(f, t);
            close();
          }} onCancel={close} />}
    </Popover>
  );
}

function CustomRangeForm({ initialFrom, initialTo, min, max, onApply, onCancel }: { initialFrom: string; initialTo: string; min: string; max: string; onApply: (from: string, to: string) => void; onCancel: () => void }) {
  const [from, setFrom] = useState(initialFrom);
  const [to, setTo] = useState(initialTo);
  const id = useId();
  const problem =
    !DATE_KEY.test(from) || !DATE_KEY.test(to)
      ? 'Pick both dates.'
      : from > to
        ? 'The start date must be on or before the end date.'
        : to > max
          ? 'The end date can’t be in the future.'
          : from < min
            ? `Ranges can start at most ${MAX_BACK_DAYS} days back.`
            : daysBetween(from, to) > 365
              ? 'A range can cover at most 365 days.'
              : null;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!problem) onApply(from, to);
      }}
    >
      <p class="text-sm font-semibold">Custom range</p>
      <p class="mt-0.5 text-xs text-secondary">Compared with the same number of days just before.</p>
      <div class="mt-3 grid grid-cols-2 gap-2">
        <label class="text-xs text-secondary" for={`${id}-from`}>
          From
          <input id={`${id}-from`} data-autofocus type="date" class="field mt-1" value={from} min={min} max={max} onInput={(e) => setFrom(e.currentTarget.value)} />
        </label>
        <label class="text-xs text-secondary" for={`${id}-to`}>
          To
          <input id={`${id}-to`} type="date" class="field mt-1" value={to} min={min} max={max} onInput={(e) => setTo(e.currentTarget.value)} />
        </label>
      </div>
      <p class={`mt-2 min-h-4 text-xs ${problem ? 'text-danger' : 'text-secondary'}`} aria-live="polite">
        {problem ?? `${plural(daysBetween(from, to), 'day')}`}
      </p>
      <div class="mt-3 flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" type="submit" disabled={!!problem}>
          Apply
        </Button>
      </div>
    </form>
  );
}

function FiltersButton({ filter, onChange, mobile }: { mobile?: boolean; filter: InsightFilter; onChange: (f: InsightFilter) => void }) {
  const n = filterCount(filter);
  const s = state.value;
  const id = useId();
  const select = (key: keyof InsightFilter, label: string, options: { value: string; label: string }[]) => mobile ? (
    <MobileChoice stacked label={label} value={filter[key]} options={options}
      onChange={(value) => onChange({ ...filter, [key]: value })} />
  ) : (
    <label class="block text-xs font-medium text-secondary" for={`${id}-${key}`}>
      {label}
      <select id={`${id}-${key}`} class="field mt-1 text-sm" value={filter[key]} onChange={(e) => onChange({ ...filter, [key]: e.currentTarget.value })}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <Popover
      label="Insights filters"
      sheet
      kind="dialog"
      width={300}
      panelClass={mobile ? 'entry-picker' : 'rounded-md border border-divider bg-elevated p-4 shadow-float'}
      trigger={(p) => (
        <button type="button" class={buttonClass('secondary', 'md', `h-[44px] font-semibold ${n ? 'border-accent/50! text-accent!' : ''}`)} {...p}>
          {!mobile && <Icon name="filter" size={16} />}
          Filters{mobile && !n && " +"}
          {n > 0 && <span class="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-accent-soft px-1.5 text-xs tabular-nums">{n}</span>}
        </button>
      )}
    >
      {(close) => (
        <div class="space-y-3">
          {mobile ? <header><h3>Filter insights</h3></header> : <p class="text-sm font-semibold">Filter insights</p>}
          {select('category', 'Category', [{ value: 'any', label: 'All categories' }, ...s.categories.map((c) => ({ value: c.id, label: c.name })), { value: 'none', label: 'Uncategorised' }])}
          {select('priority', 'Priority', [{ value: 'any', label: 'All priorities' }, ...PRIORITIES.map((p) => ({ value: p, label: PRIORITY_LABEL[p] }))])}
          {select('assignee', 'Assignee', [{ value: 'any', label: 'Anyone' }, ...s.members.map((m) => ({ value: m.id, label: m.id === 'me' ? `${m.name} (you)` : m.name }))])}
          <div class={mobile ? 'entry-date-actions' : 'flex justify-between gap-2 pt-1'}>
            <Button size="sm" variant="ghost" disabled={!n} onClick={() => onChange(NO_FILTER)}>
              Reset
            </Button>
            <Button size="sm" variant={mobile ? 'primary' : 'secondary'} onClick={close}>
              Done
            </Button>
          </div>
        </div>
      )}
    </Popover>
  );
}

function ActiveFilters({ view, onChange, onReset }: { view: View; onChange: (p: Partial<View>) => void; onReset: () => void }) {
  const f = view.filter;
  const chips: { key: string; label: string; clear: () => void }[] = [];
  if (view.range === 'custom')
    chips.push({ key: 'range', label: formatRange(fromDateKey(view.from).getTime(), fromDateKey(view.to).getTime()), clear: () => onChange({ range: String(DEFAULT_RANGE) as RangeKey, from: '', to: '' }) });
  if (f.category !== 'any')
    chips.push({
      key: 'category',
      label: f.category === 'none' ? 'Uncategorised' : (categoriesById.value.get(f.category)?.name ?? 'Deleted category'),
      clear: () => onChange({ filter: { ...f, category: 'any' } }),
    });
  if (f.priority !== 'any') chips.push({ key: 'priority', label: `${PRIORITY_LABEL[f.priority as Priority]} priority`, clear: () => onChange({ filter: { ...f, priority: 'any' } }) });
  if (f.assignee !== 'any')
    chips.push({ key: 'assignee', label: state.value.members.find((m) => m.id === f.assignee)?.name ?? 'Unknown member', clear: () => onChange({ filter: { ...f, assignee: 'any' } }) });
  return (
    <ul class="-mt-1 mb-4 flex flex-wrap items-center gap-2" aria-label="Active filters">
      {chips.map((c) => (
        <li key={c.key} class="inline-flex h-8 items-center gap-1 rounded-full border border-divider bg-elevated pr-1 pl-3 text-[13px]">
          <span class="max-w-[200px] truncate">{c.label}</span>
          <button type="button" aria-label={`Remove ${c.label}`} class="inline-flex size-6 items-center justify-center rounded-full text-secondary hover:bg-hover hover:text-ink" onClick={c.clear}>
            <Icon name="x" size={13} />
          </button>
        </li>
      ))}
      <li>
        <button type="button" class="h-8 rounded-sm px-2 text-[13px] font-semibold text-accent hover:underline" onClick={onReset}>
          Reset filters
        </button>
      </li>
    </ul>
  );
}

/* ---------------- States ---------------- */

function Onboarding({ mobile }: { mobile: boolean }) {
  const steps: { icon: IconName; title: string; body: string }[] = [
    { icon: 'plus', title: 'Add tasks', body: 'Capture what’s on your plate. Created and completed tasks chart here.' },
    { icon: 'calendar', title: 'Give them due dates', body: 'Deadlines unlock on-time rates and your upcoming workload.' },
    { icon: 'check', title: 'Complete a few', body: 'Your streak, best days and category trends build from there.' },
  ];
  return (
    <section class={`${CARD} p-5 sm:p-6`} aria-labelledby="onboarding-title">
      <div class="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 id="onboarding-title" class={H2}>
            Your insights start with your first task
          </h2>
          <p class="mt-1 text-sm text-secondary">Nothing to measure yet. Here’s how this page fills in.</p>
        </div>
        {!mobile && <Button variant="primary" icon="plus" onClick={() => openQuickAdd()}>
          Add Task
        </Button>}
      </div>
      <ol class="mt-5 grid gap-3 sm:grid-cols-3">
        {steps.map((s, i) => (
          <li key={s.title} class="flex gap-3 rounded-sm bg-hover/50 p-3.5">
            <span class="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent" aria-hidden="true">
              <Icon name={s.icon} size={15} />
            </span>
            <div>
              <p class="text-sm font-semibold">
                <span class="sr-only">Step {i + 1}: </span>
                {s.title}
              </p>
              <p class="mt-0.5 text-[13px] text-secondary">{s.body}</p>
            </div>
          </li>
        ))}
      </ol>
      <p class="mt-4 text-[13px] text-secondary">
        Want to look around first?{' '}
        <a href="/app/settings#data" class="font-semibold text-accent hover:underline">
          Load sample data in Settings
        </a>
        .
      </p>
    </section>
  );
}

function LoadingSkeleton() {
  const bar = 'animate-shimmer rounded-sm bg-hover motion-reduce:animate-none';
  return (
    <div aria-busy="true">
      <p class="sr-only" role="status">
        Loading insights…
      </p>
      <div class={`${CARD} h-[92px]`} />
      <div class="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} class={`${CARD} h-[128px] p-[18px]`}>
            <div class={`${bar} h-3.5 w-24`} />
            <div class={`${bar} mt-3 h-8 w-14`} />
            <div class={`${bar} mt-3 h-3 w-36`} />
          </div>
        ))}
      </div>
      <div class="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-[664fr_381fr]">
        <div class={`${CARD} h-[264px] p-5`}>
          <div class={`${bar} h-5 w-32`} />
          <div class={`${bar} mt-10 h-[144px]`} />
        </div>
        <div class={`${CARD} h-[264px] p-5`}>
          <div class={`${bar} h-5 w-44`} />
          <div class={`${bar} mt-6 h-2.5`} />
          <div class={`${bar} mt-6 h-24`} />
        </div>
      </div>
    </div>
  );
}

/* ---------------- Dashboard ---------------- */

function Dashboard({
  mobile,
  data,
  now,
  filter,
  custom,
  grain,
  setGrain,
  onReset,
  onExplore,
}: {
  mobile: boolean;
  data: Analytics;
  now: number;
  filter: InsightFilter;
  custom: boolean;
  grain: Grain;
  setGrain: (g: Grain) => void;
  onReset: () => void;
  onExplore?: () => void;
}) {
  const s = state.value;
  const tasks = s.tasks;
  const [inspect, setInspect] = useState<keyof Omit<DeadlineGroups, 'passed'> | null>(null);
  const start = dayToMs(data.start);
  const end = addDays(dayToMs(data.today), 1).getTime();
  const prevStart = dayToMs(data.start - data.days);
  const dl = deadlineGroups(tasks, start, end, now, filter);
  const dlPrev = deadlineGroups(tasks, prevStart, start, now, filter);
  const overdue = overdueNow(tasks, now, filter);
  const workload = upcomingWorkload(tasks, now, s.settings.dailyCapacityMin, filter);
  const c = data.current;
  const p = data.previous;
  const w = words(data.days, custom);
  const comparable = p.created + p.completed + dlPrev.passed > 0;
  const nextWeek = startOfWeek(addDays(now, 7), s.settings.weekStart);
  const planHref = `/app/calendar?view=week&date=${dateKey(nextWeek)}`;
  const overdueHref = tasksHref(filter, { due: 'overdue' });
  const summary = summarize({
    overdue: overdue.length,
    completed: c.completed,
    previousCompleted: p.completed,
    comparable,
    previousWords: w.previous,
    reschedules: c.reschedules,
    rescheduledTasks: c.rescheduledTasks,
    postponed: c.postponed,
    workload,
    overdueHref,
    planHref,
  });
  const rescheduled = data.rescheduledTop.map((r) => ({ ...r, task: tasksById.value.get(r.taskId) })).filter((r): r is typeof r & { task: Task } => !!r.task && !r.task.deletedAt).slice(0, 5);
  const filtered = filterCount(filter) > 0;
  const nothingMatches = filtered && !tasks.some((t) => !t.deletedAt && matchesInsightFilter(t, filter));

  if (nothingMatches)
    return (
      <section class={`${CARD} flex flex-wrap items-center gap-4 px-5 py-4`}>
        <div class="min-w-0 flex-1">
          <p class="text-sm font-semibold">No tasks match these filters</p>
          <p class="mt-0.5 text-[13px] text-secondary">Remove a filter to see insights again.</p>
        </div>
        <Button onClick={onReset}>Reset Filters</Button>
      </section>
    );

  const has = {
    activity: c.created + c.completed > 0,
    deadlines: dl.passed > 0,
    workload: workload.some((d) => d.count > 0),
    schedule: rescheduled.length > 0,
    patterns: c.completed > 0,
  };
  const showInspect = (k: typeof inspect) => {
    setInspect(k);
    requestAnimationFrame(() => document.getElementById('deadline-breakdown')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  };

  const breakdowns = (
    <>
      <BarList
        title="Completed by category"
        color="bg-chart-completed"
        rows={data.byCategory
          .filter((r) => r.completed > 0)
          .map((r) => ({ key: r.key ?? 'none', label: r.key == null ? 'Uncategorised' : (categoriesById.value.get(r.key)?.name ?? 'Deleted category'), n: r.completed, previous: r.previous }))}
      />
      <BarList
        title="Completed by priority"
        color="bg-chart-created"
        rows={[...data.byPriority]
          .filter((r) => r.completed > 0)
          .sort((a, b) => PRIORITIES.indexOf(a.key as Priority) - PRIORITIES.indexOf(b.key as Priority))
          .map((r) => ({ key: r.key ?? '', label: PRIORITY_LABEL[r.key as Priority] ?? String(r.key), n: r.completed, previous: r.previous }))}
      />
    </>
  );
  const deadlines = has.deadlines && <DeadlineBreakdown groups={dl} custom={custom} days={data.days} inspect={inspect} setInspect={setInspect} />;
  const changes = has.schedule && <ScheduleChanges data={data} rows={rescheduled} mobile={mobile} />;
  const recurring = data.recurring.length > 0 && <Recurring data={data} />;

  if (mobile) {
    const inspectOverdue = () => {
      setInspect('overdue');
      const panel = document.querySelector<HTMLDetailsElement>('#mobile-deadlines');
      if (panel) {
        panel.open = true;
        panel.querySelector('summary')?.focus();
        panel.scrollIntoView({ block: 'start' });
      }
    };
    return (
      <div class="phone-insights">
        <MobileOverview data={data} deadlines={dl} previous={dlPrev} overdue={overdue.length}
          overdueHref={overdueHref} planHref={planHref} completedHref={tasksHref(filter, { status: 'done' })}
          inspectOverdue={inspectOverdue} />
        <MobileActivity data={data} grain={grain} setGrain={setGrain} onExplore={onExplore} />
        <MobileWorkload days={workload} />
        {changes || <p class="insight-card">{c.reschedules ? 'Task details unavailable for recorded changes.' : 'No schedule changes recorded in this period.'}</p>}
        <div class="insight-details">
          <Disclosure id="mobile-deadlines" title={has.deadlines ? `Deadlines · ${dl.onTime.length} of ${dl.passed} on time` : 'Deadlines'}>
            {deadlines || <p>No deadlines passed in this period.</p>}
          </Disclosure>
          <Disclosure title="Category and priority">
            {has.patterns ? breakdowns : <p>No completions in this period.</p>}
          </Disclosure>
          <Disclosure title="Streaks and recurring tasks">
            <Patterns data={data} />
            {recurring || <p>No recurring activity recorded.</p>}
          </Disclosure>
        </div>
      </div>
    );
  }

  return (
    <>
      {summary && <SummaryBanner s={summary} />}

      <div class="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          label="Tasks completed"
          info="Tasks marked done in this period and still done. Reopened tasks count when they’re completed again."
          value={c.completed.toLocaleString('en-US')}
          sub={comparable ? <Delta diff={c.completed - p.completed} good="up" suffix={`vs. ${w.previousShort}`} /> : `${p.completed} in the ${w.previousShort}`}
          href={c.completed ? tasksHref(filter, { status: 'done' }) : undefined}
          linkLabel="Open completed tasks"
        />
        <KpiCard
          label="Due tasks finished"
          info="Of the deadlines that passed in this period, the share that’s done, whether on time or late."
          value={dl.passed ? pct(dl.onTime.length + dl.late.length, dl.passed) : '—'}
          sub={dl.passed ? `${dl.onTime.length + dl.late.length} of ${plural(dl.passed, 'due task')}` : 'No deadlines passed yet'}
        />
        <KpiCard
          label="On-time completion"
          info="Of the deadlines that passed in this period, the share finished by the deadline. All-day tasks count until the end of their day."
          value={dl.passed ? pct(dl.onTime.length, dl.passed) : '—'}
          sub={dl.passed ? `${dl.onTime.length} of ${dl.passed} met their deadline` : 'No deadlines passed yet'}
        />
        <KpiCard
          label="Still overdue"
          info="Deadlines that passed in this period on tasks that are still open."
          value={dl.passed ? String(dl.overdue.length) : '—'}
          danger={dl.overdue.length > 0}
          sub={
            !dl.passed ? (
              'No deadlines passed yet'
            ) : dlPrev.passed ? (
              <Delta diff={dl.overdue.length - dlPrev.overdue.length} good="down" suffix={`vs. ${w.previousShort}`} />
            ) : dl.overdue.length === dl.passed ? (
              `All ${plural(dl.passed, 'deadline')} passed`
            ) : (
              `${dl.overdue.length} of ${plural(dl.passed, 'passed deadline')}`
            )
          }
          onClick={dl.overdue.length ? () => showInspect('overdue') : undefined}
          linkLabel="Show the overdue tasks"
        />
      </div>

      <Pair
        left={has.activity && <TaskActivity data={data} grain={grain} setGrain={setGrain} />}
        right={deadlines}
      />
      <Pair left={has.workload && <Workload days={workload} />} right={changes} />

      {has.patterns && (
        <div class="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {breakdowns}
          <Patterns data={data} />
        </div>
      )}
      {recurring}

      <Unavailable has={has} onExplore={onExplore} />
    </>
  );
}

/** Two cards side by side on wide screens; one alone takes the full row; none renders nothing. */
function Pair({ left, right }: { left: ComponentChildren; right: ComponentChildren }) {
  if (!left && !right) return null;
  if (!left || !right) return <div class="mt-4">{left || right}</div>;
  return (
    <div class="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-[664fr_381fr]">
      {left}
      {right}
    </div>
  );
}

/** Everything that has no data yet, in one compact note instead of empty cards. */
function Unavailable({ has, onExplore }: { has: Record<'activity' | 'deadlines' | 'workload' | 'schedule' | 'patterns', boolean>; onExplore?: () => void }) {
  const notes: string[] = [];
  if (!has.activity) notes.push('Task activity appears once you create or complete tasks in this period.');
  if (!has.deadlines) notes.push('Deadline outcomes appear after a due date in this period passes.');
  if (!has.workload) notes.push('Upcoming workload appears when tasks are due or planned in the next 7 days.');
  if (!has.patterns) notes.push('Category, priority and weekday trends appear once you complete tasks.');
  if (!has.schedule && notes.length) notes.push('Schedule changes appear after you move a due date.');
  if (!notes.length) return null;
  return (
    <section class="mt-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-3 border-t border-divider pt-5" aria-labelledby="unavailable-title">
      <div class="min-w-0">
        <h2 id="unavailable-title" class="text-[15px] font-semibold">
          More insights as you go
        </h2>
        <ul class="mt-1.5 space-y-1 text-[13px] text-secondary">
          {notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      </div>
      <div class="flex flex-wrap gap-4">
        {!has.workload && (
          <a href="/app/calendar" class={LINK}>
            Open calendar <span aria-hidden="true">→</span>
          </a>
        )}
        {onExplore && (
          <button type="button" class={LINK} onClick={onExplore}>
            Explore last 30 days <span aria-hidden="true">→</span>
          </button>
        )}
      </div>
    </section>
  );
}

/* ---------------- Summary and KPIs ---------------- */

function SummaryBanner({ s }: { s: Summary }) {
  const icon: IconName = s.tone === 'warning' ? 'alert' : s.tone === 'positive' ? 'insights' : 'clock';
  const tint = s.tone === 'warning' ? 'bg-warning-soft text-warning' : 'bg-accent-soft text-accent';
  const local = s.action?.href.startsWith('#');
  return (
    <section class="flex flex-wrap items-center gap-x-5 gap-y-3 rounded-md border border-accent/25 bg-accent-soft/60 px-5 py-4" aria-label="Summary">
      <span class={`inline-flex size-11 shrink-0 items-center justify-center rounded-full ${tint}`} aria-hidden="true">
        <Icon name={icon} size={20} />
      </span>
      <div class="min-w-0 flex-1 basis-64">
        <p class="text-[19px] leading-snug font-bold tracking-[-0.02em]">{s.title}</p>
        <p class="mt-0.5 text-sm text-secondary">{s.body}</p>
      </div>
      {s.action && (
        <a
          href={s.action.href}
          onClick={
            local
              ? (e) => {
                  e.preventDefault();
                  document.querySelector(s.action?.href ?? '')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                  (document.querySelector(`${s.action?.href} h2`) as HTMLElement | null)?.focus?.();
                }
              : undefined
          }
          class={buttonClass('primary', 'md', 'h-[42px] w-full font-semibold sm:w-auto')}
        >
          {s.action.label}
          <Icon name="arrowRight" size={15} />
        </a>
      )}
    </section>
  );
}

function Delta({ diff, good, suffix }: { diff: number; good: 'up' | 'down'; suffix: string }) {
  if (diff === 0) return <span>Same as {suffix.replace(/^vs\. /, '')}</span>;
  const better = good === 'up' ? diff > 0 : diff < 0;
  return (
    <span class={better ? 'text-accent' : 'text-danger'}>
      <span aria-hidden="true">{diff > 0 ? '↑' : '↓'} </span>
      <span class="sr-only">{diff > 0 ? 'Up' : 'Down'} </span>
      {Math.abs(diff).toLocaleString('en-US')} {suffix}
    </span>
  );
}

function InfoTip({ label, text }: { label: string; text: string }) {
  const id = useId();
  return (
    <span class="group/tip relative z-10 inline-flex">
      <button type="button" aria-label={`About ${label}`} aria-describedby={id} class="inline-flex size-5 items-center justify-center rounded-full text-mute hover:text-ink focus-visible:text-ink">
        <Icon name="circle" size={13} />
        <span class="absolute text-[9px] font-bold" aria-hidden="true">
          i
        </span>
      </button>
      <span
        id={id}
        role="tooltip"
        class="pointer-events-none invisible absolute top-full left-1/2 z-20 mt-1.5 w-60 -translate-x-1/2 rounded-sm border border-divider bg-elevated px-3 py-2 text-xs leading-relaxed font-normal text-secondary opacity-0 shadow-float transition-opacity duration-150 group-focus-within/tip:visible group-focus-within/tip:opacity-100 group-hover/tip:visible group-hover/tip:opacity-100"
      >
        {text}
      </span>
    </span>
  );
}

function KpiCard({
  label,
  info,
  value,
  sub,
  danger,
  href,
  onClick,
  linkLabel,
}: {
  label: string;
  info: string;
  value: string;
  sub: ComponentChildren;
  danger?: boolean;
  href?: string;
  onClick?: () => void;
  linkLabel?: string;
}) {
  // The whole card is the target; the info button sits above it.
  const stretch = "after:absolute after:inset-0 after:rounded-md after:content-['']";
  const valueEl = <span class={`text-[34px] leading-[1.15] font-bold tracking-[-0.03em] tabular-nums ${danger ? 'text-danger' : ''}`}>{value}</span>;
  return (
    <section class={`${CARD} relative p-[18px] transition-colors duration-150 ${href || onClick ? 'hover:border-accent/45' : ''}`}>
      <div class="flex items-center gap-1.5">
        <h2 class="truncate text-sm font-medium text-secondary">{label}</h2>
        <InfoTip label={label} text={info} />
      </div>
      <p class="mt-1">
        {href ? (
          <a href={href} class={`focus-visible:outline-none ${stretch} focus-visible:after:outline-2 focus-visible:after:outline-ring`} aria-label={`${value} ${label}. ${linkLabel}`}>
            {valueEl}
          </a>
        ) : onClick ? (
          <button type="button" class={`text-left focus-visible:outline-none ${stretch} focus-visible:after:outline-2 focus-visible:after:outline-ring`} aria-label={`${value} ${label}. ${linkLabel}`} onClick={onClick}>
            {valueEl}
          </button>
        ) : (
          valueEl
        )}
      </p>
      <p class="mt-1.5 truncate text-[13px] text-secondary">{sub}</p>
    </section>
  );
}

/* ---------------- Task activity ---------------- */

function TaskActivity({ data, grain, setGrain }: { data: Analytics; grain: Grain; setGrain: (g: Grain) => void }) {
  const bars = activitySeries(data, grain, state.value.settings.weekStart);
  const created = bars.reduce((a, b) => a + b.created, 0);
  const completed = bars.reduce((a, b) => a + b.completed, 0);
  return (
    <section class={`${CARD} flex flex-col px-5 pt-4 pb-4`}>
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h2 class={H2}>Task activity</h2>
        <Segmented
          label="Group by"
          value={grain}
          onChange={setGrain}
          options={[
            { value: 'day', label: 'Daily' },
            { value: 'week', label: 'Weekly' },
          ]}
          className="h-[38px] w-[168px]"
          optionClassName="flex-1 justify-center"
        />
      </div>
      <ul class="mt-1 flex gap-8 text-[13px] text-secondary tabular-nums" aria-label="Legend">
        <li class="inline-flex items-center gap-2">
          <span class="size-[9px] rounded-[2px] bg-chart-created" aria-hidden="true" />
          Created <span class="font-semibold text-ink">{created}</span>
        </li>
        <li class="inline-flex items-center gap-2">
          <span class="size-[9px] rounded-[2px] bg-chart-completed" aria-hidden="true" />
          Completed <span class="font-semibold text-ink">{completed}</span>
        </li>
      </ul>
      <BarChart bars={bars} grain={grain} created={created} completed={completed} />
    </section>
  );
}

function BarChart({ bars, grain, created, completed }: { bars: ActivityBar[]; grain: Grain; created: number; completed: number }) {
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
  const shown = active == null ? null : bars[active];
  const unit = grain === 'day' ? 'day' : 'week';
  const todayIdx = grain === 'day' ? n - 1 : -1;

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
                    class={`flex h-full min-w-0 flex-1 items-end justify-center rounded-t-[4px] transition-colors duration-150 ${active === i ? 'bg-hover/60' : ''}`}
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
            <div class="flex h-6 items-end text-xs text-secondary tabular-nums" aria-hidden="true">
              {bars.map((b, i) => (
                <div key={b.key} class="relative h-full min-w-0 flex-1">
                  {i % every === 0 && <span class={`absolute bottom-0 left-1/2 -translate-x-1/2 whitespace-nowrap ${i === todayIdx ? 'font-medium text-accent' : ''}`}>{b.label}</span>}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
      <details class="mt-3 text-[13px]">
        <summary class="w-fit cursor-pointer rounded-sm text-secondary hover:text-ink">Show as table</summary>
        <div class="mt-2 max-h-60 overflow-auto">
          <table class="w-full text-left text-xs tabular-nums">
            <caption class="sr-only">Tasks created and completed per {unit}</caption>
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

const OUTCOMES = [
  { key: 'onTime', label: 'On time', color: 'bg-chart-completed' },
  { key: 'late', label: 'Finished late', color: 'bg-chart-late' },
  { key: 'overdue', label: 'Still overdue', color: 'bg-chart-overdue' },
] as const;

const INSPECT_PAGE = 6;

function DeadlineBreakdown({
  groups,
  custom,
  days,
  inspect,
  setInspect,
}: {
  groups: DeadlineGroups;
  custom: boolean;
  days: number;
  inspect: keyof Omit<DeadlineGroups, 'passed'> | null;
  setInspect: (k: keyof Omit<DeadlineGroups, 'passed'> | null) => void;
}) {
  const [all, setAll] = useState(false);
  useEffect(() => setAll(false), [inspect]);
  const rows = OUTCOMES.map((o) => ({ ...o, tasks: groups[o.key] }));
  const open = rows.find((r) => r.key === inspect);
  const list = open ? (all ? open.tasks : open.tasks.slice(0, INSPECT_PAGE)) : [];
  return (
    <section id="deadline-breakdown" class={`${CARD} flex flex-col p-5`}>
      <h2 class={H2}>Deadline breakdown</h2>
      <p class="mt-1 text-[13px] text-secondary">
        {plural(groups.passed, 'deadline')} passed {custom || days !== 7 ? 'in this period' : 'in the last 7 days'}
      </p>
      <div class="mt-5 flex h-2.5 gap-[3px]" role="img" aria-label={rows.map((r) => `${r.label}: ${r.tasks.length}`).join(', ')}>
        {rows
          .filter((r) => r.tasks.length > 0)
          .map((r) => (
            <span key={r.key} class={`h-full min-w-1 rounded-full ${r.color}`} style={{ flexGrow: r.tasks.length, flexBasis: 0 }} />
          ))}
      </div>
      <ul class="mt-4 space-y-1 text-sm">
        {rows.map((r) => (
          <li key={r.key}>
            <button
              type="button"
              disabled={!r.tasks.length}
              aria-expanded={r.tasks.length ? inspect === r.key : undefined}
              aria-controls={r.tasks.length ? 'deadline-tasks' : undefined}
              onClick={() => setInspect(inspect === r.key ? null : r.key)}
              class="flex h-9 w-full items-center gap-3 rounded-sm px-1.5 text-left transition-colors duration-150 enabled:hover:bg-hover disabled:cursor-default"
            >
              <span class={`size-[9px] shrink-0 rounded-[2px] ${r.color}`} aria-hidden="true" />
              <span class="min-w-0 flex-1 truncate">{r.label}</span>
              <span class="font-semibold tabular-nums">{r.tasks.length}</span>
              <Icon name="chevronDown" size={14} class={`shrink-0 text-mute transition-transform duration-150 ${r.tasks.length ? '' : 'invisible'} ${inspect === r.key ? 'rotate-180' : ''}`} />
            </button>
          </li>
        ))}
      </ul>
      {open && (
        <div id="deadline-tasks" class="mt-2 border-t border-divider pt-3">
          <p class="text-xs font-semibold text-secondary">{open.label}</p>
          <ul class="mt-1.5 space-y-0.5">
            {list.map((t) => (
              <li key={t.id}>
                <button type="button" class="flex w-full items-baseline gap-3 rounded-sm px-1.5 py-1 text-left text-[13px] hover:bg-hover" onClick={() => openTask(t.id)}>
                  <span class="min-w-0 flex-1 truncate">{t.title}</span>
                  <span class="shrink-0 text-xs text-secondary tabular-nums">
                    {open.key === 'overdue' ? `Due ${formatDueShort(t.dueAt as number, t.allDay)}` : `Done ${formatDate(t.completedAt ?? t.updatedAt)}`}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {open.tasks.length > INSPECT_PAGE && (
            <button type="button" class="mt-1 px-1.5 text-[13px] font-semibold text-accent hover:underline" onClick={() => setAll(!all)}>
              {all ? 'Show fewer' : `Show all ${open.tasks.length}`}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

/* ---------------- Upcoming workload ---------------- */

function Workload({ days }: { days: WorkloadDay[] }) {
  const max = Math.max(1, ...days.map((d) => d.count));
  const first = days[0] as WorkloadDay;
  const last = days[days.length - 1] as WorkloadDay;
  const anyBusy = days.some((d) => d.busy);
  const anyMinutes = days.some((d) => d.minutes != null);
  const long = (ms: number) => `${formatWeekday(ms, 'long')}, ${formatDate(ms)}`;
  return (
    <section class={`${CARD} flex flex-col p-5`} aria-labelledby="workload-title">
      <div class="flex items-baseline justify-between gap-3">
        <h2 id="workload-title" class={H2}>
          Upcoming workload
        </h2>
        <p class="text-[13px] text-secondary tabular-nums">{formatRange(first.ms, last.ms)}</p>
      </div>
      <ol class="mt-4 grid flex-1 grid-cols-7 items-end gap-1.5 sm:gap-3">
        {days.map((d) => (
          <li key={d.key} class="min-w-0">
            <a
              href={`/app/calendar?view=day&date=${d.key}`}
              class="group flex flex-col items-center rounded-sm px-0.5 pt-1 pb-1.5 transition-colors duration-150 hover:bg-hover"
              aria-label={`${long(d.ms)}: ${plural(d.count, 'task')} scheduled${d.minutes != null ? `, about ${formatSpan(d.minutes * 60_000)}` : ''}${d.busy ? ', busy day' : ''}. Open in calendar.`}
            >
              <span class="text-sm font-semibold tabular-nums">{d.count}</span>
              <span class="mt-1 flex h-[110px] w-full items-end justify-center" aria-hidden="true">
                <span
                  class={`block w-full max-w-11 rounded-t-[5px] rounded-b-[2px] ${d.busy ? 'bg-chart-late' : 'bg-chart-completed'} ${d.count ? '' : 'opacity-0'}`}
                  style={{ height: `${Math.max(8, (d.count / max) * 100)}%` }}
                />
              </span>
              <span class={`mt-2 text-xs ${d.busy ? 'font-semibold text-warning' : 'text-secondary'}`}>{formatWeekday(d.ms)}</span>
              {d.minutes != null && <span class="mt-0.5 text-[11px] text-mute tabular-nums">{formatSpan(d.minutes * 60_000).replace(/ min$/, 'm').replace(/ h /, 'h ').replace(/ h$/, 'h')}</span>}
            </a>
          </li>
        ))}
      </ol>
      {(anyBusy || anyMinutes) && (
        <p class="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-secondary">
          {anyBusy && (
            <span class="inline-flex items-center gap-1.5">
              <span class="size-[9px] rounded-[2px] bg-chart-late" aria-hidden="true" />
              Busy day
            </span>
          )}
          {anyMinutes && <span>Times are shown only for days where every task has a duration.</span>}
        </p>
      )}
    </section>
  );
}

/* ---------------- Schedule changes ---------------- */

function ScheduleChanges({ data, rows, mobile }: { data: Analytics; mobile: boolean; rows: { taskId: string; changes: number; postponed: number; task: Task }[] }) {
  const c = data.current;
  return (
    <section id="schedule-changes" class={`${CARD} flex flex-col p-5`} aria-labelledby="schedule-title">
      <h2 id="schedule-title" tabIndex={-1} class={`${H2} focus:outline-none`}>
        Schedule changes
      </h2>
      <p class={mobile ? 'sr-only' : 'mt-1 text-[13px] text-secondary'}>
        {plural(c.reschedules, 'due-date change')} across {plural(c.rescheduledTasks, 'task')}
        {c.postponed > 0 && `, ${c.postponed} postponed`}
      </p>
      <ul class="mt-3 divide-y divide-divider">
        {rows.map((r) => {
          const other = r.changes - r.postponed;
          const detail = r.postponed ? `${r.postponed} postponed${other ? `, ${other} other` : ''}` : null;
          const content = (
            <>
              <div class="min-w-0 flex-1">
                <button type="button" class="block max-w-full truncate rounded-sm text-left text-sm font-medium hover:underline" onClick={() => openTask(r.task.id)} title={r.task.title}>
                  {r.task.title}
                </button>
                <p class="text-xs text-secondary tabular-nums">
                  {plural(r.changes, 'change')}
                  {detail && ` · ${detail}`}
                  {r.task.status === 'done' && ' · Done'}
                </p>
              </div>
              {r.task.status !== 'done' && (
                <ReschedulePicker
                  sheet={mobile}
                  label={`Reschedule ${r.task.title}`}
                  onPick={(day, when) => rescheduleTo([r.task.id], day.getTime(), `Rescheduled “${truncate(r.task.title)}” to ${when}`)}
                  onCustom={() => openTask(r.task.id)}
                />
              )}
            </>
          );
          return (
            <li key={r.taskId} class="flex items-center gap-3 py-2">
              {mobile ? (
                <details>
                  <summary>{r.task.title}<span>{plural(r.changes, 'change')} ›</span></summary>
                  <div class="flex items-center gap-2">{content}</div>
                </details>
              ) : content}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/* ---------------- Secondary analytics ---------------- */

function BarList({ title, rows, color }: { title: string; rows: { key: string; label: string; n: number; previous: number }[]; color: string }) {
  const max = Math.max(1, ...rows.map((r) => r.n));
  return (
    <section class={`${CARD} p-5`}>
      <h2 class="text-[17px] font-bold tracking-[-0.02em]">{title}</h2>
      <table class="mt-3 w-full text-sm tabular-nums">
        <caption class="sr-only">{title}, with the previous period for comparison</caption>
        <tbody>
          {rows.slice(0, 6).map((r) => (
            <tr key={r.key}>
              <th scope="row" class="max-w-[110px] truncate py-2 pr-3 text-left font-normal text-secondary">
                {r.label}
              </th>
              <td class="w-full py-2 pr-3">
                <span class="block h-1.5 overflow-hidden rounded-full bg-hover" aria-hidden="true">
                  <span class={`block h-full rounded-full ${color}`} style={{ width: `${(r.n / max) * 100}%` }} />
                </span>
              </td>
              <td class="py-2 text-right font-semibold" title={`${r.previous} in the previous period`}>
                {r.n}
                <span class="sr-only"> ({r.previous} in the previous period)</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function Patterns({ data }: { data: Analytics }) {
  const top = Math.max(...data.weekdays);
  const weekStart = state.value.settings.weekStart;
  const best = Array.from({ length: 7 }, (_, i) => (i + weekStart) % 7)
    .filter((d) => top > 0 && data.weekdays[d] === top)
    .map((d) => formatWeekday(new Date(2024, 0, 7 + d).getTime()));
  const items = [
    { label: 'Most completions', value: best.length && best.length < 4 ? best.join(', ') : best.length ? 'Spread evenly' : '—' },
    { label: 'Average time to finish', value: formatSpan(data.current.avgCompletionMs) },
    { label: 'Current streak', value: plural(data.streak.current, 'day'), hint: data.streak.longest > data.streak.current ? `Best: ${plural(data.streak.longest, 'day')}` : undefined },
  ];
  return (
    <section class={`${CARD} p-5`}>
      <h2 class="text-[17px] font-bold tracking-[-0.02em]">Completion patterns</h2>
      <dl class="mt-3 space-y-3 text-sm">
        {items.map((x) => (
          <div key={x.label} class="flex items-baseline justify-between gap-3">
            <dt class="text-secondary">{x.label}</dt>
            <dd class="text-right font-semibold tabular-nums">
              {x.value}
              {x.hint && <span class="block text-xs font-normal text-mute">{x.hint}</span>}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function Recurring({ data }: { data: Analytics }) {
  const titles = tasksById.value;
  return (
    <section class={`${CARD} mt-4 p-5`}>
      <h2 class="text-[17px] font-bold tracking-[-0.02em]">Recurring consistency</h2>
      <p class="mt-1 text-[13px] text-secondary">Completions of repeating and perpetual tasks in this period.</p>
      <div class="mt-3 overflow-x-auto">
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
                <td class="py-2 text-right">{r.completed ? pct(r.onSchedule, r.completed) : '—'}</td>
                <td class="py-2 text-right">{r.activeDays}</td>
                <td class="py-2 text-right text-secondary">{r.previous}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
