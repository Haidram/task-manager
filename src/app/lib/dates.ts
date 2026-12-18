export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

export function startOfDay(t: number | Date): Date {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d;
}

export function endOfDay(t: number | Date): Date {
  const d = new Date(t);
  d.setHours(23, 59, 59, 999);
  return d;
}

export function addDays(t: number | Date, n: number): Date {
  const d = new Date(t);
  d.setDate(d.getDate() + n);
  return d;
}

export function addMonths(t: number | Date, n: number): Date {
  const d = new Date(t);
  const day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + n);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(day, last));
  return d;
}

export function startOfWeek(t: number | Date, weekStart: 0 | 1): Date {
  const d = startOfDay(t);
  const diff = (d.getDay() - weekStart + 7) % 7;
  return addDays(d, -diff);
}

export function startOfMonth(t: number | Date): Date {
  const d = startOfDay(t);
  d.setDate(1);
  return d;
}

export function isSameDay(a: number | Date, b: number | Date): boolean {
  const x = new Date(a);
  const y = new Date(b);
  return x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate();
}

/** Local calendar date as YYYY-MM-DD. */
export function dateKey(t: number | Date): string {
  const d = new Date(t);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

export function fromDateKey(key: string): Date {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1);
}

/** Value for <input type="datetime-local">. */
export function toLocalInput(t: number | null): string {
  if (t == null) return '';
  const d = new Date(t);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${dateKey(d)}T${hh}:${mm}`;
}

export function fromLocalInput(v: string): number | null {
  if (!v) return null;
  const t = new Date(v).getTime();
  return Number.isNaN(t) ? null : t;
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = JSON.stringify(opts);
  let f = fmtCache.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(undefined, opts);
    fmtCache.set(key, f);
  }
  return f;
}

export const formatTime = (t: number) => fmt({ hour: 'numeric', minute: '2-digit' }).format(t);
/** "11 AM" on the hour, "11:30 AM" otherwise. */
export const formatTimeShort = (t: number) => (new Date(t).getMinutes() === 0 ? fmt({ hour: 'numeric' }).format(t) : formatTime(t));
export const formatDate = (t: number) => fmt({ month: 'short', day: 'numeric' }).format(t);
export const formatDateLong = (t: number) => fmt({ weekday: 'long', month: 'long', day: 'numeric' }).format(t);
export const formatDateTime = (t: number) =>
  fmt({ month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(t);
export const formatWeekday = (t: number, style: 'short' | 'narrow' | 'long' = 'short') => fmt({ weekday: style }).format(t);
export const formatMonthYear = (t: number) => fmt({ month: 'long', year: 'numeric' }).format(t);
export function formatWeekRange(start: number, end: number): string {
  const a = new Date(start);
  const b = new Date(end);
  const month = (t: number) => fmt({ month: 'long' }).format(t);
  if (a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth()) {
    return `${month(start)} ${a.getDate()}–${b.getDate()}, ${b.getFullYear()}`;
  }
  const left = `${month(start)} ${a.getDate()}${a.getFullYear() !== b.getFullYear() ? `, ${a.getFullYear()}` : ''}`;
  return `${left} – ${month(end)} ${b.getDate()}, ${b.getFullYear()}`;
}
export const formatHour = (h: number) => fmt({ hour: 'numeric' }).format(new Date(2000, 0, 1, h));

const rtf = typeof Intl !== 'undefined' ? new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }) : null;

/** "Today", "Tomorrow", "Yesterday", weekday within a week, else short date. */
export function relativeDay(t: number, now = Date.now()): string {
  const diff = Math.round((startOfDay(t).getTime() - startOfDay(now).getTime()) / DAY);
  if (rtf && Math.abs(diff) <= 1) {
    const s = rtf.format(diff, 'day');
    return s.charAt(0).toUpperCase() + s.slice(1);
  }
  if (diff > 1 && diff < 7) return formatWeekday(t, 'long');
  const d = new Date(t);
  if (d.getFullYear() !== new Date(now).getFullYear()) return fmt({ month: 'short', day: 'numeric', year: 'numeric' }).format(t);
  return formatDate(t);
}

export function formatDue(t: number, allDay: boolean, now = Date.now()): string {
  const day = relativeDay(t, now);
  return allDay ? day : `${day}, ${formatTime(t)}`;
}

export function timeAgo(t: number, now = Date.now()): string {
  const s = Math.round((t - now) / 1000);
  const abs = Math.abs(s);
  if (!rtf) return formatDateTime(t);
  if (abs < 60) return 'Just now';
  if (abs < 3600) return rtf.format(Math.round(s / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(s / 3600), 'hour');
  if (abs < 86400 * 7) return rtf.format(Math.round(s / 86400), 'day');
  return formatDate(t);
}

export function formatDuration(min: number): string {
  if (min < 60) return `${min}m`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}

/** Compact due label for tables: "Today, 11 AM", "Tomorrow, 9:30 AM", "Dec 18, 9 AM" or a bare day for all-day tasks. */
export function formatDueShort(t: number, allDay: boolean, now = Date.now()): string {
  const diff = Math.round((startOfDay(t).getTime() - startOfDay(now).getTime()) / DAY);
  let day: string;
  if (rtf && Math.abs(diff) <= 1) {
    const s = rtf.format(diff, 'day');
    day = s.charAt(0).toUpperCase() + s.slice(1);
  } else if (new Date(t).getFullYear() !== new Date(now).getFullYear()) day = fmt({ month: 'short', day: 'numeric', year: 'numeric' }).format(t);
  else day = formatDate(t);
  if (allDay) return day;
  const time = new Date(t).getMinutes() === 0 ? fmt({ hour: 'numeric' }).format(t) : formatTime(t);
  return `${day}, ${time}`;
}

/** "Thu, Dec 17" (`short`) or "Thursday, Dec 17" (`long`). */
export const formatDayShort = (t: number, weekday: 'short' | 'long' = 'short') => fmt({ weekday, month: 'short', day: 'numeric' }).format(t);

/** Compact, locale-ordered week range for phones: "Dec 14 – 20", "Nov 30 – Dec 6", "Dec 28, 2026 – Jan 3, 2027". */
export function formatWeekRangeShort(start: number, end: number, locale?: string): string {
  const year = new Date(start).getFullYear() !== new Date(end).getFullYear();
  const f = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}) });
  return f.formatRange(start, end);
}
