import { MobileChoice } from './MobileChoice';
import { EntryDate } from './EntryDatePanel';
import { scheduleError, useTaskEntry } from './TaskEntry';
import { useEffect, useId, useMemo, useRef, useState } from 'preact/hooks';
import { MINUTE, addDays, dateKey, formatHour, formatDateTime, formatTime, fromDateKey, fromLocalInput, isSameDay, timeAgo, toLocalInput } from '../lib/dates';
import { describeRecurrence } from '../lib/recurrence';
import { uid } from '../lib/seed';
import { completeTask, createCategory, createTask, deleteTasks, newTaskDefaults, state, tasksById, toast, updateTask } from '../lib/store';
import { blockers, isDone, live, progress, wouldCreateCycle } from '../lib/tasks';
import type { Frequency, Recurrence, Task } from '../lib/types';
import { PRIORITIES, PRIORITY_LABEL, STATUSES, STATUS_LABEL } from '../lib/types';
import { setItemStatus } from '../lib/inbox';
import { closeEditor, editor, returnToQuickAdd, type QuickReturn } from '../lib/ui-state';
import { Icon } from '../ui/icons';
import { Button, CATEGORY_DOT, Dialog, IconButton, MenuItem, Popover, ProgressBar, Segmented } from '../ui/primitives';

type Form = Omit<Task, 'id' | 'seq' | 'createdAt' | 'updatedAt' | 'position'>;

const REMINDERS: { value: number | null; label: string }[] = [
  { value: null, label: 'None' },
  { value: 0, label: 'At start' },
  { value: 10, label: '10 min before start' },
  { value: 30, label: '30 minutes before start' },
  { value: 60, label: '1 hour before' },
  { value: 1440, label: '1 day before' },
];

const WEEKDAY_SHORT = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const WEEKDAY_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DURATION_PRESETS = [15, 30, 45, 60] as const;
const DEFAULT_DURATION_MIN = 30;

function toForm(t: Partial<Task>): Form {
  const base = { ...newTaskDefaults(), title: '', ...t } as Form & Partial<Task>;
  const { id: _i, seq: _s, createdAt: _c, updatedAt: _u, position: _p, ...rest } = base;
  return structuredClone(rest) as Form;
}

/** A whole number of minutes above 0, or null. */
function parseMinutes(raw: string): number | null {
  const trimmed = raw.trim();
  return /^\d+$/.test(trimmed) && Number(trimmed) > 0 ? Number(trimmed) : null;
}

/** Minutes from start to end (at least 1), or null when the end is not after the start. */
function minutesBetween(startAt: number, dueAt: number): number | null {
  return dueAt > startAt ? Math.max(1, Math.round((dueAt - startAt) / MINUTE)) : null;
}

/** Start time given to an all-day task when it becomes a start-and-end task. */
const DEFAULT_START_HOUR = 9;

const SHORT_DAY = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
/** Quick times offered once the task has a date (hours, 24h clock). */
const TIME_PRESETS = [9, 12, 15, 18] as const;

/** `day` with the clock time of `t`. */
function withTimeOf(day: number, t: number): number {
  const d = new Date(day);
  const src = new Date(t);
  d.setHours(src.getHours(), src.getMinutes(), 0, 0);
  return d.getTime();
}

/** A sensible start on `day`: the next half hour if it is today, otherwise 9:00. */
function defaultStartOn(day: number, now = Date.now()): number {
  const d = new Date(day);
  if (isSameDay(day, now)) {
    const next = new Date(now);
    next.setMinutes(next.getMinutes() < 30 ? 30 : 60, 0, 0);
    return next.getTime();
  }
  d.setHours(DEFAULT_START_HOUR, 0, 0, 0);
  return d.getTime();
}

function formatDuration(mins: number): string {
  return mins % 60 === 0 ? `${mins / 60} hr` : `${mins} min`;
}

/** A task with only a start time is a deadline task: that time is stored as the due time. */
export function normalizeSchedule<T extends Pick<Task, 'startAt' | 'dueAt'>>(form: T): T {
  if (form.startAt != null && form.dueAt == null) return { ...form, startAt: null, dueAt: form.startAt };
  return form;
}

export function TaskEditor() {
  const ed = editor.value;
  const existing = ed?.mode === 'edit' ? tasksById.value.get(ed.id) : undefined;
  const open = ed != null;
  const key = ed ? (ed.mode === 'edit' ? ed.id : 'new') : 'closed';
  return open ? (
    <DetailedTaskDialog
      key={key}
      existing={existing}
      draft={ed?.mode === 'new' ? ed.draft : undefined}
      inboxId={ed?.mode === 'new' ? ed.inboxId : undefined}
      quickReturn={ed?.mode === 'new' ? ed.quickReturn : undefined}
      missing={ed?.mode === 'edit' && !existing}
    />
  ) : null;
}

