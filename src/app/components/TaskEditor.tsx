import { useEffect, useId, useMemo, useRef, useState } from 'preact/hooks';
import { MINUTE, dateKey, formatDateTime, formatTime, fromDateKey, fromLocalInput, isSameDay, timeAgo, toLocalInput } from '../lib/dates';
import { describeRecurrence } from '../lib/recurrence';
import { uid } from '../lib/seed';
import { completeTask, createCategory, createTask, deleteTasks, newTaskDefaults, state, tasksById, toast, updateTask } from '../lib/store';
import { blockers, isDone, live, progress, wouldCreateCycle } from '../lib/tasks';
import type { Frequency, Recurrence, Task } from '../lib/types';
import { PRIORITIES, PRIORITY_LABEL, STATUSES, STATUS_LABEL } from '../lib/types';
import { setItemStatus } from '../lib/inbox';
import { closeEditor, editor } from '../lib/ui-state';
import { Icon } from '../ui/icons';
import { Button, Dialog, IconButton, MenuItem, Popover, ProgressBar, Segmented } from '../ui/primitives';

type Form = Omit<Task, 'id' | 'seq' | 'createdAt' | 'updatedAt' | 'position'>;

const REMINDERS: { value: number | null; label: string }[] = [
  { value: null, label: 'No reminder' },
  { value: 0, label: 'At start time' },
  { value: 5, label: '5 minutes before' },
  { value: 15, label: '15 minutes before' },
  { value: 30, label: '30 minutes before' },
  { value: 60, label: '1 hour before' },
  { value: 120, label: '2 hours before' },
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

export function TaskEditor() {
  const ed = editor.value;
  const existing = ed?.mode === 'edit' ? tasksById.value.get(ed.id) : undefined;
  const open = ed != null;
  const key = ed ? (ed.mode === 'edit' ? ed.id : 'new') : 'closed';
  return open ? (
    <EditorDialog
      key={key}
      existing={existing}
      draft={ed?.mode === 'new' ? ed.draft : undefined}
      inboxId={ed?.mode === 'new' ? ed.inboxId : undefined}
      missing={ed?.mode === 'edit' && !existing}
    />
  ) : null;
}

function EditorDialog({ existing, draft, inboxId, missing }: { existing?: Task; draft?: Partial<Task>; inboxId?: string; missing: boolean }) {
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

  const title = existing ? `Edit task TM-${existing.seq}` : 'New task';

  return (
    <Dialog
      open
      onClose={requestClose}
      title={title}
      size="lg"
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
              {existing ? 'Save Changes' : 'Create Task'}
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
        class="grid gap-0 md:grid-cols-[1fr_260px]"
        autocomplete="off"
      >
        {/* Main column */}
        <div class="space-y-5 p-5">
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
        <div class="space-y-4 border-t border-divider bg-panel p-5 md:border-t-0 md:border-l">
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
            <p class="mt-1.5 text-xs text-mute">{form.type === 'perpetual' ? 'Stays open. Log each completion.' : 'Done once and closed.'}</p>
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
              <legend class="label mb-0">Timeline</legend>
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

          {/* Repeat and estimate are set when editing, not when creating a task. */}
          {existing && (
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
}: {
  label: string;
  value: string;
  options: { value: string; label: string; disabled?: boolean }[];
  onChange: (v: string) => void;
  disabled?: boolean;
  hint?: string;
}) {
  const id = useId();
  return (
    <div>
      <label for={id} class="label">
        {label}
      </label>
      <div class="relative">
        <select id={id} class="field appearance-none pr-8 disabled:opacity-60" value={value} disabled={disabled} onChange={(e) => onChange(e.currentTarget.value)}>
          {options.map((o) => (
            <option key={o.value} value={o.value} disabled={o.disabled}>
              {o.label}
            </option>
          ))}
        </select>
        <Icon name="chevronDown" size={14} class="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-mute" />
      </div>
      {hint && <p class="mt-1 text-xs text-mute">{hint}</p>}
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
        <Button size="sm" icon="link" {...p}>
          Add Dependency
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
