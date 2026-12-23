import { scheduleError, useTaskEntry } from './TaskEntry';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { MINUTE, addDays, formatDue, formatHour, formatTime, startOfDay } from '../lib/dates';
import { applyQuickAddSuggestion, parseQuickAdd, quickAddSuggestions, removeQuickAddToken, setQuickAddDate, type ParsedTask, type QuickAddOption, type QuickAddToken } from '../lib/nlp';
import { createCategory, createTask, state } from '../lib/store';
import { setItemStatus } from '../lib/inbox';
import type { Task } from '../lib/types';
import { PRIORITY_LABEL } from '../lib/types';
import { newTask, quickAddDraft, quickAddInboxId, quickAddOpen, quickAddSeed } from '../lib/ui-state';
import { Icon } from '../ui/icons';
import { Button, CATEGORY_DOT, Dialog, Popover } from '../ui/primitives';

/**
 * Turn a parse result into task fields. An unknown `#category` is created only when
 * `createMissingCategory` is true, so opening "Add details" and cancelling leaves no stray category.
 */
export function parsedToDraft(p: ParsedTask, { createMissingCategory = true } = {}): Partial<Task> & { title: string } {
  let categoryId = p.categoryId;
  if (!categoryId && p.newCategoryName && createMissingCategory) categoryId = createCategory(p.newCategoryName).id;
  const draft: Partial<Task> & { title: string } = { title: p.title };
  if (p.priority) draft.priority = p.priority;
  if (categoryId) draft.categoryId = categoryId;
  if (p.assigneeId) draft.assigneeId = p.assigneeId;
  if (p.dueAt != null) { draft.dueAt = p.dueAt; draft.allDay = p.allDay; }
  if (p.startAt != null) { draft.startAt = p.startAt; draft.reminderMinutes = state.value.settings.defaultReminder; }
  return draft;
}

export function ParsePreview({ parsed }: { parsed: ParsedTask }) {
  const labels = parsed.tokens.map((token) => {
    if (token.kind === 'date' && parsed.dueAt != null) return formatDue(parsed.dueAt, parsed.allDay);
    if (token.kind === 'priority') return PRIORITY_LABEL[parsed.priority ?? 'medium'];
    return token.text;
  });
  return <ul class="flex flex-wrap gap-1.5" aria-label="Detected details">{labels.map((label, index) => <li key={`${label}-${index}`} class="inline-flex items-center rounded-sm bg-accent-soft px-2 py-0.5 text-xs font-medium text-accent">{label}</li>)}</ul>;
}

const CHIP_ORDER: Record<QuickAddToken['kind'], number> = { date: 0, category: 1, priority: 2, assignee: 3 };

/** One hint per detail type, shown until that detail is detected. `insert` starts the token in the input. */
const HINTS: { kind: QuickAddToken['kind']; label: string; example: string; insert: string }[] = [
  { kind: 'date', label: 'Date', example: 'Friday 2pm', insert: 'tomorrow' },
  { kind: 'category', label: '#Category', example: '#work', insert: '#' },
  { kind: 'priority', label: '!Priority', example: '!high, !medium, !low', insert: '!' },
  { kind: 'assignee', label: '@Assignee', example: '@me', insert: '@' },
];

/** Chip text: "Fri, Dec 18 · 2 PM", "Work", "High", "Me". */
export function chipLabel(token: QuickAddToken, parsed: ParsedTask): string {
  if (token.kind === 'date') {
    if (parsed.dueAt == null) return token.text;
    const first = parsed.startAt ?? parsed.dueAt;
    const day = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' }).format(first);
    const clock = (t: number) => new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: new Date(t).getMinutes() ? '2-digit' : undefined }).format(t);
    if (parsed.allDay) return day;
    return parsed.startAt != null ? `${day} · ${clock(parsed.startAt)} – ${clock(parsed.dueAt)}` : `${day} · ${clock(parsed.dueAt)}`;
  }
  if (token.kind === 'priority') return PRIORITY_LABEL[parsed.priority ?? 'medium'];
  return token.text;
}

const SUGGESTION_LABEL: Record<QuickAddToken['kind'], string> = { date: 'Date suggestions', category: 'Category suggestions', priority: 'Priority suggestions', assignee: 'Assignee suggestions' };
const SHORT_DATE = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
const PRIORITY_MARK = { urgent: 'bg-danger', high: 'bg-warning', medium: 'bg-accent', low: 'bg-mute' } as const;

