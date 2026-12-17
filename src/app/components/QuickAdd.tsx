import { useEffect, useRef, useState } from 'preact/hooks';
import { formatDue } from '../lib/dates';
import { parseQuickAdd, removeQuickAddToken, type ParsedTask } from '../lib/nlp';
import { createCategory, createTask, state } from '../lib/store';
import { setItemStatus } from '../lib/inbox';
import type { Task } from '../lib/types';
import { PRIORITY_LABEL } from '../lib/types';
import { newTask, quickAddDraft, quickAddInboxId, quickAddOpen, quickAddSeed } from '../lib/ui-state';
import { Icon } from '../ui/icons';
import { Button, Dialog, Kbd, CATEGORY_DOT } from '../ui/primitives';

export function parsedToDraft(p: ParsedTask): Partial<Task> & { title: string } {
  let categoryId = p.categoryId;
  if (!categoryId && p.newCategoryName) categoryId = createCategory(p.newCategoryName).id;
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

export function QuickAdd() {
  return quickAddOpen.value ? <QuickAddDialog /> : null;
}

function QuickAddDialog() {
  const [text, setText] = useState(quickAddSeed.value);
  const input = useRef<HTMLInputElement>(null);
  const parsed = parseQuickAdd(text, { categories: state.value.categories, members: state.value.members });
  const close = () => { quickAddOpen.value = false; };

  useEffect(() => { requestAnimationFrame(() => input.current?.focus()); }, []);

  const submit = (e?: Event) => {
    e?.preventDefault();
    if (!parsed.title.trim()) return;
    const created = createTask({ ...quickAddDraft.value, ...parsedToDraft(parsed) }, { toastLabel: 'Task created' });
    if (quickAddInboxId.value) void setItemStatus(quickAddInboxId.value, 'converted', created.id);
    close();
  };

  const chips = parsed.tokens.map((token, index) => {
    const category = token.kind === 'category' ? state.value.categories.find((c) => c.id === parsed.categoryId) : null;
    const time = token.kind === 'date' && parsed.dueAt != null && !parsed.allDay
      ? new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).format(parsed.dueAt)
      : null;
    const label = token.kind === 'date'
      ? (parsed.dueAt == null ? token.text : `${new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' }).format(parsed.dueAt)}${time ? ` · ${time}` : ''}`)
      : token.kind === 'priority' ? PRIORITY_LABEL[parsed.priority ?? 'medium']
        : token.kind === 'category' ? token.text : token.text;
    const color = token.kind === 'priority'
      ? parsed.priority === 'high' || parsed.priority === 'urgent' ? 'text-warning' : parsed.priority === 'medium' ? 'text-accent' : 'text-secondary'
      : '';
    return <li key={`${token.kind}-${index}`} class="inline-flex h-[34px] items-center gap-2 rounded-[9px] border border-divider bg-surface px-2.5 text-[13px] text-secondary">
      {category && <span class={`size-2 rounded-full ${CATEGORY_DOT[category.color]}`} aria-hidden="true" />}
      {token.kind === 'priority' && <span class={`size-2 rounded-full bg-current ${color}`} aria-hidden="true" />}
      {label}
      <button type="button" aria-label={`Remove ${token.kind} ${label}`} class="ml-0.5 text-mute hover:text-ink" onClick={() => setText((value) => removeQuickAddToken(value, token.raw))}>×</button>
    </li>;
  });

  return <Dialog open onClose={close} title="Add task" description="Type a task with a date, category or priority." size="lg" className="quick-add-dialog h-[380px] max-h-[min(88dvh,380px)] max-w-[680px] rounded-2xl backdrop:bg-[#0c1413]/70">
    <form id="quick-add" onSubmit={submit} class="flex h-full min-h-0 flex-col" autocomplete="off">
      <div class="flex-1 px-6 pt-5">
        <label for="quick-add-input" class="sr-only">Task</label>
        <input ref={input} id="quick-add-input" name="quick-add" class="field h-[54px] rounded-xl px-4 text-[15px]" placeholder="Review budget Friday 2pm #work !high @me" value={text} onInput={(e) => setText(e.currentTarget.value)} />
        <div class="mt-4" aria-live="polite">
          {parsed.title && <p class="text-sm font-bold text-ink">{parsed.title}</p>}
          <p class="mt-1 text-[13px] text-secondary">Edit or remove any detected detail</p>
          {chips.length > 0 && <ul class="mt-3 flex flex-wrap gap-2" aria-label="Detected details">{chips}</ul>}
        </div>
      </div>
      <div class="flex h-[65px] shrink-0 items-center gap-2 border-t border-divider px-6">
        <span class="mr-auto hidden items-center gap-1.5 text-[13px] text-secondary sm:inline-flex"><Kbd>Enter</Kbd> to create</span>
        <Button type="button" onClick={close}>Cancel</Button>
        <Button type="button" onClick={() => { const details = { ...quickAddDraft.value, ...(parsed.title ? parsedToDraft(parsed) : {}) }; close(); newTask(details, quickAddInboxId.value ?? undefined); }}>Add details</Button>
        <Button variant="primary" type="submit" disabled={!parsed.title.trim()}><Icon name="plus" size={14} />Create task</Button>
      </div>
    </form>
  </Dialog>;
}