function DetailedTaskDialog({ existing, draft, inboxId, quickReturn, missing }: { existing?: Task; draft?: Partial<Task>; inboxId?: string; quickReturn?: QuickReturn; missing: boolean }) {
  const s = state.value;
  const initial = useMemo(() => {
    const value = normalizeSchedule(toForm(existing ?? draft ?? {}));
    if (!existing && value.startAt != null && draft?.reminderMinutes === undefined) value.reminderMinutes = s.settings.defaultReminder;
    return value;
  }, []);
  const [form, setForm] = useState<Form>(initial);
  const [error, setError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  // A task with one time is a deadline; a task with a start and an end blocks out time.
  const [timing, setTiming] = useState<'deadline' | 'block'>(() => (initial.startAt != null && initial.dueAt != null ? 'block' : 'deadline'));
  const [endBy, setEndBy] = useState<'duration' | 'end'>(() => (initial.startAt != null && initial.dueAt != null && minutesBetween(initial.startAt, initial.dueAt) == null ? 'end' : 'duration'));
  const [durationText, setDurationText] = useState(() => {
    const mins = initial.startAt != null && initial.dueAt != null ? minutesBetween(initial.startAt, initial.dueAt) : null;
    return String(mins ?? DEFAULT_DURATION_MIN);
  });
  const titleRef = useRef<HTMLInputElement>(null);
  const descRef = useRef<HTMLTextAreaElement>(null);
  const durationRef = useRef<HTMLInputElement>(null);
  const pendingCategory = quickReturn?.newCategoryName;
  const [usePending, setUsePending] = useState(!!pendingCategory);
  const dirty = JSON.stringify(form) !== JSON.stringify(initial) || (!!quickReturn?.newCategoryName && !usePending);
  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => ({ ...f, [key]: value }));
  const requestClose = () => {
    const warn = mobile ? dirty || (quickReturn && form.title.trim()) : dirty && !confirmDiscard;
    if (warn) setConfirmDiscard(true);
    else closeEditor();
  };
  const [tab, setTab] = useState<'details' | 'schedule'>('details');
  const scheduleTab = tab === 'schedule';
  const submitting = useRef(false);
  const back = () => {
    if (confirmDiscard) setConfirmDiscard(false);
    else if (scheduleTab) setTab('details');
    else if (quickReturn) {
      const seed = usePending && pendingCategory ? `${form.title} #${pendingCategory}` : form.title;
      returnToQuickAdd({ seed, draft: form });
    } else requestClose();
  };
  const mobile = useTaskEntry(!existing && !missing && 'details', back);
  useEffect(() => {
    if (mobile) {
      const body = titleRef.current?.closest('form')?.parentElement;
      if (body) body.scrollTop = 0;
    }
  }, [mobile, tab]);
  const byId = tasksById.value;
  const candidates = s.tasks.filter((task) => live(task) && task.id !== existing?.id && !form.dependsOn.includes(task.id) && !(existing && wouldCreateCycle(existing.id, task.id, byId)));
  const dateInputValue = (value: number | null) => value == null ? '' : form.allDay ? dateKey(value) : toLocalInput(value);
  const dateInputType = form.allDay ? 'date' : 'datetime-local';
  const parseDateInput = (value: string) => !value ? null : form.allDay ? fromDateKey(value).getTime() : fromLocalInput(value);
  const updateDescriptionHeight = () => {
    const el = descRef.current;
    if (el) { el.style.height = '66px'; el.style.height = `${Math.max(66, el.scrollHeight)}px`; }
  };
  // Shown as soon as the task is a timed start-and-end task, even before a start is picked.
  const showDuration = timing === 'block' && !form.allDay && endBy === 'duration';
  const currentMinutes = () => parseMinutes(durationText) ?? DEFAULT_DURATION_MIN;
  const switchTiming = (next: 'deadline' | 'block') => {
    setError(null);
    setTiming(next);
    if (next === 'deadline') {
      // Keep the time the user picked first (the start) as the deadline.
      setForm((f) => ({ ...f, startAt: null, dueAt: f.startAt ?? f.dueAt }));
      return;
    }
    // The deadline becomes the start and the end follows from the duration.
    // A start and end are times, so an all-day deadline becomes a timed block starting at 9:00.
    setEndBy('duration');
    const mins = currentMinutes();
    setDurationText(String(mins));
    setForm((f) => {
      let startAt = f.dueAt;
      if (startAt != null && f.allDay) {
        const day = new Date(startAt);
        day.setHours(DEFAULT_START_HOUR, 0, 0, 0);
        startAt = day.getTime();
      }
      return { ...f, allDay: false, startAt, dueAt: startAt == null ? null : startAt + mins * MINUTE };
    });
  };
  /** Move the task to `day` (midnight), keeping its time and duration. With no time yet, a deadline becomes all-day. */
  const pickDay = (day: number) => {
    setError(null);
    setForm((f) => {
      if (timing === 'deadline') {
        if (f.dueAt != null && !f.allDay) return { ...f, dueAt: withTimeOf(day, f.dueAt) };
        return { ...f, allDay: true, dueAt: day };
      }
      if (f.allDay) {
        const shift = f.startAt != null ? day - f.startAt : 0;
        return { ...f, startAt: day, dueAt: f.dueAt != null ? f.dueAt + shift : day };
      }
      const startAt = f.startAt != null ? withTimeOf(day, f.startAt) : defaultStartOn(day);
      const dueAt = f.startAt != null && f.dueAt != null ? f.dueAt + (startAt - f.startAt) : startAt + currentMinutes() * MINUTE;
      const reminderMinutes = f.startAt == null && f.reminderMinutes == null ? s.settings.defaultReminder : f.reminderMinutes;
      return { ...f, startAt, dueAt, reminderMinutes };
    });
  };
  const pickerRef = useRef<HTMLInputElement>(null);
  const openPicker = () => {
    const el = pickerRef.current;
    if (!el) return;
    try { el.showPicker(); } catch { el.focus(); }
  };
  const today = fromDateKey(dateKey(Date.now())).getTime();
  const tomorrow = addDays(today, 1).getTime();
  const scheduledDay = (() => {
    const t = timing === 'block' ? form.startAt : form.dueAt;
    return t == null ? null : fromDateKey(dateKey(t)).getTime();
  })();
  const otherDay = scheduledDay != null && scheduledDay !== today && scheduledDay !== tomorrow;
  /** The time being set: the start of a start-and-end task, or the due time of a deadline. */
  const scheduledTime = (() => {
    const t = timing === 'block' ? form.startAt : form.dueAt;
    return t == null || form.allDay ? null : t;
  })();
  const scheduledMinutes = scheduledTime == null ? null : new Date(scheduledTime).getHours() * 60 + new Date(scheduledTime).getMinutes();
  const otherTime = scheduledMinutes != null && !TIME_PRESETS.some((h) => h * 60 === scheduledMinutes);
  /** Set the time on the task's day, keeping a start-and-end task's duration. Turns off all day. */
  const pickTime = (hours: number, minutes: number) => {
    setError(null);
    if (form.allDay) setEndBy('duration');
    setForm((f) => {
      const anchor = timing === 'block' ? f.startAt : f.dueAt;
      const at = new Date(fromDateKey(dateKey(anchor ?? Date.now())));
      at.setHours(hours, minutes, 0, 0);
      const t = at.getTime();
      if (timing === 'deadline') return { ...f, allDay: false, dueAt: t };
      const keep = !f.allDay && f.startAt != null && f.dueAt != null && f.dueAt > f.startAt ? f.dueAt - f.startAt : null;
      const reminderMinutes = f.startAt == null && f.reminderMinutes == null ? s.settings.defaultReminder : f.reminderMinutes;
      return { ...f, allDay: false, startAt: t, dueAt: t + (keep ?? currentMinutes() * MINUTE), reminderMinutes };
    });
  };
  const timePickerRef = useRef<HTMLInputElement>(null);
  const openTimePicker = () => {
    const el = timePickerRef.current;
    if (!el) return;
    try { el.showPicker(); } catch { el.focus(); }
  };
  const isPast = (hours: number) => scheduledDay === today && hours * 60 <= new Date().getHours() * 60 + new Date().getMinutes();
  const changeStart = (startAt: number | null) => {
    setError(null);
    setForm((f) => {
      if (startAt == null) return { ...f, startAt: null };
      const reminderMinutes = f.startAt == null && f.reminderMinutes == null ? s.settings.defaultReminder : f.reminderMinutes;
      if (f.allDay) return { ...f, startAt, reminderMinutes, dueAt: f.dueAt != null && f.dueAt >= startAt ? f.dueAt : startAt };
      if (endBy === 'duration') return { ...f, startAt, reminderMinutes, dueAt: startAt + currentMinutes() * MINUTE };
      return { ...f, startAt, reminderMinutes };
    });
  };
  const changeDuration = (raw: string) => {
    setDurationText(raw);
    setError(null);
    const mins = parseMinutes(raw);
    if (mins != null && form.startAt != null) set('dueAt', form.startAt + mins * MINUTE);
  };
  const applyDuration = () => {
    setError(null);
    const mins = (form.startAt != null && form.dueAt != null ? minutesBetween(form.startAt, form.dueAt) : null) ?? DEFAULT_DURATION_MIN;
    setDurationText(String(mins));
    setEndBy('duration');
    if (form.startAt != null) set('dueAt', form.startAt + mins * MINUTE);
  };
  const toggleAllDay = (allDay: boolean) => {
    setError(null);
    const toDay = (t: number | null) => (t == null ? null : fromDateKey(dateKey(t)).getTime());
    setForm((f) => {
      if (allDay) return { ...f, allDay, startAt: toDay(f.startAt), dueAt: toDay(f.dueAt) };
      // Back to timed: a start-and-end task gets its duration again.
      if (!mobile && timing === 'block' && f.startAt != null) return { ...f, allDay, dueAt: f.startAt + currentMinutes() * MINUTE };
      return { ...f, allDay };
    });
    if (!allDay) setEndBy('duration');
  };
  const save = (event?: Event) => {
    event?.preventDefault();
    const title = form.title.trim();
    if (!title) { setError('Enter a title for the task.'); titleRef.current?.focus(); return; }
    if (!mobile && showDuration && form.startAt != null && parseMinutes(durationText) == null) { setError('Duration must be a whole number of minutes above 0.'); durationRef.current?.focus(); return; }
    const issue = mobile && scheduleError(form);
    if (issue) { setError(issue); return; }
    if (!mobile && form.startAt != null && form.dueAt != null && form.dueAt < form.startAt) { setError(form.allDay ? 'End date must be on or after the start date.' : 'End time must be after the start time.'); return; }
    const schedule = normalizeSchedule(form);
    if (schedule.recurrence && schedule.dueAt == null) { setError('Repeating tasks need a date.'); return; }
    const payload = { ...schedule, title, subtasks: form.subtasks.filter((item) => item.title.trim()) };
    if (existing) updateTask(existing.id, payload, `Saved “${title.slice(0, 40)}”`);
    else {
      if (submitting.current) return;
      submitting.current = true;
      let created: Task;
      try {
        if (usePending && pendingCategory) payload.categoryId = createCategory(pendingCategory).id;
        created = createTask(payload);
      } catch {
        submitting.current = false;
        setError('Could not create task. Please try again.');
        return;
      }
      if (inboxId) void setItemStatus(inboxId, 'converted', created.id);
    }
    closeEditor();
  };
  useEffect(() => {
    if (!existing && !mobile) requestAnimationFrame(() => titleRef.current?.focus());
    requestAnimationFrame(updateDescriptionHeight);
  }, []);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  if (missing) return <Dialog open onClose={closeEditor} title="Task not found" size="sm" footer={<Button onClick={closeEditor}>Close</Button>}><p class="px-5 py-4 text-sm text-secondary">This task was deleted or the link is out of date.</p></Dialog>;

  const selectedCategory = s.categories.find((category) => category.id === form.categoryId);
  const recurrenceValue = !form.recurrence ? 'none' : form.recurrence.freq === 'weekly' && form.recurrence.interval === 1 && form.recurrence.byWeekday?.join() === '1,2,3,4,5' ? 'weekdays' : form.recurrence.freq;
  const setRepeat = (value: string) => {
    if (value === 'none') return set('recurrence', null);
    if (value === 'weekdays') return set('recurrence', { freq: 'weekly', interval: 1, byWeekday: [1, 2, 3, 4, 5] });
    const freq = value as Frequency;
    set('recurrence', { freq, interval: 1, ...(freq === 'weekly' ? { byWeekday: [new Date(form.dueAt ?? Date.now()).getDay()] } : {}) });
  };

  const Choice = mobile ? MobileChoice : SelectField;
  const metadata = <>
        <Choice label="Status" value={form.status} onChange={(value) => set('status', value as Form['status'])} options={STATUSES.map((value) => ({ value, label: STATUS_LABEL[value], disabled: value === 'done' && form.type === 'perpetual' }))} />
        <div class="relative"><Choice label="Priority" value={form.priority} onChange={(value) => set('priority', value as Form['priority'])} options={PRIORITIES.map((value) => ({ value, label: PRIORITY_LABEL[value] }))} /><span class={`pointer-events-none absolute top-[39px] right-8 inline-block size-2 rounded-full ${({ urgent: 'bg-danger', high: 'bg-warning', medium: 'bg-accent', low: 'bg-mute' } as const)[form.priority]}`} /></div>
        <div class="relative"><Choice label="Category" value={usePending ? 'pending' : form.categoryId ?? ''} onChange={(value) => {
          setUsePending(value === 'pending');
          set('categoryId', value === 'pending' ? null : value || null);
        }} options={[{ value: '', label: 'Uncategorised' }, ...(pendingCategory ? [{ value: 'pending', label: pendingCategory }] : []), ...s.categories.map((category) => ({ value: category.id, label: category.name }))]} />{selectedCategory && <span class={`pointer-events-none absolute top-[39px] right-8 inline-block size-2 rounded-full ${CATEGORY_DOT[selectedCategory.color]}`} />}</div>
        <Choice label="Assignee" value={form.assigneeId} onChange={(value) => set('assigneeId', value)} options={s.members.map((member) => ({ value: member.id, label: member.id === 'me' ? `${member.name} (Self)` : member.name }))} />
  </>;
  const extras = <>
        <section>
          <ul class="mb-2 space-y-1">{form.subtasks.map((item, index) => <li key={item.id} class="flex items-center gap-2 rounded-[9px] border border-divider px-2 py-1"><input type="checkbox" checked={item.done} aria-label={`Complete ${item.title || 'subtask'}`} onChange={(event) => set('subtasks', form.subtasks.map((row, i) => i === index ? { ...row, done: event.currentTarget.checked, completedAt: event.currentTarget.checked ? Date.now() : null } : row))} /><input class="h-8 min-w-0 flex-1 bg-transparent text-sm outline-none" aria-label="Subtask" placeholder="Subtask" value={item.title} onInput={(event) => set('subtasks', form.subtasks.map((row, i) => i === index ? { ...row, title: event.currentTarget.value } : row))} /><IconButton icon="x" size="sm" label="Remove subtask" onClick={() => set('subtasks', form.subtasks.filter((_, i) => i !== index))} /></li>)}</ul>
        </section>
        <section>
          <ul class="mb-2 flex flex-wrap gap-1.5">{form.dependsOn.map((id) => { const task = byId.get(id); return task ? <li key={id} class="flex items-center gap-1 rounded-md border border-divider px-2 py-1 text-xs"><span class="truncate">{task.title}</span><IconButton icon="x" size="sm" label={`Remove dependency on ${task.title}`} onClick={() => set('dependsOn', form.dependsOn.filter((value) => value !== id))} /></li> : null; })}</ul>
          <div class="flex flex-wrap items-center gap-2"><Button size="sm" class="border-dashed" onClick={() => set('subtasks', [...form.subtasks, { id: uid(), title: '', done: false, completedAt: null }])}>+ Add subtask</Button><DependencyPicker candidates={candidates} onPick={(id) => set('dependsOn', [...form.dependsOn, id])} /></div>
        </section>
  </>;
  const taskType = <>
        <div><span class="label">Task type</span><Segmented label="Task type" value={form.type} onChange={(value) => setForm((current) => ({ ...current, type: value, status: value === 'perpetual' && current.status === 'done' ? 'todo' : current.status }))} options={[{ value: 'one_time', label: 'One-time' }, { value: 'perpetual', label: 'Perpetual' }]} /><p class="mt-1.5 text-[13px] text-secondary">{form.type === 'perpetual' ? 'Repeats on a schedule.' : 'Closes when completed.'}</p></div>
        {form.type === 'perpetual' && <div class="space-y-2"><Choice label="Repeat" value={recurrenceValue} disabled={form.dueAt == null} onChange={setRepeat} options={[{ value: 'none', label: 'Does not repeat' }, { value: 'daily', label: 'Daily' }, { value: 'weekdays', label: 'Every weekday' }, { value: 'weekly', label: 'Weekly' }, { value: 'monthly', label: 'Monthly' }, { value: 'yearly', label: 'Yearly' }]} />{form.recurrence && <div class="flex items-center gap-2 text-sm"><span>Every</span><input type="number" min={1} max={99} class="field w-16" value={form.recurrence.interval} onInput={(event) => { if (form.recurrence) set('recurrence', { ...form.recurrence, interval: Math.max(1, Number(event.currentTarget.value) || 1) }); }} /><span>{{ daily: 'day(s)', weekly: 'week(s)', monthly: 'month(s)', yearly: 'year(s)' }[form.recurrence.freq]}</span></div>}</div>}
  </>;

  if (mobile) {
    const next = () => {
      if (!form.title.trim()) {
        setError('Enter a title for the task.');
        titleRef.current?.focus();
        return;
      }
      setError(null);
      setTab('schedule');
    };
    const changeDate = (key: 'startAt' | 'dueAt', raw: string) => {
      const value = parseDateInput(raw);
      setError(null);
      setForm((prev) => {
        const updated = { ...prev, [key]: value };
        if (updated.startAt == null && updated.dueAt == null) updated.reminderMinutes = null;
        else if (key === 'startAt' && value != null && prev.startAt == null && prev.reminderMinutes == null)
          updated.reminderMinutes = s.settings.defaultReminder;
        return updated;
      });
    };
    const unscheduled = form.startAt == null && form.dueAt == null;
    return <Dialog open title="Add task" hideTitle onClose={requestClose} className="entry-form"
      footer={confirmDiscard ? <div class="entry-confirm" role="alert">
        <span>Discard unsaved changes?</span>
        <Button onClick={() => setConfirmDiscard(false)}>Keep Editing</Button>
        <Button variant="danger" onClick={closeEditor}>Discard</Button>
      </div> : <>
        {error && <p role="alert" class="text-danger">{error}</p>}
        {scheduleTab && <Button onClick={back}>Back</Button>}
        <Button variant="primary" type="submit" form="task-details-form">{scheduleTab ? 'Create task' : 'Next · Schedule →'}</Button>
      </>}>
      <form id="task-details-form" class="entry-content" autocomplete="off"
        onSubmit={(event) => { event.preventDefault(); if (!confirmDiscard) scheduleTab ? save() : next(); }}>
        <header>
          <IconButton icon="chevronLeft" label={scheduleTab ? 'Back to details' : quickReturn ? 'Back to quick entry' : 'Back'} onClick={back} />
          <h2>Add task</h2>
          <IconButton icon="x" label="Close" onClick={requestClose} />
        </header>
        <Segmented label="Task steps" value={tab} options={[{ value: 'details', label: 'Details' }, { value: 'schedule', label: 'Schedule' }]}
          onChange={(value) => { setError(null); setTab(value); }} />
        <div>
          <label for="detail-title" class="label">Task title *</label>
          <input id="detail-title" class="field" aria-required="true" ref={titleRef} maxLength={200} value={form.title}
            onInput={(event) => { set('title', event.currentTarget.value); setError(null); }} />
        </div>
        {!scheduleTab ? <>
          <div><label for="detail-description" class="label">Description</label>
            <textarea id="detail-description" class="field" rows={3} value={form.description}
              onInput={(event) => { set('description', event.currentTarget.value); updateDescriptionHeight(); }} />
          </div>
          <div class="entry-rows">{metadata}</div>
          <div class="entry-extras">{extras}</div>
        </> : <>
          <section>
            <div class="entry-line"><h3>Timeline</h3>
              <label>All day <input type="checkbox" checked={form.allDay} onChange={(event) => toggleAllDay(event.currentTarget.checked)} /></label>
            </div>
            <div class="entry-rows">
              {(['startAt', 'dueAt'] as const).map((key) => {
                const label = key === 'startAt' ? 'Start' : 'Due';
                const at = form[key];
                return <EntryDate key={key} label={label} type={dateInputType} value={dateInputValue(at)}
                  onChange={(value) => changeDate(key, value)} />;
              })}
              <MobileChoice label="Reminder" disabled={unscheduled} value={String(form.reminderMinutes ?? '')}
                onChange={(value) => set('reminderMinutes', value ? Number(value) : null)}
                options={REMINDERS.map(({ value, label }) => ({ value: String(value ?? ''), label: label.replace('minutes', 'min').replace('start', form.startAt == null ? 'due' : 'start') }))} />
            </div>
            {unscheduled && <p class="text-secondary">Set a start or due date to enable reminders.</p>}
          </section>
          <div class="entry-type">{taskType}</div>
        </>}
      </form>
    </Dialog>;
  }

  return <Dialog
    open
    onClose={requestClose}
    title={existing ? 'Edit task' : 'Add task'}
    size="lg"
    className="task-details-dialog h-[638px] max-h-[100dvh] max-w-[898px] rounded-2xl max-[900px]:h-dvh max-[900px]:max-h-dvh max-[900px]:w-full max-[900px]:max-w-none max-[900px]:rounded-none"
    footer={confirmDiscard
      ? <div class="flex w-full items-center justify-between gap-2" role="alert"><span class="text-sm">Discard unsaved changes?</span><div class="flex gap-2"><Button onClick={() => setConfirmDiscard(false)}>Keep Editing</Button><Button variant="danger" onClick={closeEditor}>Discard</Button></div></div>
      : <>{quickReturn && <Button class="mr-auto text-accent" onClick={() => returnToQuickAdd({ seed: form.title, draft: form })}>‹ Back to quick entry</Button>}<Button onClick={requestClose}>Cancel</Button><Button variant="primary" type="submit" form="task-details-form">{existing ? 'Save changes' : 'Create task'}</Button></>}
  >
    <form id="task-details-form" class="grid gap-x-[52px] gap-y-5 p-5 max-[900px]:grid-cols-1 md:grid-cols-[minmax(0,495px)_minmax(0,298px)]" autocomplete="off" onSubmit={save} onKeyDown={(event) => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) save(event); }}>
      <div class="space-y-4">
        <div><label for="detail-title" class="label">Title <span class="text-danger">*</span></label><input ref={titleRef} id="detail-title" class="field h-10 rounded-[9px] text-sm" value={form.title} maxLength={200} aria-invalid={error?.startsWith('Enter') ? 'true' : undefined} onInput={(event) => { set('title', event.currentTarget.value); setError(null); }} />{error?.startsWith('Enter') && <p class="mt-1 text-xs text-danger">{error}</p>}</div>
        <div><label for="detail-description" class="label">Description</label><textarea ref={descRef} id="detail-description" class="field min-h-[66px] resize-none rounded-[9px] text-sm leading-5" rows={2} placeholder="Add details, links or context…" value={form.description} onInput={(event) => { set('description', event.currentTarget.value); updateDescriptionHeight(); }} /></div>
        <fieldset>
          <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
            <legend class="text-[15px] font-semibold text-ink">Schedule</legend>
            <div class="flex items-center gap-3">
              <Segmented label="Schedule type" value={timing} onChange={switchTiming} className="h-[34px] rounded-[9px] p-[3px]" optionClassName="px-[10px] text-xs" options={[{ value: 'deadline', label: 'Deadline' }, { value: 'block', label: 'Start & end' }]} />
              <label class="inline-flex items-center gap-2 text-[13px] text-secondary"><input type="checkbox" class="size-4 accent-[var(--ring)]" checked={form.allDay} onChange={(event) => toggleAllDay(event.currentTarget.checked)} />All day</label>
            </div>
          </div>
          <fieldset class="mb-3 flex flex-wrap items-center gap-1.5">
            <legend class="sr-only">Date</legend>
            {[{ day: today, label: 'Today' }, { day: tomorrow, label: 'Tomorrow' }].map(({ day, label }) => {
              const active = scheduledDay === day;
              return <button key={label} type="button" aria-pressed={active} class={`h-8 rounded-[9px] px-3 text-[13px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring ${active ? 'bg-accent-soft text-accent' : 'border border-divider text-secondary hover:bg-hover hover:text-ink'}`} onClick={() => pickDay(day)}>{label}</button>;
            })}
            <span class="relative inline-flex">
              <button type="button" aria-pressed={otherDay} class={`inline-flex h-8 items-center gap-1.5 rounded-[9px] px-3 text-[13px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring ${otherDay ? 'bg-accent-soft text-accent' : 'border border-divider text-secondary hover:bg-hover hover:text-ink'}`} onClick={openPicker}>
                <Icon name="calendar" size={14} />
                {otherDay && scheduledDay != null ? SHORT_DAY.format(scheduledDay) : 'Pick a date'}
              </button>
              <input ref={pickerRef} type="date" tabIndex={-1} aria-hidden="true" class="pointer-events-none absolute inset-0 opacity-0" value={scheduledDay != null ? dateKey(scheduledDay) : ''} onChange={(event) => { if (event.currentTarget.value) pickDay(fromDateKey(event.currentTarget.value).getTime()); }} />
            </span>
          </fieldset>
          {scheduledDay != null && (
            <fieldset class="-mt-1 mb-3 flex flex-wrap items-center gap-1.5">
              <legend class="sr-only">{timing === 'block' ? 'Start time' : 'Due time'}</legend>
              {TIME_PRESETS.map((hours) => {
                const active = scheduledMinutes === hours * 60;
                const past = isPast(hours) && !active;
                return <button key={hours} type="button" aria-pressed={active} disabled={past} title={past ? 'Already passed today' : undefined} class={`h-7 rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-40 ${active ? 'bg-accent-soft text-accent' : 'border border-divider text-secondary enabled:hover:bg-hover enabled:hover:text-ink'}`} onClick={() => pickTime(hours, 0)}>{formatHour(hours)}</button>;
              })}
              <span class="relative inline-flex">
                <button type="button" aria-pressed={otherTime} class={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring ${otherTime ? 'bg-accent-soft text-accent' : 'border border-divider text-secondary hover:bg-hover hover:text-ink'}`} onClick={openTimePicker}>
                  <Icon name="clock" size={13} />
                  {otherTime && scheduledTime != null ? formatTime(scheduledTime) : 'Pick a time'}
                </button>
                <input ref={timePickerRef} type="time" tabIndex={-1} aria-hidden="true" class="pointer-events-none absolute inset-0 opacity-0" value={scheduledMinutes == null ? '' : `${String(Math.floor(scheduledMinutes / 60)).padStart(2, '0')}:${String(scheduledMinutes % 60).padStart(2, '0')}`} onChange={(event) => { const [h, m] = event.currentTarget.value.split(':').map(Number); if (h != null && m != null && !Number.isNaN(h)) pickTime(h, m); }} />
              </span>
            </fieldset>
          )}
          {timing === 'deadline' ? (
            <div><label for="detail-due" class="label">Due</label><input id="detail-due" type={dateInputType} class="field h-10 rounded-[9px] text-[13px]" value={dateInputValue(form.dueAt)} onChange={(event) => { set('dueAt', parseDateInput(event.currentTarget.value)); setError(null); }} /></div>
          ) : (
            <div class="grid grid-cols-2 gap-3">
              <div><label for="detail-start" class="label">Start</label><input id="detail-start" type={dateInputType} class="field h-10 rounded-[9px] text-[13px]" value={dateInputValue(form.startAt)} onChange={(event) => changeStart(parseDateInput(event.currentTarget.value))} /></div>
              {showDuration ? (
                <div>
                  <div class="flex items-center justify-between gap-2"><label for="detail-duration" class="label">Duration (min)</label><button type="button" class="mb-1.5 text-xs text-secondary underline-offset-2 hover:text-ink hover:underline" onClick={() => setEndBy('end')}>Set end time</button></div>
                  <input ref={durationRef} id="detail-duration" type="text" inputMode="numeric" class="field h-10 rounded-[9px] text-[13px]" placeholder="e.g. 30" value={durationText} aria-invalid={error?.startsWith('Duration') ? 'true' : undefined} aria-describedby={error?.startsWith('Duration') ? 'detail-schedule-error' : undefined} onInput={(event) => changeDuration(event.currentTarget.value)} />
                </div>
              ) : (
                <div>
                  <div class="flex items-center justify-between gap-2"><label for="detail-end" class="label">End</label>{!form.allDay && form.startAt != null && <button type="button" class="mb-1.5 text-xs text-secondary underline-offset-2 hover:text-ink hover:underline" onClick={applyDuration}>Use duration</button>}</div>
                  <input id="detail-end" type={dateInputType} class="field h-10 rounded-[9px] text-[13px]" value={dateInputValue(form.dueAt)} onChange={(event) => { set('dueAt', parseDateInput(event.currentTarget.value)); setError(null); }} />
                </div>
              )}
            </div>
          )}
          {showDuration && (
            <fieldset class="mt-2 flex flex-wrap items-center gap-1.5">
              <legend class="sr-only">Duration presets</legend>
              {DURATION_PRESETS.map((mins) => {
                const active = parseMinutes(durationText) === mins;
                return <button key={mins} type="button" aria-pressed={active} class={`h-7 rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring ${active ? 'bg-accent-soft text-accent' : 'border border-divider text-secondary hover:bg-hover hover:text-ink'}`} onClick={() => changeDuration(String(mins))}>{formatDuration(mins)}</button>;
              })}
              {form.startAt != null && form.dueAt != null && <span class="ml-auto text-xs text-mute">Ends {isSameDay(form.startAt, form.dueAt) ? formatTime(form.dueAt) : formatDateTime(form.dueAt)}</span>}
            </fieldset>
          )}
          {timing === 'deadline' && <p class="mt-1.5 text-xs text-mute">Due by this time. Switch to Start &amp; end to block out time.</p>}
          {error && /^(End|Duration|Repeating)/.test(error) && <p id="detail-schedule-error" class="mt-1 text-xs text-danger">{error}</p>}
        </fieldset>
        <SelectField label="Reminder" value={form.reminderMinutes == null ? '' : String(form.reminderMinutes)} disabled={form.startAt == null && form.dueAt == null} onChange={(value) => set('reminderMinutes', value === '' ? null : Number(value))} options={[{ value: '', label: 'None' }, { value: '0', label: 'At start' }, { value: '10', label: '10 min before start' }, { value: '30', label: '30 minutes before start' }, { value: '60', label: '1 hour before' }, { value: '1440', label: '1 day before' }]} />
        {extras}
      </div>
      <div class="space-y-4 border-divider md:border-l md:pl-[26px]">
        {metadata}
        {taskType}
      </div>
    </form>
  </Dialog>;
}

export function LegacyTaskEditorDialog({ existing, draft, inboxId, quickReturn, missing }: { existing?: Task; draft?: Partial<Task>; inboxId?: string; quickReturn?: QuickReturn; missing: boolean }) {
  const s = state.value;
  const initial = useMemo(() => {
    if (existing) return toForm(existing);
    const f = toForm(draft ?? {});
    if (f.startAt != null && draft?.reminderMinutes === undefined) f.reminderMinutes = s.settings.defaultReminder;
    return f;
  }, []);
  const [form, setForm] = useState<Form>(initial);
  const [error, setError] = useState<string | null>(null);
  const [endTimeMode, setEndTimeMode] = useState<boolean>(() => initial.startAt != null && initial.dueAt != null && initial.dueAt < initial.startAt);
  const [durationText, setDurationText] = useState<string>(() =>
    initial.startAt != null && initial.dueAt != null && initial.dueAt >= initial.startAt ? String(Math.round((initial.dueAt - initial.startAt) / MINUTE)) : '',
  );
  const [durationError, setDurationError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [newSubtask, setNewSubtask] = useState('');
  const [newCategory, setNewCategory] = useState<string | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const durationRef = useRef<HTMLInputElement>(null);
  const ids = { title: useId(), desc: useId(), err: useId(), durationErr: useId() };
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));

  useEffect(() => {
    if (!existing) requestAnimationFrame(() => titleRef.current?.focus());
  }, []);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const requestClose = () => {
    if (dirty && !confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    closeEditor();
  };

  const save = (e?: Event) => {
    e?.preventDefault();
    const title = form.title.trim();
    if (!title) {
      setError('Enter a title for the task.');
      titleRef.current?.focus();
      return;
    }
    if (!form.allDay && form.startAt != null && !endTimeMode) {
      const trimmed = durationText.trim();
      if (trimmed !== '' && (!/^\d+$/.test(trimmed) || Number(trimmed) <= 0)) {
        setDurationError('Enter a whole number of minutes greater than 0.');
        durationRef.current?.focus();
        return;
      }
    }
    if (form.startAt != null && form.dueAt != null && form.startAt > form.dueAt) {
      setError(null);
      toast('The start must be before the due date. Adjust the timeline and save again.', { kind: 'error' });
      return;
    }
    if (form.recurrence && form.dueAt == null) {
      toast('Repeating tasks need a due date. Add one or turn off repeat.', { kind: 'error' });
      return;
    }
    let categoryId = form.categoryId;
    if (newCategory?.trim()) categoryId = createCategory(newCategory).id;
    const payload = { ...form, title, categoryId };
    if (existing) {
      updateTask(existing.id, payload, `Saved “${title.length > 40 ? `${title.slice(0, 39)}…` : title}”`);
    } else {
      const created = createTask(payload);
      if (inboxId) void setItemStatus(inboxId, 'converted', created.id);
    }
    closeEditor();
  };

  if (missing) {
    return (
      <Dialog open onClose={closeEditor} title="Task not found" size="sm" footer={<Button onClick={closeEditor}>Close</Button>}>
        <p class="px-5 py-4 text-sm text-secondary">This task was deleted or the link is out of date. Check the Trash to restore it.</p>
      </Dialog>
    );
  }

  const byId = tasksById.value;
  const blocking = existing ? blockers({ ...existing, dependsOn: form.dependsOn }, byId) : form.dependsOn.map((d) => byId.get(d)).filter((t): t is Task => !!t && !isDone(t));
  const prog = progress(form as Task);
  const anchor = form.startAt ?? form.dueAt;
  const dateInputType = form.allDay ? 'date' : 'datetime-local';
  const toInput = (t: number | null) => (t == null ? '' : form.allDay ? dateKey(t) : toLocalInput(t));
  const fromInput = (v: string) => (!v ? null : form.allDay ? fromDateKey(v).getTime() : fromLocalInput(v));

  const candidates = s.tasks.filter(
    (t) => live(t) && !isDone(t) && t.id !== existing?.id && !form.dependsOn.includes(t.id) && !(existing && wouldCreateCycle(existing.id, t.id, byId)),
  );

  const setRecurrence = (freq: Frequency | 'none' | 'weekdays') => {
    if (freq === 'none') return set('recurrence', null);
    if (freq === 'weekdays') return set('recurrence', { freq: 'weekly', interval: 1, byWeekday: [1, 2, 3, 4, 5] });
    const r: Recurrence = { freq, interval: form.recurrence?.interval ?? 1 };
    if (freq === 'weekly') r.byWeekday = [new Date(form.dueAt ?? Date.now()).getDay()];
    set('recurrence', r);
  };
  const recurrenceValue = !form.recurrence
    ? 'none'
    : form.recurrence.freq === 'weekly' && form.recurrence.interval === 1 && form.recurrence.byWeekday?.join() === '1,2,3,4,5'
      ? 'weekdays'
      : form.recurrence.freq;

  const title = existing ? 'Edit task' : 'Add task';

  return (
    <Dialog
      open
      onClose={requestClose}
      title={title}
      size="lg"
      className="task-details-dialog h-[638px] max-h-[100dvh] max-w-[898px] rounded-2xl max-[900px]:h-dvh max-[900px]:max-h-dvh max-[900px]:w-full max-[900px]:max-w-none max-[900px]:rounded-none"
      footer={
        confirmDiscard ? (
          <div class="flex w-full flex-wrap items-center justify-between gap-2" role="alert">
            <span class="text-sm">Discard unsaved changes?</span>
            <div class="flex gap-2">
              <Button onClick={() => setConfirmDiscard(false)}>Keep Editing</Button>
              <Button variant="danger" onClick={closeEditor}>
                Discard
              </Button>
            </div>
          </div>
        ) : (
          <>
            {quickReturn && <Button class="mr-auto text-secondary" onClick={() => returnToQuickAdd(quickReturn)}>‹ Back to quick entry</Button>}
            {existing && (
              <Button
                variant="ghost"
                icon="trash"
                class="mr-auto text-danger hover:text-danger"
                onClick={() => {
                  deleteTasks([existing.id]);
                  closeEditor();
                }}
              >
                Delete
              </Button>
            )}
            {existing?.type === 'perpetual' && (
              <Button icon="repeat" onClick={() => completeTask(existing.id)}>
                Log Completion
              </Button>
            )}
            <Button onClick={requestClose}>Cancel</Button>
            <Button variant="primary" type="submit" form="task-form">
              {existing ? 'Save changes' : 'Create task'}
            </Button>
          </>
        )
      }
    >
      <form
        id="task-form"
        onSubmit={save}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) save(e);
        }}
        class="grid gap-x-[52px] gap-y-0 p-5 md:grid-cols-[minmax(0,495px)_minmax(0,298px)]"
        autocomplete="off"
      >
        {/* Main column */}
        <div class="space-y-5">
          <div>
            <label for={ids.title} class="label">
              Title <span class="text-danger">*</span>
            </label>
            <input
              ref={titleRef}
              id={ids.title}
              name="title"
              class="field text-base font-medium"
              value={form.title}
              placeholder="e.g. Send the weekly report…"
              aria-invalid={error ? 'true' : undefined}
              aria-describedby={error ? ids.err : undefined}
              maxLength={200}
              onInput={(e) => {
                set('title', e.currentTarget.value);
                if (error) setError(null);
              }}
            />
            {error && (
              <p id={ids.err} class="mt-1.5 text-sm text-danger">
                {error}
              </p>
            )}
          </div>

          <div>
            <label for={ids.desc} class="label">
              Description
            </label>
            <textarea
              id={ids.desc}
              name="description"
              rows={3}
              class="field resize-y leading-relaxed"
              value={form.description}
              placeholder="Add details, links or context…"
              onInput={(e) => set('description', e.currentTarget.value)}
            />
          </div>

          {/* Subtasks */}
          <fieldset>
            <div class="mb-2 flex items-center justify-between">
              <legend class="label mb-0">Subtasks</legend>
              {prog.total > 0 && <ProgressBar percent={prog.percent} label="Subtask completion" />}
            </div>
            <ul class="space-y-1">
              {form.subtasks.map((st, i) => (
                <li key={st.id} class="group flex items-center gap-2 rounded-sm px-1 hover:bg-hover">
                  <input
                    type="checkbox"
                    class="size-4 accent-[var(--ink)]"
                    checked={st.done}
                    aria-label={`Mark “${st.title}” ${st.done ? 'incomplete' : 'complete'}`}
                    onChange={(e) => {
                      const done = e.currentTarget.checked;
                      set(
                        'subtasks',
                        form.subtasks.map((x, j) => (j === i ? { ...x, done, completedAt: done ? Date.now() : null } : x)),
                      );
                    }}
                  />
                  <input
                    class={`h-8 min-w-0 flex-1 bg-transparent text-sm focus-visible:outline-none ${st.done ? 'text-mute line-through' : ''}`}
                    value={st.title}
                    aria-label="Subtask title"
                    onInput={(e) => {
                      const v = e.currentTarget.value;
                      set(
                        'subtasks',
                        form.subtasks.map((x, j) => (j === i ? { ...x, title: v } : x)),
                      );
                    }}
                  />
                  <IconButton
                    icon="x"
                    size="sm"
                    label={`Remove subtask “${st.title}”`}
                    class="opacity-60 group-hover:opacity-100 focus-visible:opacity-100"
                    onClick={() =>
                      set(
                        'subtasks',
                        form.subtasks.filter((_, j) => j !== i),
                      )
                    }
                  />
                </li>
              ))}
            </ul>
            <div class="mt-2 flex gap-2">
              <input
                class="field"
                value={newSubtask}
                placeholder="Add a subtask…"
                aria-label="New subtask"
                onInput={(e) => setNewSubtask(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) {
                    e.preventDefault();
                    if (!newSubtask.trim()) return;
                    set('subtasks', [...form.subtasks, { id: uid(), title: newSubtask.trim(), done: false, completedAt: null }]);
                    setNewSubtask('');
                  }
                }}
              />
              <Button
                icon="plus"
                onClick={() => {
                  if (!newSubtask.trim()) return;
                  set('subtasks', [...form.subtasks, { id: uid(), title: newSubtask.trim(), done: false, completedAt: null }]);
                  setNewSubtask('');
                }}
              >
                Add
              </Button>
            </div>
          </fieldset>

          {/* Dependencies */}
          <fieldset>
            <legend class="label">Blocked by</legend>
            {form.dependsOn.length === 0 && <p class="mb-2 text-sm text-mute">No dependencies. This task can start any time.</p>}
            <ul class="mb-2 flex flex-wrap gap-1.5">
              {form.dependsOn.map((id) => {
                const dep = byId.get(id);
                if (!dep) return null;
                return (
                  <li key={id} class="inline-flex max-w-full items-center gap-1.5 rounded-sm border border-divider bg-panel py-0.5 pr-0.5 pl-2 text-[13px]">
                    <Icon name={isDone(dep) ? 'check' : 'link'} size={12} class={isDone(dep) ? 'text-ink' : 'text-warning'} />
                    <span class="font-mono text-xs text-mute">TM-{dep.seq}</span>
                    <span class={`truncate ${isDone(dep) ? 'text-mute line-through' : ''}`}>{dep.title}</span>
                    <IconButton
                      icon="x"
                      size="sm"
                      label={`Remove dependency on “${dep.title}”`}
                      class="size-6"
                      onClick={() =>
                        set(
                          'dependsOn',
                          form.dependsOn.filter((x) => x !== id),
                        )
                      }
                    />
                  </li>
                );
              })}
            </ul>
            <DependencyPicker
              candidates={candidates}
              onPick={(id) => {
                set('dependsOn', [...form.dependsOn, id]);
              }}
            />
            {blocking.length > 0 && !isDone(form as Task) && (
              <p class="mt-2 flex items-center gap-1.5 text-sm text-warning">
                <Icon name="alert" size={14} />
                Waiting on {blocking.length} task{blocking.length === 1 ? '' : 's'} before this can be completed.
              </p>
            )}
          </fieldset>

          {existing && (
            <dl class="grid grid-cols-2 gap-x-4 gap-y-2 border-t border-divider pt-4 text-xs sm:grid-cols-4">
              <Meta label="ID" value={`TM-${existing.seq}`} mono />
              <Meta label="Created" value={formatDateTime(existing.createdAt)} />
              <Meta label="Updated" value={timeAgo(existing.updatedAt)} />
              <Meta
                label={existing.type === 'perpetual' ? 'Logged' : 'Completed'}
                value={
                  existing.type === 'perpetual'
                    ? `${existing.completions.length} time${existing.completions.length === 1 ? '' : 's'}`
                    : existing.completedAt
                      ? formatDateTime(existing.completedAt)
                      : '—'
                }
              />
            </dl>
          )}
        </div>

        {/* Side column */}
        <div class="space-y-4 md:border-l md:border-divider md:pl-5">
          <SelectField
            label="Status"
            value={form.status}
            onChange={(v) => set('status', v as Form['status'])}
            options={STATUSES.map((s) => ({ value: s, label: STATUS_LABEL[s], disabled: s === 'done' && (form.type === 'perpetual' || blocking.length > 0) }))}
          />
          <SelectField
            label="Priority"
            value={form.priority}
            onChange={(v) => set('priority', v as Form['priority'])}
            options={PRIORITIES.map((p) => ({ value: p, label: PRIORITY_LABEL[p] }))}
          />
          <div>
            <span class="label">Type</span>
            <Segmented
              label="Task type"
              value={form.type}
              onChange={(v) => {
                setForm((f) => ({ ...f, type: v, status: v === 'perpetual' && f.status === 'done' ? 'todo' : f.status }));
              }}
              options={[
                { value: 'one_time', label: 'One-time' },
                { value: 'perpetual', label: 'Perpetual' },
              ]}
            />
            <p class="mt-1.5 text-xs text-mute">{form.type === 'perpetual' ? 'Repeats on a schedule. Log each completion.' : 'Closes when completed.'}</p>
          </div>
          {newCategory === null ? (
            <SelectField
              label="Category"
              value={form.categoryId ?? ''}
              onChange={(v) => {
                if (v === '__new') setNewCategory('');
                else set('categoryId', v || null);
              }}
              options={[{ value: '', label: 'Uncategorised' }, ...s.categories.map((c) => ({ value: c.id, label: c.name })), { value: '__new', label: '+ New category…' }]}
            />
          ) : (
            <div>
              <label class="label" for="new-category">
                New category
              </label>
              <div class="flex gap-1">
                <input id="new-category" class="field" value={newCategory} placeholder="e.g. Errands…" onInput={(e) => setNewCategory(e.currentTarget.value)} />
                <IconButton icon="x" label="Cancel new category" onClick={() => setNewCategory(null)} />
              </div>
            </div>
          )}
          <SelectField
            label="Assignee"
            value={form.assigneeId}
            onChange={(v) => set('assigneeId', v)}
            options={s.members.map((m) => ({ value: m.id, label: m.id === 'me' ? `${m.name} (Self)` : m.name }))}
          />

          <fieldset class="space-y-2">
            <div class="flex items-center justify-between">
            <legend class="label mb-0">Schedule</legend>
              <label class="flex items-center gap-1.5 text-xs text-secondary">
                <input
                  type="checkbox"
                  class="size-3.5 accent-[var(--ink)]"
                  checked={form.allDay}
                  onChange={(e) => {
                    const allDay = e.currentTarget.checked;
                    setForm((f) => ({
                      ...f,
                      allDay,
                      dueAt: f.dueAt != null && allDay ? fromDateKey(dateKey(f.dueAt)).getTime() : f.dueAt,
                      startAt: allDay ? null : f.startAt,
                    }));
                    if (allDay) {
                      setDurationText('');
                      setDurationError(null);
                      setEndTimeMode(false);
                    }
                  }}
                />
                All day
              </label>
            </div>
            <div class="grid grid-cols-2 gap-3">
            {!form.allDay && (
              <div>
                <label class="mb-1 block text-xs text-mute" for="start-at">
                  Start
                </label>
                <input
                  id="start-at"
                  type="datetime-local"
                  class="field"
                  value={toInput(form.startAt)}
                  onChange={(e) => {
                    const v = fromInput(e.currentTarget.value);
                    const trimmed = durationText.trim();
                    const typedMins = /^\d+$/.test(trimmed) && Number(trimmed) > 0 ? Number(trimmed) : null;
                    let nextDue = form.dueAt;
                    if (v == null) {
                      setDurationText('');
                      setDurationError(null);
                      setEndTimeMode(false);
                    } else if (!endTimeMode) {
                      if (form.startAt == null) {
                        if (form.dueAt != null && form.dueAt > v) {
                          setDurationText(String(Math.round((form.dueAt - v) / MINUTE)));
                        } else {
                          const mins = typedMins ?? DEFAULT_DURATION_MIN;
                          nextDue = v + mins * MINUTE;
                          setDurationText(String(mins));
                        }
                      } else {
                        const existingMins = form.dueAt != null && form.dueAt > form.startAt ? Math.round((form.dueAt - form.startAt) / MINUTE) : null;
                        const mins = typedMins ?? existingMins;
                        nextDue = mins != null ? v + mins * MINUTE : form.dueAt;
                      }
                      setDurationError(null);
                    }
                    setForm((f) => ({
                      ...f,
                      startAt: v,
                      dueAt: nextDue,
                      reminderMinutes: f.startAt == null && v != null && f.reminderMinutes == null ? s.settings.defaultReminder : f.reminderMinutes,
                    }));
                  }}
                />
              </div>
            )}
            {!form.allDay && form.startAt != null && !endTimeMode ? (
              <div class="space-y-1.5">
                <div class="flex items-center justify-between gap-2">
                  <label class="block text-xs text-mute" for="duration-min">
                    Duration (min)
                  </label>
                  <button
                    type="button"
                    class="text-xs text-secondary underline-offset-2 hover:text-ink hover:underline"
                    onClick={() => setEndTimeMode(true)}
                  >
                    Set end time
                  </button>
                </div>
                <input
                  ref={durationRef}
                  id="duration-min"
                  type="text"
                  inputMode="numeric"
                  class="field"
                  placeholder="Minutes (e.g. 30)"
                  value={durationText}
                  aria-invalid={durationError ? 'true' : undefined}
                  aria-describedby={durationError ? ids.durationErr : undefined}
                  onInput={(e) => {
                    const raw = e.currentTarget.value;
                    setDurationText(raw);
                    setDurationError(null);
                    const trimmed = raw.trim();
                    if (trimmed === '') {
                      set('dueAt', null);
                      return;
                    }
                    if (/^\d+$/.test(trimmed)) {
                      const mins = Number(trimmed);
                      if (mins > 0 && form.startAt != null) set('dueAt', form.startAt + mins * MINUTE);
                    }
                  }}
                />
                <fieldset class="grid grid-cols-4 gap-1.5">
                  <legend class="sr-only">Duration presets</legend>
                  {DURATION_PRESETS.map((mins) => {
                    const active = durationText.trim() === String(mins);
                    return (
                      <button
                        key={mins}
                        type="button"
                        aria-pressed={active}
                        title={`${mins} minutes`}
                        class={`h-8 rounded-sm text-xs font-medium transition-colors ${
                          active ? 'bg-inverse text-on-inverse' : 'border border-divider bg-elevated text-secondary hover:bg-hover hover:text-ink'
                        }`}
                        onClick={() => {
                          setDurationText(String(mins));
                          setDurationError(null);
                          if (form.startAt != null) set('dueAt', form.startAt + mins * MINUTE);
                        }}
                      >
                        {mins}m
                      </button>
                    );
                  })}
                </fieldset>
                {durationError ? (
                  <p id={ids.durationErr} class="text-xs text-danger">
                    {durationError}
                  </p>
                ) : (
                  form.dueAt != null && (
                    <p class="text-xs text-mute">
                      Ends {isSameDay(form.startAt, form.dueAt) ? formatTime(form.dueAt) : formatDateTime(form.dueAt)}
                    </p>
                  )
                )}
              </div>
            ) : (
              <div>
                <div class="mb-1 flex items-center justify-between gap-2">
                  <label class="block text-xs text-mute" for="due-at">
                    {!form.allDay && form.startAt != null ? 'End' : 'Due'}
                  </label>
                  {!form.allDay && form.startAt != null && (
                    <button
                      type="button"
                      class="text-xs text-secondary underline-offset-2 hover:text-ink hover:underline"
                      onClick={() => {
                        setEndTimeMode(false);
                        setDurationError(null);
                        if (form.startAt != null && form.dueAt != null && form.dueAt >= form.startAt) {
                          setDurationText(String(Math.round((form.dueAt - form.startAt) / MINUTE)));
                        } else {
                          setDurationText('');
                        }
                      }}
                    >
                      Use duration
                    </button>
                  )}
                </div>
                <input id="due-at" type={dateInputType} class="field" value={toInput(form.dueAt)} onChange={(e) => set('dueAt', fromInput(e.currentTarget.value))} />
              </div>
            )}
            </div>
            {(form.startAt != null || form.dueAt != null) && (
              <button
                type="button"
                class="text-xs text-secondary underline-offset-2 hover:text-ink hover:underline"
                onClick={() => {
                  setForm((f) => ({ ...f, startAt: null, dueAt: null, reminderMinutes: null, recurrence: null }));
                  setDurationText('');
                  setDurationError(null);
                  setEndTimeMode(false);
                }}
              >
                Clear dates
              </button>
            )}
          </fieldset>

          <SelectField
            label="Reminder"
            value={form.reminderMinutes == null ? '' : String(form.reminderMinutes)}
            disabled={anchor == null}
            hint={anchor == null ? 'Set a start or due time to add a reminder.' : undefined}
            onChange={(v) => set('reminderMinutes', v === '' ? null : Number(v))}
            options={REMINDERS.map((r) => ({ value: r.value == null ? '' : String(r.value), label: r.label }))}
          />

          {/* Recurrence is persisted for both new and existing tasks. */}
          {(
            <>
              <div class="space-y-2">
                <SelectField
                  label="Repeat"
                  value={recurrenceValue}
                  disabled={form.dueAt == null}
                  hint={form.dueAt == null ? 'Set a due date to repeat this task.' : form.recurrence ? describeRecurrence(form.recurrence) : undefined}
                  onChange={(v) => setRecurrence(v as Frequency | 'none' | 'weekdays')}
                  options={[
                    { value: 'none', label: 'Does not repeat' },
                    { value: 'daily', label: 'Daily' },
                    { value: 'weekdays', label: 'Every weekday' },
                    { value: 'weekly', label: 'Weekly' },
                    { value: 'monthly', label: 'Monthly' },
                    { value: 'yearly', label: 'Yearly' },
                  ]}
                />
                {form.recurrence && recurrenceValue !== 'weekdays' && (
                  <div class="flex items-center gap-2 text-sm">
                    <label for="interval" class="text-secondary">
                      Every
                    </label>
                    <input
                      id="interval"
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={99}
                      class="field w-16"
                      value={form.recurrence.interval}
                      onInput={(e) => {
                        const n = Math.max(1, Math.min(99, Number(e.currentTarget.value) || 1));
                        set('recurrence', { ...(form.recurrence as Recurrence), interval: n });
                      }}
                    />
                    <span class="text-secondary">{{ daily: 'day(s)', weekly: 'week(s)', monthly: 'month(s)', yearly: 'year(s)' }[form.recurrence.freq]}</span>
                  </div>
                )}
                {form.recurrence?.freq === 'weekly' && recurrenceValue !== 'weekdays' && (
                  <fieldset class="flex gap-1">
                    <legend class="sr-only">Repeat on days</legend>
                    {WEEKDAY_SHORT.map((d, i) => {
                      const on = form.recurrence?.byWeekday?.includes(i) ?? false;
                      return (
                        <button
                          key={i}
                          type="button"
                          aria-pressed={on}
                          aria-label={WEEKDAY_LONG[i]}
                          class={`size-7 rounded-full text-xs font-medium transition-colors ${on ? 'bg-inverse text-on-inverse' : 'border border-divider text-secondary hover:bg-hover'}`}
                          onClick={() => {
                            const cur = form.recurrence?.byWeekday ?? [];
                            const next = on ? cur.filter((x) => x !== i) : [...cur, i];
                            set('recurrence', { ...(form.recurrence as Recurrence), byWeekday: next.length ? next : cur });
                          }}
                        >
                          {d}
                        </button>
                      );
                    })}
                  </fieldset>
                )}
              </div>

              <SelectField
                label="Estimate"
                value={form.estimateMin == null ? '' : String(form.estimateMin)}
                onChange={(v) => set('estimateMin', v === '' ? null : Number(v))}
                options={[
                  { value: '', label: 'No estimate' },
                  ...[5, 15, 30, 45, 60, 90, 120, 180, 240, 480].map((m) => ({ value: String(m), label: m < 60 ? `${m} min` : `${m / 60} h` })),
                ]}
              />
            </>
          )}
        </div>
      </form>
    </Dialog>
  );
}

function Meta({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div class="min-w-0">
      <dt class="text-mute">{label}</dt>
      <dd class={`truncate text-secondary ${mono ? 'font-mono' : ''}`}>{value}</dd>
    </div>
  );
}

export function SelectField({
  label,
  value,
  options,
  onChange,
  disabled,
  hint,
  compact,
}: {
  label: string;
  value: string;
  options: { value: string; label: string; disabled?: boolean }[];
  onChange: (v: string) => void;
  disabled?: boolean;
  hint?: string;
  compact?: boolean;
}) {
  const id = useId();
  return (
    <div class={compact ? 'grid gap-2 sm:grid-cols-[minmax(0,1fr)_11rem] sm:items-center sm:gap-4' : undefined}>
      <div>
        <label for={id} class="label">
          {label}
        </label>
        {compact && hint && <p id={`${id}-hint`} class="text-xs text-secondary">{hint}</p>}
      </div>
      <div class="relative">
        <select id={id} aria-describedby={hint ? `${id}-hint` : undefined} class="field appearance-none pr-8 disabled:opacity-60" value={value} disabled={disabled} onChange={(e) => onChange(e.currentTarget.value)}>
          {options.map((o) => (
            <option key={o.value} value={o.value} disabled={o.disabled}>
              {o.label}
            </option>
          ))}
        </select>
        <Icon name="chevronDown" size={14} class="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-mute" />
      </div>
      {!compact && hint && <p id={`${id}-hint`} class="mt-1 text-xs text-mute">{hint}</p>}
    </div>
  );
}

function DependencyPicker({ candidates, onPick }: { candidates: Task[]; onPick: (id: string) => void }) {
  const [q, setQ] = useState('');
  const list = candidates.filter((t) => !q || `${t.title} tm-${t.seq}`.toLowerCase().includes(q.toLowerCase())).slice(0, 30);
  return (
    <Popover
      label="Add dependency"
      align="start"
      width={340}
      trigger={(p) => (
        <Button size="sm" icon="link" class="border-dashed" {...p}>
          + Add dependency
        </Button>
      )}
    >
      {(close) => (
        <div>
          <input class="field mb-1" placeholder="Search tasks…" aria-label="Search tasks" value={q} onInput={(e) => setQ(e.currentTarget.value)} />
          {list.length === 0 ? (
            <p class="px-2 py-3 text-sm text-mute">No matching open tasks.</p>
          ) : (
            list.map((t) => (
              <MenuItem
                key={t.id}
                hint={<span class="font-mono text-[11px] text-mute">TM-{t.seq}</span>}
                onSelect={() => {
                  onPick(t.id);
                  setQ('');
                  close();
                }}
              >
                {t.title}
              </MenuItem>
            ))
          )}
        </div>
      )}
    </Popover>
  );
}