/** Small leading mark: the category's colour, the priority colour, or nothing. */
function OptionMark({ option }: { option: QuickAddOption }) {
  const category = option.categoryId ? state.value.categories.find((c) => c.id === option.categoryId) : null;
  if (category) return <span class={`size-2 shrink-0 rounded-full ${CATEGORY_DOT[category.color]}`} aria-hidden="true" />;
  if (option.priority) return <span class={`size-2 shrink-0 rounded-full ${PRIORITY_MARK[option.priority]}`} aria-hidden="true" />;
  if (option.create) return <span class="w-2 shrink-0 text-center text-mute" aria-hidden="true">+</span>;
  return null;
}

/** Quick times offered once a date is set (hours, 24h clock). */
const TIME_PRESETS = [9, 12, 15, 18] as const;
/** Quick durations offered once a time is set (minutes). */
const DURATION_PRESETS = [15, 30, 45, 60] as const;
const durationLabel = (mins: number) => (mins % 60 === 0 ? `${mins / 60} hr` : `${mins} min`);

const pickerChip = (active: boolean) =>
  `inline-flex h-8 items-center gap-1.5 rounded-[9px] px-3 text-[13px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-40 ${
    active ? 'bg-accent-soft text-accent' : 'border border-divider text-secondary enabled:hover:bg-hover enabled:hover:text-ink'
  }`;

/** Opens a native picker from a visually hidden input sitting under its chip. */
function openNative(el: HTMLInputElement | null) {
  if (!el) return;
  try { el.showPicker(); } catch { el.focus(); }
}

/**
 * Date and time presets for quick entry. Picking a day keeps the panel open so a time can follow;
 * picking a time finishes. The choice is written back into the text, which stays the source of truth.
 */
