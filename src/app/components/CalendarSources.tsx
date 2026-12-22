import { SourceButton, useDisplay } from './CalendarFilters';
import { useEffect, useRef, useState } from 'preact/hooks';
import { eventSource } from '../../lib/calendar';
import { cachedEvents, type CachedEvents, syncCalendar } from '../lib/calendar-client';
import { CALENDAR_TTL } from '../lib/calendar-cache';
import { calendarEpoch, calendarUser } from '../lib/calendar-privacy';
import { eventTimeline, providerColor, providerName, selectedEvent } from '../lib/calendar-view';
import { addDays, formatDate, formatTime, formatTimeShort, fromDateKey, isSameDay, startOfDay, startOfMonth, startOfWeek } from '../lib/dates';
import { accounts, loadAccounts } from '../lib/inbox';
import { state } from '../lib/store';
import { newTask, openTask } from '../lib/ui-state';
import { Button, Dialog, IconButton } from '../ui/primitives';
import { Icon } from '../ui/icons';

export function visibleRange(cursor: number, view: string, weekStart: 0 | 1) {
  const start =
    view === 'month' ? startOfWeek(startOfMonth(cursor), weekStart) : view === 'week' ? startOfWeek(cursor, weekStart) : startOfDay(cursor);
  const nextMonth = new Date(new Date(cursor).getFullYear(), new Date(cursor).getMonth() + 1, 1);
  let end = addDays(start, view === 'day' ? 1 : 7);
  if (view === 'month') {
    end = startOfWeek(nextMonth, weekStart);
    if (end < nextMonth) end = addDays(end, 7);
  }
  return { start: start.toISOString(), end: end.toISOString() };
}

export function useCalendarSources(cursor: number, view: string, weekStart: 0 | 1) {
  const range = visibleRange(cursor, view, weekStart);

  const [results, setResults] = useState<Record<string, CachedEvents>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [ready, setReady] = useState(false);
  const [resultScope, setResultScope] = useState('');
  const run = useRef(0);
  const user = calendarUser.value;
  const epoch = calendarEpoch.value;
  const enabled = accounts.value.filter((a) => a.calendarEnabled);
  const signature = enabled.map((a) => a.id).join(',');
  const scope = `${user}:${epoch}:${range.start}:${range.end}:${signature}`;
  useEffect(() => {
    let active = true;
    void loadAccounts().then(() => {
      if (active) setReady(true);
    });
    return () => {
      active = false;
      run.current++;
      selectedEvent.value = null;
    };
  }, []);
  const refresh = async (force = false) => {
    if (!user || !ready) return;
    const request = ++run.current;
    setLoading(true);
    setErrors({});
    const initial = Object.fromEntries(
      enabled.flatMap((a) => {
        const c = cachedEvents(user, a, range);
        return c ? [[a.id, c]] : [];
      }),
    );
    setResults(initial);
    setResultScope(scope);
    for (const account of enabled) {
      if (request !== run.current || calendarUser.value !== user || calendarEpoch.value !== epoch) break;
      try {
        const data = await syncCalendar(user, account, range, force);
        if (request === run.current && calendarEpoch.value === epoch) setResults((r) => ({ ...r, [account.id]: data }));
      } catch (err) {
        if (request === run.current)
          setErrors((r) => ({ ...r, [account.id]: `${account.email}: ${err instanceof Error ? err.message : 'Sync failed.'}` }));
      }
    }
    if (request === run.current) setLoading(false);
  };
  useEffect(() => {
    setResults({});
    selectedEvent.value = null;
    void refresh();
    return () => {
      run.current++;
    };
  }, [user, epoch, ready, signature, range.start, range.end]);
  const data = user && ready && resultScope === scope ? enabled.flatMap((a) => (results[a.id] ? [results[a.id] as CachedEvents] : [])) : [];
  const model = useDisplay(user, enabled, resultScope === scope ? results : {}, Date.parse(range.start), Date.parse(range.end));
  const at = Math.min(...data.map((d) => d.at));
  const isStale = data.some((d) => Date.now() - d.at >= CALENDAR_TTL);
  const googleCount = model.active.filter((c) => c.account.provider === 'google').length;
  const outlookCount = model.active.filter((c) => c.account.provider === 'microsoft').length;
  return {
    tasks: [...model.internal, ...model.external],
    controls: (
      <section class="mb-2 text-sm max-md:mb-3" aria-label="Calendar sources">
        <div class="flex min-w-0 items-center gap-2 md:gap-3">
          <SourceButton model={model} errors={errors} />
          <div class="hidden min-w-0 flex-1 items-center gap-3 overflow-hidden text-[13px] font-medium md:flex">
            {model.visible('tasks') && <span class="shrink-0 text-ink">Tasks</span>}
            {model.visible('tasks') && (googleCount > 0 || outlookCount > 0) && (
              <span class="text-secondary" aria-hidden="true">+</span>
            )}
            {googleCount > 0 && (
              <span
                class="shrink-0 truncate tabular-nums"
                style={{ color: `light-dark(color-mix(in srgb, ${providerColor('google')} 78%, #0f1c17), ${providerColor('google')})` }}
              >
                Google Calendar ({googleCount})
              </span>
            )}
            {outlookCount > 0 && (
              <span
                class="shrink-0 truncate tabular-nums"
                style={{ color: `light-dark(color-mix(in srgb, ${providerColor('microsoft')} 78%, #0f1c17), ${providerColor('microsoft')})` }}
              >
                Outlook ({outlookCount})
              </span>
            )}
          </div>
          <div class="ml-auto flex shrink-0 items-center gap-1 md:gap-2">
            <div class={`flex items-center gap-1.5 text-xs ${isStale ? 'text-warning' : 'text-secondary'}`} role="status">
              {loading ? (
                <span class="inline-flex items-center gap-1.5">Syncing…</span>
              ) : data.length ? (
                <SyncTime at={at} />
              ) : enabled.length ? (
                'No data'
              ) : (
                'Local only'
              )}
            </div>
            <IconButton
              label="Refresh calendars"
              icon="refresh"
              size="sm"
              class={`size-9 rounded-[9px] border border-divider bg-elevated max-md:-mr-2 max-md:size-11 max-md:rounded-full max-md:border-0 max-md:bg-transparent ${loading ? '[&_svg]:motion-safe:animate-spin' : ''}`}
              disabled={loading || !ready || !user || !enabled.length}
              onClick={() => void refresh(true)}
            />
          </div>
        </div>
        {isStale && (
          <p role="status" class="mt-1 flex items-center gap-1.5 text-xs text-secondary">
            <Icon name="alert" size={12} class="text-warning" />
            Showing stale calendar data.
          </p>
        )}
        {data.some((d) => d.partial) && (
          <p role="status" class="mt-1 text-xs text-secondary">
            Some calendars or events exceed the request limit. Select a smaller date range.
          </p>
        )}
        {data.some((d) => !d.persistent) && (
          <p role="status" class="mt-1 text-xs text-secondary">
            Browser storage is full or unavailable. Events are available for this visit.
          </p>
        )}
        {Object.entries(errors).map(([id, message]) => (
          <div key={id} role="alert" class="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-danger [overflow-wrap:anywhere]">
            <span class="min-w-0 flex-1">{message}</span>
            <button
              type="button"
              disabled={loading || !ready || !user || !enabled.length}
              onClick={() => void refresh(true)}
              class="inline-flex min-h-7 shrink-0 items-center gap-1 rounded-[8px] border border-danger/40 bg-danger-soft px-2.5 text-xs font-semibold text-danger transition-colors hover:bg-danger/15 disabled:opacity-50 max-md:min-h-9 max-md:px-3"
            >
              <Icon name="refresh" size={12} />
              Retry
            </button>
          </div>
        ))}
        {ready && !user && (
          <p role="alert" class="mt-1 text-xs text-danger">
            Calendar session could not be verified. Reload or sign in again.
          </p>
        )}

        {resultScope === scope && <CalendarEventDialog />}
      </section>
    ),
  };
}

