import { SourceButton, useDisplay } from './CalendarFilters';
import { useEffect, useRef, useState } from 'preact/hooks';
import { eventSource } from '../../lib/calendar';
import { cachedEvents, type CachedEvents, syncCalendar } from '../lib/calendar-client';
import { CALENDAR_TTL } from '../lib/calendar-cache';
import { calendarEpoch, calendarUser } from '../lib/calendar-privacy';
import { eventTimeline, providerName, selectedEvent } from '../lib/calendar-view';
import { addDays, startOfDay, startOfMonth, startOfWeek } from '../lib/dates';
import { accounts, loadAccounts } from '../lib/inbox';
import { state } from '../lib/store';
import { newTask, openTask } from '../lib/ui-state';
import { Button, Dialog, IconButton } from '../ui/primitives';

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
  return {
    tasks: [...model.internal, ...model.external],
    controls: (
      <section class="mb-3 text-sm" aria-label="Calendar sources">
        <div class="flex min-w-0 items-center gap-2">
          <SourceButton model={model} errors={errors} />
          <div class="hidden min-w-0 flex-1 items-center gap-3 overflow-hidden md:flex">
            {model.visible('tasks') && <span class="shrink-0 text-xs text-secondary">My tasks</span>}
            {model.active.slice(0, 3).map((c) => (
              <span
                key={c.key}
                title={`${c.account.email} · ${c.label}`}
                class="flex min-w-[60px] max-w-[26%] items-center gap-1 text-xs text-secondary"
              >
                <span class="size-2 shrink-0 rounded-full" style={{ background: c.color }} />
                <span class="truncate">
                  {c.account.provider === 'google' ? 'G' : 'O'} · {c.label}
                </span>
              </span>
            ))}
            {model.active.length > 3 && <span class="text-xs">+{model.active.length - 3}</span>}
          </div>
          <div class="ml-auto text-xs text-secondary" role="status">
            {loading ? 'Syncing…' : data.length ? <SyncTime at={at} /> : enabled.length ? 'No data' : 'Local only'}
          </div>
          <IconButton
            label="Refresh calendars"
            icon="refresh"
            class="max-md:size-11"
            disabled={loading || !ready || !user || !enabled.length}
            onClick={() => void refresh(true)}
          />
        </div>
        {data.some((d) => Date.now() - d.at >= CALENDAR_TTL) && (
          <p role="status" class="text-xs text-secondary">
            Showing stale calendar data.
          </p>
        )}
        {data.some((d) => d.partial) && (
          <p role="status" class="text-xs text-secondary">
            Some calendars or events exceed the request limit. Select a smaller date range.
          </p>
        )}
        {data.some((d) => !d.persistent) && (
          <p role="status" class="text-xs text-secondary">
            Browser storage is full or unavailable. Events are available for this visit.
          </p>
        )}
        {Object.entries(errors).map(([id, message]) => (
          <p key={id} role="alert" class="text-sm text-danger [overflow-wrap:anywhere]">
            {message}
          </p>
        ))}
        {ready && !user && <p role="alert">Calendar session could not be verified. Reload or sign in again.</p>}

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
  return (
    <button type="button" class="group relative" title={exact}>
      <span class="sr-only">Last synchronized </span>
      {minutes < 1
        ? 'Just now'
        : minutes < 60
          ? `${minutes}m ago`
          : minutes < 1440
            ? `${Math.floor(minutes / 60)}h ago`
            : `${Math.floor(minutes / 1440)}d ago`}
      <span class="absolute top-full right-0 z-30 hidden w-max rounded-md border border-divider bg-elevated p-2 shadow-float group-hover:block group-focus:block">
        {exact}
      </span>
    </button>
  );
}

function CalendarEventDialog() {
  const event = selectedEvent.value;
  if (!event || !calendarUser.value) return null;
  const source = eventSource(event);
  const linked = state.value.tasks.find((t) => t.source === source);
  const close = () => {
    selectedEvent.value = null;
  };
  return (
    <Dialog
      open
      title={event.title}
      onClose={close}
      footer={
        linked ? (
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
        )
      }
    >
      <div class="space-y-3 p-4 [overflow-wrap:anywhere]">
        <p>
          {providerName(event.provider)} · {event.label} · {accounts.value.find((a) => a.id === event.accountId)?.email}
        </p>
        <ProviderLink event={event} />
        <p>
          {event.allDay
            ? `${event.start} – ${event.end} (all day; end exclusive)`
            : `${new Date(event.start).toLocaleString()} – ${new Date(event.end).toLocaleString()}`}
        </p>
        <p class="text-xs text-secondary">
          {event.allDay ? 'All-day calendar dates' : `Times shown in ${Intl.DateTimeFormat().resolvedOptions().timeZone}`}. Read-only event. Created
          tasks are independent.
        </p>
        <p class="text-sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
          {event.description}
        </p>
      </div>
    </Dialog>
  );
}

export function ProviderLink({ event }: { event: import('../../lib/calendar').CalendarEvent }) {
  const google = event.provider === 'google';
  const fallback = google
    ? `https://calendar.google.com/calendar/u/0/r/day/${event.start.slice(0, 10).replaceAll('-', '/')}`
    : `https://outlook.office.com/calendar/item/${encodeURIComponent(event.id)}`;
  const safe = event.link && /^https:\/\/(calendar\.google\.com|www\.google\.com|outlook\.(office365|office|live)\.com)\//i.test(event.link);
  return (
    <div class="text-sm [overflow-wrap:anywhere]">
      {event.location && <p>{event.location}</p>}
      <a class="font-medium underline" href={safe ? event.link : fallback} target="_blank" rel="noopener noreferrer">
        Open in {google ? 'Google' : 'Outlook'} ↗
      </a>
    </div>
  );
}