function DatePickerPanel({ parsed, onPick, onClear, close, mobile }: { mobile: boolean; parsed: ParsedTask; onPick: (at: number, withTime: boolean, endAt?: number | null) => void; onClear: () => void; close: () => void }) {
  const dateRef = useRef<HTMLInputElement>(null);
  const timeRef = useRef<HTMLInputElement>(null);
  const endRef = useRef<HTMLInputElement>(null);
  const now = Date.now();
  const today = startOfDay(now).getTime();
  const tomorrow = addDays(today, 1).getTime();
  // With a range the start is the time being set; the end follows the duration.
  const at = parsed.startAt ?? parsed.dueAt;
  const durationMs = parsed.startAt != null && parsed.dueAt != null && parsed.dueAt > parsed.startAt ? parsed.dueAt - parsed.startAt : null;
  const durationMins = durationMs == null ? null : Math.round(durationMs / MINUTE);
  const day = at == null ? null : startOfDay(at).getTime();
  const minutes = at == null || parsed.allDay ? null : new Date(at).getHours() * 60 + new Date(at).getMinutes();
  const otherDay = day != null && day !== today && day !== tomorrow;
  const otherTime = minutes != null && !TIME_PRESETS.some((h) => h * 60 === minutes);
  const otherDuration = durationMins != null && !DURATION_PRESETS.some((m) => m === durationMins);
  const pad = (n: number) => String(n).padStart(2, '0');
  const pickDay = (d: number) => {
    if (minutes == null) return onPick(d, false);
    const t = new Date(d);
    t.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0);
    onPick(t.getTime(), true, durationMs != null ? t.getTime() + durationMs : null);
  };
  // Picking a time keeps the panel open so a duration can follow (or the panel can just be dismissed).
  const pickTime = (h: number, m: number) => {
    const t = new Date(day ?? today);
    t.setHours(h, m, 0, 0);
    onPick(t.getTime(), true, durationMs != null ? t.getTime() + durationMs : null);
  };
  const pickDuration = (mins: number | null) => {
    if (at == null) return;
    onPick(at, true, mins == null ? null : at + mins * MINUTE);
    close();
  };
  const pickEnd = (h: number, m: number) => {
    if (at == null) return;
    const end = new Date(at);
    end.setHours(h, m, 0, 0);
    // An end earlier than the start means it runs past midnight.
    let endAt = end.getTime();
    if (endAt <= at) endAt = addDays(endAt, 1).getTime();
    onPick(at, true, endAt);
    close();
  };
  const dayKey = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  return <div class="quick-date-options space-y-3 p-2">
    <div>
      <p class="mb-1.5 text-xs font-medium text-mute">Date</p>
      <div class="quick-date-grid quick-days flex flex-wrap gap-1.5">
        <button type="button" role="menuitemradio" aria-checked={day === today} class={pickerChip(day === today)} onClick={() => pickDay(today)}>Today</button>
        <button type="button" role="menuitemradio" aria-checked={day === tomorrow} class={pickerChip(day === tomorrow)} onClick={() => pickDay(tomorrow)}>Tomorrow</button>
        <span class="relative inline-flex">
          <button type="button" role="menuitemradio" aria-checked={otherDay} class={pickerChip(otherDay)} onClick={() => openNative(dateRef.current)}>
            <Icon name="calendar" size={14} />
            {otherDay && day != null ? new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' }).format(day) : 'Pick a date'}
          </button>
          <input ref={dateRef} type="date" tabIndex={-1} aria-hidden="true" class="pointer-events-none absolute inset-0 opacity-0" value={day != null ? dayKey(day) : ''} onChange={(e) => { const v = e.currentTarget.value; if (v) { const [y, m, d] = v.split('-').map(Number); pickDay(new Date(y as number, (m as number) - 1, d).getTime()); } }} />
        </span>
      </div>
    </div>
    {day != null && <div>
      <p class="mb-1.5 text-xs font-medium text-mute">{durationMins != null ? 'Start time' : 'Time'}</p>
      <div class="quick-date-grid flex flex-wrap gap-1.5">
        <button type="button" role="menuitemradio" aria-checked={minutes == null} class={pickerChip(minutes == null)} onClick={() => { onPick(day, false); close(); }}>All day</button>
        {TIME_PRESETS.map((h) => {
          const active = minutes === h * 60;
          const past = day === today && h * 60 <= new Date(now).getHours() * 60 + new Date(now).getMinutes() && !active;
          return <button key={h} type="button" role="menuitemradio" aria-checked={active} disabled={past} title={past ? 'Already passed today' : undefined} class={pickerChip(active)} onClick={() => pickTime(h, 0)}>{formatHour(h)}</button>;
        })}
        <span class="relative inline-flex">
          <button type="button" role="menuitemradio" aria-checked={otherTime} class={pickerChip(otherTime)} onClick={() => openNative(timeRef.current)}>
            <Icon name="clock" size={14} />
            {otherTime && at != null ? formatTime(at) : mobile ? 'Custom' : 'Pick a time'}
          </button>
          <input ref={timeRef} type="time" tabIndex={-1} aria-hidden="true" class="pointer-events-none absolute inset-0 opacity-0" value={minutes == null ? '' : `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`} onChange={(e) => { const [h, m] = e.currentTarget.value.split(':').map(Number); if (h != null && m != null && !Number.isNaN(h)) pickTime(h, m); }} />
        </span>
      </div>
    </div>}
    {minutes != null && at != null && <div>
      <p class="mb-1.5 text-xs font-medium text-mute">Duration</p>
      <div class="quick-date-grid flex flex-wrap gap-1.5">
        <button type="button" role="menuitemradio" aria-checked={durationMins == null} title="Due at this time, no end" class={pickerChip(durationMins == null)} onClick={() => pickDuration(null)}>None</button>
        {DURATION_PRESETS.map((mins) => <button key={mins} type="button" role="menuitemradio" aria-checked={durationMins === mins} class={pickerChip(durationMins === mins)} onClick={() => pickDuration(mins)}>{durationLabel(mins)}</button>)}
        <span class="relative inline-flex">
          <button type="button" role="menuitemradio" aria-checked={otherDuration} class={pickerChip(otherDuration)} onClick={() => openNative(endRef.current)}>
            <Icon name="clock" size={14} />
            {otherDuration && parsed.dueAt != null ? `Until ${formatTime(parsed.dueAt)}` : mobile ? 'End time' : 'Pick end time'}
          </button>
          <input ref={endRef} type="time" tabIndex={-1} aria-hidden="true" class="pointer-events-none absolute inset-0 opacity-0" value={durationMs != null && parsed.dueAt != null ? `${pad(new Date(parsed.dueAt).getHours())}:${pad(new Date(parsed.dueAt).getMinutes())}` : ''} onChange={(e) => { const [h, m] = e.currentTarget.value.split(':').map(Number); if (h != null && m != null && !Number.isNaN(h)) pickEnd(h, m); }} />
        </span>
      </div>
    </div>}
    {day != null && <button type="button" role="menuitem" class="text-xs text-secondary underline-offset-2 hover:text-ink hover:underline" onClick={() => { onClear(); close(); }}>Remove date</button>}
  </div>;
}

