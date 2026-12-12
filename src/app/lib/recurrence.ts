import { addDays, addMonths } from './dates';
import type { Recurrence } from './types';

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Next occurrence strictly after `from`, keeping the time of day. */
export function nextOccurrence(from: number, rule: Recurrence): number {
  const interval = Math.max(1, Math.floor(rule.interval || 1));
  const base = new Date(from);
  switch (rule.freq) {
    case 'daily':
      return addDays(base, interval).getTime();
    case 'weekly': {
      const days = [...new Set(rule.byWeekday ?? [])].filter((d) => d >= 0 && d <= 6).sort((a, b) => a - b);
      if (days.length === 0) return addDays(base, 7 * interval).getTime();
      const current = base.getDay();
      const later = days.find((d) => d > current);
      if (later !== undefined) return addDays(base, later - current).getTime();
      // Wrap to the first selected weekday of the next active week.
      const first = days[0] ?? current;
      return addDays(base, 7 - current + first + 7 * (interval - 1)).getTime();
    }
    case 'monthly':
      return addMonths(base, interval).getTime();
    case 'yearly':
      return addMonths(base, 12 * interval).getTime();
  }
}

export function describeRecurrence(rule: Recurrence | null): string {
  if (!rule) return 'Does not repeat';
  const n = Math.max(1, rule.interval || 1);
  const unit = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' }[rule.freq];
  let text = n === 1 ? `Every ${unit}` : `Every ${n} ${unit}s`;
  if (rule.freq === 'daily' && n === 1) text = 'Daily';
  if (rule.freq === 'weekly' && rule.byWeekday?.length) {
    const days = [...rule.byWeekday].sort((a, b) => a - b);
    if (n === 1 && days.join() === '1,2,3,4,5') return 'Every weekday';
    text += ` on ${days.map((d) => DAY_NAMES[d]).join(', ')}`;
  }
  return text;
}
