import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { MobileChoice } from '../components/MobileChoice';
import type { Analytics } from '../lib/analytics';
import { formatDate, formatWeekday } from '../lib/dates';
import { activitySeries, type Grain, formatSpan, labelEvery } from '../lib/insights';
import type { DeadlineGroups, WorkloadDay } from '../lib/insights-local';
import { state } from '../lib/store';
import { Icon } from '../ui/icons';
import './insights-mobile.css';

export function MobileOverview({ data, deadlines, previous, overdue, overdueHref, planHref, completedHref, inspectOverdue }: {
  data: Analytics;
  deadlines: DeadlineGroups;
  previous: DeadlineGroups;
  overdue: number;
  overdueHref: string;
  planHref: string;
  completedHref: string;
  inspectOverdue: () => void;
}) {
  const c = data.current;
  const diff = c.completed - data.previous.completed;
  const review = overdue > 0 && diff <= 0;
  const count = review ? overdue : diff ? Math.abs(diff) : c.completed;
  const noun = count === 1 ? 'task' : 'tasks';
  const title = review ? `${count} ${noun} ${count === 1 ? 'is' : 'are'} overdue`
    : diff ? `${count} ${diff > 0 ? 'more' : 'fewer'} ${noun} finished` : `${count} ${noun} finished`;
  const period = `${data.days} ${data.days === 1 ? 'day' : 'days'}`;
  const { passed, onTime, late } = deadlines;
  const remaining = deadlines.overdue.length;
  const rate = (label: string, n: number) => (
    <div>
      {label}
      <strong>{passed ? `${Math.round(100 * n / passed)}%` : '—'}</strong>
      {passed ? `${n} of ${passed}` : 'No deadlines passed'}
    </div>
  );
  const overdueMetric = <>
    Still overdue
    <strong class={remaining ? 'text-danger' : ''}>{remaining}</strong>
    {previous.passed ? `Previously ${previous.overdue.length}` : `Of ${passed} ${passed === 1 ? 'deadline' : 'deadlines'}`}
  </>;
  const completedMetric = <>Completed<strong>{c.completed}</strong>Previously {data.previous.completed}</>;
  return (
    <>
      <section class="insight-card insight-summary">
        <h2>{title}</h2>
        <p>{review ? c.reschedules
          ? `${c.reschedules} schedule change${c.reschedules === 1 ? '' : 's'} across ${c.rescheduledTasks} task${c.rescheduledTasks === 1 ? '' : 's'}.`
          : 'Check which deadlines still work.'
          : diff ? `Compared with the previous ${period}.` : `Also ${c.completed} in the previous ${period}.`}</p>
        <a href={review ? overdueHref : planHref}>{review ? 'Review overdue tasks' : 'Review next week'} →</a>
      </section>
      <div class="insight-metrics">
        {c.completed ? <a href={completedHref}>{completedMetric}</a> : <div>{completedMetric}</div>}
        {remaining ? <button type="button" onClick={inspectOverdue}>{overdueMetric}</button> : <div>{overdueMetric}</div>}
        {rate('Due tasks finished', onTime.length + late.length)}
        {rate('On time', onTime.length)}
      </div>
    </>
  );
}

export function MobileActivity({ data, grain, setGrain, onExplore }: {
  data: Analytics;
  grain: Grain;
  setGrain: (grain: Grain) => void;
  onExplore?: () => void;
}) {
  const [table, setTable] = useState(false);
  const { created, completed } = data.current;
  if (!completed) return (
    <section class="insight-card insight-limited">
      <h2>{onExplore ? 'Activity this week' : 'Activity'}</h2>
      <p>{created} created · 0 completed</p>
      <p>Finish tasks to see weekday trends.</p>
      {onExplore && <button type="button" onClick={onExplore}>Explore last 30 days →</button>}
    </section>
  );
  const bars = activitySeries(data, grain, state.value.settings.weekStart);
  const max = Math.max(1, ...bars.flatMap(b => [b.created, b.completed]));
  const short = grain === 'day' && bars.length <= 7;
  const step = labelEvery(bars.length, 4);
  // Daily detail for long periods stays available in the table without subpixel bars.
  const showTable = table || bars.length > 90;
  return (
    <section class="insight-card insight-activity">
      <header>
        <h2>Activity</h2>
        <button type="button" onClick={() => {
          if (bars.length > 90) setGrain('week');
          setTable(!showTable);
        }}>{showTable ? 'Chart' : 'Table'} ›</button>
      </header>
      <p><span>{created} created</span> <span>{completed} completed</span></p>
      {(table || data.days > 7 || grain === 'week') && (
        <MobileChoice label="Group by" value={grain} onChange={value => setGrain(value as Grain)}
          options={[{ value: 'day', label: 'Daily' }, { value: 'week', label: 'Weekly' }]} />
      )}
      {showTable ? (
        <table>
          <caption class="sr-only">Created and completed tasks in the selected range</caption>
          <thead><tr><th scope="col">Date</th><th scope="col">Created</th><th scope="col">Completed</th></tr></thead>
          <tbody>{bars.map(b => <tr key={b.key}><th scope="row">{b.title}</th><td>{b.created}</td><td>{b.completed}</td></tr>)}</tbody>
        </table>
      ) : (
        <div role="img" aria-label={`Created vs completed by ${grain}. Use Table for exact counts.`}>
          <div class="insight-bars">
            {bars.map(b => (
              <div key={b.key} title={`${b.title}, ${b.created} created, ${b.completed} completed`}>
                <span style={{ height: `${100 * b.created / max}%` }} />
                <span style={{ height: `${100 * b.completed / max}%` }} />
              </div>
            ))}
          </div>
          <div class="insight-axis">{bars.map((b, i) => (short || i % step === 0) &&
            <span key={b.key} style={{ left: `clamp(24px, ${100 * (i + 0.5) / bars.length}%, 100% - 24px)` }}>
              {short ? b.label.slice(0, 2) : b.label}
            </span>)}</div>
        </div>
      )}
    </section>
  );
}

export function MobileWorkload({ days }: { days: WorkloadDay[] }) {
  const max = Math.max(...days.map(d => d.count));
  return (
    <section class="insight-card insight-workload">
      <header><h2>Upcoming workload</h2><span>{formatDate(days[0].ms)} – {formatDate(days[6].ms)}</span></header>
      <div>
        {days.map(d => (
          <a key={d.key} href={`/app/calendar?view=day&date=${d.key}`}
            aria-label={`${formatDate(d.ms)}, ${d.count} scheduled${d.busy ? ', busy day' : ''}${d.minutes == null ? '' : `, ${formatSpan(d.minutes * 60000)}`}. Open in calendar`}>
            {d.count}
            {max > 0 && <span style={{ height: `${78 * d.count / max}px`, background: d.busy ? 'var(--chart-late)' : 'var(--chart-completed)' }} />}
            <small>{formatWeekday(d.ms).slice(0, 2)}</small>
          </a>
        ))}
      </div>
    </section>
  );
}

export function Disclosure({ id, title, children }: { id?: string; title: string; children: ComponentChildren }) {
  return (
    <details id={id}>
      <summary>{title}<Icon name="chevronDown" size={16} /></summary>
      {children}
    </details>
  );
}