export function QuickAdd() {
  return quickAddOpen.value ? <QuickAddDialog /> : null;
}

function QuickAddDialog() {
  const [text, setText] = useState(quickAddSeed.value);
  const input = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState(quickAddSeed.value.length);
  const [focused, setFocused] = useState(true);
  const [active, setActive] = useState(-1);
  const [dismissed, setDismissed] = useState<string | null>(null);
  /** Set when Escape only closed the suggestion list, so the dialog's native cancel doesn't also close the modal. */
  const keepOpen = useRef(false);
  const ctx = { categories: state.value.categories, members: state.value.members };
  const parsed = parseQuickAdd(text, ctx);
  const [error, setError] = useState('');
  const saving = useRef(false);
  const [base, setBase] = useState(quickAddDraft.value);
  const mobile = useTaskEntry('quick', () => close());
  const draft = mobile ? base : quickAddDraft.value;
  const inheritedDate = mobile && parsed.dueAt == null && draft.dueAt != null;
  const preview = inheritedDate ? { ...parsed, dueAt: draft.dueAt ?? null, startAt: draft.startAt ?? null, allDay: !!draft.allDay } : parsed;
  const fields = (createMissingCategory: boolean) => {
    const details = { ...draft, ...parsedToDraft(parsed, { createMissingCategory }) };
    if (mobile && parsed.newCategoryName && !createMissingCategory) details.categoryId = null;
    if (mobile && parsed.dueAt != null && parsed.startAt == null) {
      details.startAt = null;
      details.reminderMinutes = null;
    }
    return details;
  };
  const close = () => { quickAddOpen.value = false; };
  const onDialogClose = () => {
    if (keepOpen.current) { keepOpen.current = false; return; }
    close();
  };

  // Autocomplete for the token under the caret.
  const found = focused ? quickAddSuggestions(text, caret, ctx) : null;
  const tokenKey = found ? `${found.kind}:${found.start}` : null;
  const suggestions = found && tokenKey !== dismissed ? found : null;
  const queryKey = suggestions ? `${tokenKey}:${suggestions.query}` : '';
  useEffect(() => {
    // Prefixed tokens pre-select the first match so Enter accepts it; date words don't, so Enter still creates the task.
    setActive(suggestions && suggestions.kind !== 'date' ? 0 : -1);
  }, [queryKey]);
  useLayoutEffect(() => {
    if (tokenKey !== dismissed) setDismissed(null);
  }, [tokenKey]);
  useEffect(() => {
    document.getElementById(`quick-add-option-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const syncCaret = (el: HTMLInputElement | HTMLTextAreaElement) => setCaret(el.selectionStart ?? el.value.length);
  const accept = (option: QuickAddOption) => {
    if (!suggestions) return;
    const next = applyQuickAddSuggestion(text, suggestions, option);
    setText(next.text);
    setCaret(next.caret);
    const field = input.current;
    if (field) {
      field.value = next.text;
      field.focus();
      field.setSelectionRange(next.caret, next.caret);
    }
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (!suggestions) return;
    const n = suggestions.options.length;
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => (i + 1) % n); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => (i <= 0 ? n - 1 : i - 1)); }
    else if (e.key === 'Enter' && active >= 0) {
      const option = suggestions.options[active] as QuickAddOption;
      // A token that is already complete (e.g. "@me") doesn't need accepting: let Enter create the task.
      if (option.insert.toLowerCase() === text.slice(suggestions.start, suggestions.end).toLowerCase()) return;
      e.preventDefault();
      accept(option);
    }
    else if (e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); accept(suggestions.options[Math.max(active, 0)] as QuickAddOption); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); keepOpen.current = true; setDismissed(tokenKey); setTimeout(() => { keepOpen.current = false; }, 0); }
  };

  useEffect(() => { requestAnimationFrame(() => input.current?.focus()); }, []);

  const submit = (e?: Event) => {
    e?.preventDefault();
    if (!parsed.title.trim() || saving.current) return;
    const issue = mobile && scheduleError(fields(false));
    if (issue) { setError(issue); return; }
    saving.current = true;
    let created: Task;
    try {
      created = createTask(fields(true), { toastLabel: 'Task created' });
    } catch {
      saving.current = false;
      setError('Could not create task. Please try again.');
      return;
    }
    if (quickAddInboxId.value) void setItemStatus(quickAddInboxId.value, 'converted', created.id);
    close();
  };

  const typing = text.trim().length > 0;
  const chips = [...parsed.tokens].sort((a, b) => CHIP_ORDER[a.kind] - CHIP_ORDER[b.kind]);
  /** Append a token starter (e.g. "#") and leave the caret after it so the user keeps typing. */
  const insertHint = (starter: string) => {
    const next = `${text.trimEnd()}${text.trim() ? ' ' : ''}${starter}`;
    setText(next);
    setCaret(next.length);
    requestAnimationFrame(() => { input.current?.focus(); input.current?.setSelectionRange(next.length, next.length); });
  };
  const dateToken = parsed.tokens.find((token) => token.kind === 'date');
  const visibleDate = dateToken ?? (inheritedDate ? { kind: 'date' as const, raw: '', text: '', start: 0, end: 0 } : undefined);
  const writeText = (next: string) => {
    setError('');
    setText(next);
    setCaret(next.length);
  };
  const pickDate = (at: number, withTime: boolean, endAt: number | null = null) => writeText(setQuickAddDate(text, dateToken, at, withTime, Date.now(), endAt));
  const clearDate = () => {
    setError('');
    if (mobile) setBase({ ...base, startAt: null, dueAt: null, allDay: false, reminderMinutes: null });
    if (dateToken) writeText(removeQuickAddToken(text, dateToken));
  };
  const datePicker = (trigger: (props: Parameters<Parameters<typeof Popover>[0]['trigger']>[0]) => preact.JSX.Element) => (
    <Popover label="Date and time" align="start" width={400} trigger={trigger} sheet panelClass={mobile ? 'entry-picker quick-picker' : undefined}>
      {(closePanel) => <>
        {mobile && <header><h3>Date and time</h3><button type="button" role="menuitem" class="quick-picker-done" onClick={closePanel}>Done</button></header>}
        <DatePickerPanel mobile={mobile} parsed={preview} onPick={pickDate} onClear={clearDate} close={() => { closePanel(); requestAnimationFrame(() => input.current?.focus()); }} />
      </>}
    </Popover>
  );
  const openDetails = () => {
    const details = mobile ? fields(false) : parsed.title ? fields(false) : draft;
    close();
    newTask(details, quickAddInboxId.value ?? undefined, { seed: text, draft: details, newCategoryName: mobile ? parsed.newCategoryName ?? undefined : undefined });
  };

  type Field = HTMLInputElement | HTMLTextAreaElement;
  type FieldEvent = { currentTarget: Field };
  const inputProps = {
    ref: (node: Field | null) => { input.current = node; },
    id: 'quick-add-input',
    name: 'quick-add',
    class: 'field h-[54px] rounded-xl border-accent px-4 text-[17px]',
    placeholder: 'e.g. Review budget Friday 2pm #work !high @me…',
    'aria-autocomplete': 'list' as const,
    'aria-controls': 'quick-add-suggestions',
    'aria-activedescendant': suggestions && active >= 0 ? `quick-add-option-${active}` : undefined,
    'aria-describedby': typing ? 'quick-add-format' : undefined,
    value: text,
    onInput: (event: FieldEvent) => {
      setText(event.currentTarget.value);
      setError('');
      syncCaret(event.currentTarget);
    },
    onKeyDown: (event: KeyboardEvent) => {
      if (event.isComposing) return;
      onKeyDown(event);
      if (mobile && event.key === 'Enter' && !event.defaultPrevented) submit(event);
    },
    onKeyUp: (event: FieldEvent & KeyboardEvent) => {
      if (!['ArrowUp', 'ArrowDown', 'Enter', 'Tab', 'Escape'].includes(event.key)) syncCaret(event.currentTarget);
    },
    onClick: (event: FieldEvent) => syncCaret(event.currentTarget),
    onFocus: (event: FieldEvent) => { setFocused(true); syncCaret(event.currentTarget); },
    onBlur: () => setFocused(false),
  };
  const inherited = [
    { kind: 'category', label: ctx.categories.find((c) => c.id === base.categoryId)?.name },
    { kind: 'priority', label: base.priority && PRIORITY_LABEL[base.priority] },
    { kind: 'assignee', label: ctx.members.find((m) => m.id === base.assigneeId)?.name },
  ] as const;
  const clearBase = (kind: QuickAddToken['kind']) => {
    const next = { ...base };
    if (kind === 'category') delete next.categoryId;
    if (kind === 'priority') delete next.priority;
    if (kind === 'assignee') delete next.assigneeId;
    setBase(next);
  };
  return <Dialog open onClose={onDialogClose} title="Add task" description={mobile ? "Type a title, date and priority." : "Type a task with a date, category or priority."} size="lg" className="quick-add-dialog h-[380px] max-h-[min(88dvh,380px)] max-w-[680px] rounded-2xl backdrop:bg-[#0c1413]/70">
    <form id="quick-add" onSubmit={submit} class="flex h-full min-h-0 flex-col" autocomplete="off">
      <div class="flex-1 px-6 pt-5">
        <label for="quick-add-input" class="sr-only">Task</label>
        <div class="relative">
          {mobile ? <textarea {...inputProps} /> : <input {...inputProps} role="combobox" aria-expanded={!!suggestions} />}
          {suggestions && <div id="quick-add-suggestions" role="listbox" aria-label={SUGGESTION_LABEL[suggestions.kind]} class="absolute top-[60px] left-0 z-20 max-h-[132px] w-[300px] overflow-y-auto rounded-xl border border-divider bg-elevated p-1 shadow-float">
            {suggestions.options.map((option, index) => (
              // biome-ignore lint/a11y/useKeyWithClickEvents: keyboard selection is handled on the combobox input (arrows, Enter, Tab).
              <div
                key={option.id}
                id={`quick-add-option-${index}`}
                role="option"
                tabIndex={-1}
                aria-selected={index === active}
                class={`flex h-[30px] cursor-pointer items-center gap-2 rounded-lg px-2.5 text-[13px] ${index === active ? 'bg-accent-soft text-accent' : 'text-ink hover:bg-hover'}`}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActive(index)}
                onClick={() => accept(option)}
              >
                <OptionMark option={option} />
                <span class="min-w-0 flex-1 truncate font-medium">{option.label}</span>
                <span class="shrink-0 text-xs text-mute">{option.at != null ? SHORT_DATE.format(option.at) : option.hint}</span>
              </div>
            ))}
          </div>}
        </div>
        {/* Syntax reminder under the field once typing starts (the placeholder covers the empty state). Space is reserved so nothing shifts. */}
        {!mobile && <p id="quick-add-format" class={`mt-2 h-4 text-xs leading-4 text-mute transition-opacity duration-150 ${typing ? 'opacity-100' : 'opacity-0'}`} aria-hidden={typing ? undefined : 'true'}>
          Add <span class="text-secondary">Friday 2pm</span> · <span class="text-secondary">#category</span> · <span class="text-secondary">!high</span>, <span class="text-secondary">!medium</span>, <span class="text-secondary">!low</span> · <span class="text-secondary">@person</span>
        </p>}
        <div class="mt-3" aria-live="polite">
          {mobile && <strong>Check the detected details</strong>}
          {parsed.title && <p class={mobile ? "sr-only" : "text-lg font-bold leading-6 text-ink"}>{parsed.title}</p>}
          {!mobile && <p class="mt-1 text-[13px] text-secondary">{chips.length ? 'Edit or remove any detected detail' : typing ? 'Details you add will appear here' : 'Add a date, #category, !priority or @person as you type'}</p>}
          <div class="mt-3 flex flex-wrap gap-2 entry-chips">
            {/* The date control stays mounted whether or not a date is detected, so its picker survives picking a day. */}
            {datePicker((props) => visibleDate
              ? <div class="inline-flex h-[34px] items-center rounded-[9px] border border-accent-soft bg-accent-soft pr-3 text-[13px] font-semibold text-accent">
                  <button type="button" {...props} aria-label={`Date: ${chipLabel(visibleDate, preview)}. Change date or time`} class="inline-flex h-full items-center gap-1.5 rounded-[9px] pr-2 pl-4 hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring"><Icon name="calendar" size={14} />{chipLabel(visibleDate, preview)}</button>
                  <button type="button" aria-label={`Remove date: ${chipLabel(visibleDate, preview)}`} class="inline-flex h-5 items-center justify-center rounded-sm px-1 text-accent hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring" onClick={() => { clearDate(); input.current?.focus(); }}>×</button>
                </div>
              : <button type="button" {...props} aria-label="Date, pick a day and time" class="inline-flex h-[34px] items-center gap-1.5 rounded-[9px] border border-dashed border-divider px-4 text-[13px] text-mute transition-colors hover:border-accent hover:text-accent focus-visible:outline-2 focus-visible:outline-ring"><Icon name="calendar" size={14} />+ Date</button>)}
            {chips.some((token) => token.kind !== 'date') && <ul class="flex flex-wrap gap-2" aria-label="Detected details">
              {chips.filter((token) => token.kind !== 'date').map((token) => {
                const label = chipLabel(token, parsed);
                return <li key={`${token.kind}-${token.start}`} class="inline-flex h-[34px] items-center gap-2 rounded-[9px] border border-accent-soft bg-accent-soft px-5 text-[13px] font-semibold text-accent">
                  {mobile ? <button type="button" aria-label={`Edit ${token.kind}: ${label}`} onClick={() => {
                    input.current?.focus();
                    input.current?.setSelectionRange(token.start, token.end);
                  }}>{label}</button> : label}
                  <button type="button" aria-label={`Remove ${token.kind}: ${label}`} class="-mx-1 inline-flex h-5 items-center justify-center rounded-sm px-1 text-accent hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring" onClick={() => { if (mobile) clearBase(token.kind); const next = removeQuickAddToken(text, token); setText(next); setCaret(next.length); input.current?.focus(); }}>×</button>
                </li>;
              })}
            </ul>}
            {/* Format hints stay visible for every detail not yet detected, so the syntax is never hidden by typing. */}
            {mobile && inherited.map(({ kind, label }) => label && !chips.some((t) => t.kind === kind) &&
              <div key={kind} class="entry-inherited">
                <button type="button" aria-label={`Edit ${kind}: ${label}`} onClick={() => insertHint(HINTS.find((h) => h.kind === kind)?.insert ?? '')}>{label}</button>
                <button type="button" aria-label={`Remove ${kind}: ${label}`} onClick={() => clearBase(kind)}>×</button>
              </div>)}
            {!mobile && HINTS.filter((hint) => hint.kind !== 'date' && !chips.some((token) => token.kind === hint.kind)).map((hint) => (
              <button key={hint.kind} type="button" title={hint.example} aria-label={`${hint.label}, for example ${hint.example}`} class="inline-flex h-[34px] items-center rounded-[9px] border border-dashed border-divider px-4 text-[13px] text-mute transition-colors hover:border-accent hover:text-accent focus-visible:outline-2 focus-visible:outline-ring" onClick={() => insertHint(hint.insert)}>
                + {hint.label}
              </button>
            ))}
          </div>
        </div>
        {mobile && <details id="quick-add-format"><summary>How quick entry works ›</summary>
          <p>Try Friday 2pm, #category, !high, !medium, !low or @me. Tap a detail to edit it or × to remove it.</p>
        </details>}
      </div>
      {error && <p role="alert" class="text-danger">{error}</p>}
      <div class="flex h-[86px] shrink-0 items-center gap-2.5 border-t border-divider px-6">
        <span class="mr-auto hidden text-[13px] text-secondary sm:inline">Enter to create</span>
        {!mobile && <Button type="button" class="h-[42px] rounded-[9px] px-5" onClick={close}>Cancel</Button>}
        <Button type="button" class="h-[42px] rounded-[9px] px-6" onClick={openDetails}>Add details</Button>
        <Button variant="primary" type="submit" class="h-[42px] rounded-[9px] px-[34px]" disabled={!parsed.title.trim()}>Create task</Button>
      </div>
    </form>
  </Dialog>;
}