function SyncTime({ at }: { at: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);
  const minutes = Math.max(0, Math.floor((now - at) / 60000));
  const exact = new Date(at).toLocaleString();
  const relative =
    minutes < 1
      ? 'just now'
      : minutes < 60
        ? `${minutes}m ago`
        : minutes < 1440
          ? `${Math.floor(minutes / 60)}h ago`
          : `${Math.floor(minutes / 1440)}d ago`;
  return (
    <button
      type="button"
      class="group relative rounded-md px-1.5 py-1 transition-colors hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-ring"
      title={exact}
    >
      <span class="sr-only">Last synchronized </span>
      <span class="whitespace-nowrap tabular-nums">
        {relative === 'just now' ? (
          <>
            <span class="max-[359px]:hidden">Synced just now</span>
            <span class="min-[360px]:hidden">Just now</span>
          </>
        ) : (
          <>
            <span class="max-[359px]:hidden">Synced </span>
            {relative}
          </>
        )}
      </span>
      <span
        role="tooltip"
        class="pointer-events-none absolute top-full right-0 z-30 mt-1 hidden w-max whitespace-nowrap rounded-[8px] border border-divider bg-elevated px-2.5 py-1.5 text-xs text-ink shadow-float group-hover:block group-focus-visible:block"
      >
        Last synced: {exact}
      </span>
    </button>
  );
}

export function eventTimeRange(event: import('../../lib/calendar').CalendarEvent): string {
  if (event.allDay) {
    const start = fromDateKey(event.start).getTime();
    const endInclusive = addDays(fromDateKey(event.end), -1).getTime();
    if (!Number.isFinite(start) || !Number.isFinite(endInclusive) || isSameDay(start, endInclusive)) return 'All day';
    return `${formatDate(start)} – ${formatDate(endInclusive)} · All day`;
  }
  const start = Date.parse(event.start);
  const end = Date.parse(event.end);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return '';
  const startPeriod = new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).formatToParts(start).find((p) => p.type === 'dayPeriod')?.value;
  const endPeriod = new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).formatToParts(end).find((p) => p.type === 'dayPeriod')?.value;
  if (startPeriod && startPeriod === endPeriod) {
    const startClock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
      .formatToParts(start)
      .filter((p) => p.type !== 'dayPeriod')
      .map((p) => p.value)
      .join('')
      .trim();
    return `${startClock} – ${formatTime(end)}`;
  }
  return `${formatTimeShort(start)} – ${formatTimeShort(end)}`;
}

