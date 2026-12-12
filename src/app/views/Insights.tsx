import { useState } from 'preact/hooks';
import { formatDate, formatWeekday } from '../lib/dates';
import { liveTasks, state } from '../lib/store';
import { computeInsights } from '../lib/tasks';
import { Card, CardHeader, PageHeader, Segmented } from '../ui/primitives';

const pct = (v: number | null) => (v == null ? '—' : `${Math.round(v * 100)}%`);

export function Insights() {
  const [range, setRange] = useState<'7' | '30' | '90'>('30');
  const s = state.value;
  const data = computeInsights(liveTasks.value, Number(range), Date.now(), s.settings.weekStart);
  const max = Math.max(1, ...data.perDay.map((d) => d.completed));
  const byCat = s.categories
    .map((c) => ({ name: c.name, n: data.completed.filter((t) => t.categoryId === c.id).length }))
    .concat([{ name: 'Uncategorised', n: data.completed.filter((t) => t.categoryId == null).length }])
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n);
  const catMax = Math.max(1, ...byCat.map((c) => c.n));

  return (
    <div>
      <PageHeader
        title="Insights"
        description="Completion, timeliness and throughput for your workspace."
        actions={
          <Segmented
            label="Time range"
            value={range}
            onChange={setRange}
            options={[
              { value: '7', label: '7 days' },
              { value: '30', label: '30 days' },
              { value: '90', label: '90 days' },
            ]}
          />
        }
      />
      <div class="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Tile label="Completed" value={String(data.completedCount)} />
        <Tile label="Completion rate" value={pct(data.completionRate)} hint="Tasks due in range that are done" />
        <Tile label="On-time rate" value={pct(data.onTimeRate)} hint="Done before the deadline" />
        <Tile label="Avg. cycle time" value={`${data.avgCycleDays.toFixed(1)}d`} hint="Created → completed" />
        <Tile label="Overdue now" value={String(data.overdueNow)} />
      </div>

      <Card class="mt-6">
        <CardHeader eyebrow={`Last ${range} days`} title="Tasks completed per day" />
        <div class="px-4 pt-4 pb-3">
          <div class="flex h-48 items-end gap-[2px] border-b border-divider" role="img" aria-label={`Bar chart of tasks completed per day over the last ${range} days. Peak ${max}.`}>
            {data.perDay.map((d) => (
              <div key={d.key} class="group relative flex h-full flex-1 items-end" title={`${formatDate(d.date)}: ${d.completed} completed, ${d.created} created`}>
                <div class="w-full rounded-t-[4px] bg-ink/85 transition-opacity group-hover:opacity-70" style={{ height: d.completed ? `${(d.completed / max) * 100}%` : '2px' }} />
              </div>
            ))}
          </div>
          <div class="mt-1.5 flex justify-between text-[11px] text-mute tabular-nums">
            <span>{formatDate(data.perDay[0]?.date ?? Date.now())}</span>
            <span>Today</span>
          </div>
          <details class="mt-3 text-sm">
            <summary class="cursor-pointer text-secondary hover:text-ink">Show as table</summary>
            <table class="mt-2 w-full text-left text-xs tabular-nums">
              <thead class="text-mute">
                <tr>
                  <th class="py-1 font-medium">Date</th>
                  <th class="py-1 text-right font-medium">Created</th>
                  <th class="py-1 text-right font-medium">Completed</th>
                </tr>
              </thead>
              <tbody>
                {data.perDay.map((d) => (
                  <tr key={d.key} class="border-t border-divider">
                    <td class="py-1">{formatDate(d.date)}</td>
                    <td class="py-1 text-right">{d.created}</td>
                    <td class="py-1 text-right">{d.completed}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </div>
      </Card>

      <div class="mt-6 grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Completed by category" />
          <ul class="space-y-2.5 p-4">
            {byCat.length === 0 && <li class="text-sm text-mute">No completed tasks in this range.</li>}
            {byCat.map((c) => (
              <li key={c.name} class="grid grid-cols-[110px_1fr_32px] items-center gap-3 text-sm">
                <span class="truncate text-secondary">{c.name}</span>
                <span class="h-2 overflow-hidden rounded-full bg-hover">
                  <span class="block h-full rounded-full bg-ink/85" style={{ width: `${(c.n / catMax) * 100}%` }} />
                </span>
                <span class="text-right tabular-nums">{c.n}</span>
              </li>
            ))}
          </ul>
        </Card>
        <Card>
          <CardHeader title="Busiest weekdays" />
          <ul class="space-y-2.5 p-4">
            {data.byWeekday.map((n, i) => {
              const wmax = Math.max(1, ...data.byWeekday);
              return (
                <li key={i} class="grid grid-cols-[110px_1fr_32px] items-center gap-3 text-sm">
                  <span class="text-secondary">{formatWeekday(new Date(2024, 0, 7 + i).getTime(), 'long')}</span>
                  <span class="h-2 overflow-hidden rounded-full bg-hover">
                    <span class="block h-full rounded-full bg-ink/85" style={{ width: `${(n / wmax) * 100}%` }} />
                  </span>
                  <span class="text-right tabular-nums">{n}</span>
                </li>
              );
            })}
          </ul>
        </Card>
      </div>
    </div>
  );
}

function Tile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div class="rounded-md border border-divider bg-surface p-4">
      <p class="text-[13px] text-secondary">{label}</p>
      <p class="mt-2 text-[28px] font-semibold tracking-[-0.04em] tabular-nums">{value}</p>
      {hint && <p class="mt-1 text-xs text-mute">{hint}</p>}
    </div>
  );
}