function CalendarEventDialog() {
  const event = selectedEvent.value;
  if (!event || !calendarUser.value) return null;
  const source = eventSource(event);
  const linked = state.value.tasks.find((t) => t.source === source);
  const account = accounts.value.find((a) => a.id === event.accountId);
  const color = event.color || providerColor(event.provider);
  const close = () => {
    selectedEvent.value = null;
  };
  return (
    <Dialog
      open
      title={event.title}
      onClose={close}
      footer={
        <>
          <ProviderLink event={event} compact />
          {linked ? (
            <Button
              onClick={() => {
                close();
                openTask(linked.id);
              }}
            >
              Linked task{linked.deletedAt ? ' (in Trash)' : ''}
            </Button>
          ) : (
            <Button
              variant="primary"
              onClick={() => {
                close();
                newTask({ title: event.title, description: event.description, ...eventTimeline(event), source });
              }}
            >
              Create Task
            </Button>
          )}
        </>
      }
    >
      <div class="space-y-4 px-5 py-4 [overflow-wrap:anywhere]">
        <div class="flex flex-wrap items-center gap-2 text-sm">
          <span
            class="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium"
            style={{
              borderColor: `color-mix(in srgb, ${color} 35%, transparent)`,
              backgroundColor: `color-mix(in srgb, ${color} 12%, var(--elevated))`,
              color: 'var(--ink)',
            }}
          >
            <span class="size-2 shrink-0 rounded-full" style={{ backgroundColor: color }} aria-hidden="true" />
            {event.provider === 'google' ? 'G' : 'O'} · {event.label || event.calendarId}
          </span>
          <span class="text-xs text-secondary">{providerName(event.provider)}</span>
          {account && <span class="text-xs text-mute">· {account.email}</span>}
        </div>
        <div class="space-y-2 rounded-[10px] border border-divider bg-panel px-3.5 py-3 text-sm">
          <div class="flex items-start gap-2.5">
            <Icon name="clock" size={15} class="mt-0.5 text-secondary" />
            <div class="min-w-0">
              <p class="font-medium tabular-nums">
                {event.allDay
                  ? `${event.start} – ${event.end} (all day; end exclusive)`
                  : `${new Date(event.start).toLocaleString()} – ${new Date(event.end).toLocaleString()}`}
              </p>
              <p class="mt-0.5 text-xs text-secondary">
                {event.allDay ? 'All-day calendar dates' : `Times shown in ${Intl.DateTimeFormat().resolvedOptions().timeZone}`} · Read-only event
              </p>
            </div>
          </div>
          {event.location && (
            <div class="flex items-start gap-2.5 border-t border-divider pt-2">
              <Icon name="flag" size={15} class="mt-0.5 text-secondary" />
              <p class="min-w-0 text-sm text-ink">{event.location}</p>
            </div>
          )}
        </div>
        {event.description && (
          <div class="space-y-1">
            <p class="text-xs font-medium text-secondary">Description</p>
            <p class="text-sm leading-relaxed text-ink" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              {event.description}
            </p>
          </div>
        )}
        <p class="text-xs text-mute">Created tasks are independent and do not modify the original calendar event.</p>
      </div>
    </Dialog>
  );
}

export function ProviderLink({ event, compact = false }: { event: import('../../lib/calendar').CalendarEvent; compact?: boolean }) {
  const google = event.provider === 'google';
  const fallback = google
    ? `https://calendar.google.com/calendar/u/0/r/day/${event.start.slice(0, 10).replaceAll('-', '/')}`
    : `https://outlook.office.com/calendar/item/${encodeURIComponent(event.id)}`;
  const safe = event.link && /^https:\/\/(calendar\.google\.com|www\.google\.com|outlook\.(office365|office|live)\.com)\//i.test(event.link);
  const href = safe ? event.link : fallback;
  const label = `Open in ${google ? 'Google' : 'Outlook'} ↗`;
  if (compact) {
    return (
      <a
        class="mr-auto inline-flex h-10 items-center gap-1.5 rounded-sm border border-divider bg-elevated px-3.5 text-sm font-medium text-ink transition-colors hover:bg-hover"
        href={href}
        target="_blank"
        rel="noopener noreferrer"
      >
        {label}
      </a>
    );
  }
  return (
    <a
      class="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-[10px] border border-divider bg-elevated px-4 text-[13px] font-semibold text-ink whitespace-nowrap transition-colors hover:bg-hover"
      href={href}
      target="_blank"
      rel="noopener noreferrer"
    >
      {label}
    </a>
  );
}
