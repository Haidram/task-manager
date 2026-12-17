import { useEffect, useRef, useState } from 'preact/hooks';
import { formatDue } from '../lib/dates';
import { parseQuickAdd, type ParsedTask } from '../lib/nlp';
import { createCategory, createTask, state } from '../lib/store';
import { setItemStatus } from '../lib/inbox';
import type { Task } from '../lib/types';
import { PRIORITY_LABEL } from '../lib/types';
import { newTask, quickAddDraft, quickAddInboxId, quickAddOpen, quickAddSeed } from '../lib/ui-state';
import { Icon, type IconName } from '../ui/icons';
import { Button, Dialog, Kbd } from '../ui/primitives';

export function parsedToDraft(p: ParsedTask): Partial<Task> & { title: string } {
  let categoryId = p.categoryId;
  if (!categoryId && p.newCategoryName) categoryId = createCategory(p.newCategoryName).id;
  const draft: Partial<Task> & { title: string } = { title: p.title };
  if (p.priority) draft.priority = p.priority;
  if (categoryId) draft.categoryId = categoryId;
  if (p.assigneeId) draft.assigneeId = p.assigneeId;
  if (p.dueAt != null) {
    draft.dueAt = p.dueAt;
    draft.allDay = p.allDay;
  }
  if (p.startAt != null) {
    draft.startAt = p.startAt;
    draft.reminderMinutes = state.value.settings.defaultReminder;
  }
  return draft;
}

export function ParsePreview({ parsed }: { parsed: ParsedTask }) {
  const chips: { icon: IconName; text: string }[] = [];
  if (parsed.dueAt != null) chips.push({ icon: 'calendar', text: parsed.startAt != null ? `${formatDue(parsed.startAt, false)} → ${formatDue(parsed.dueAt, parsed.allDay)}` : formatDue(parsed.dueAt, parsed.allDay) });
  if (parsed.priority) chips.push({ icon: 'flag', text: PRIORITY_LABEL[parsed.priority] });
  const cat = parsed.categoryId ? state.value.categories.find((c) => c.id === parsed.categoryId)?.name : parsed.newCategoryName ? `${parsed.newCategoryName} (new)` : null;
  if (cat) chips.push({ icon: 'tag', text: cat });
  if (parsed.assigneeId) chips.push({ icon: 'user', text: state.value.members.find((m) => m.id === parsed.assigneeId)?.name ?? '' });
  if (!chips.length) return null;
  return (
    <ul class="flex flex-wrap gap-1.5" aria-label="Detected details">
      {chips.map((c) => (
        <li key={c.text} class="inline-flex items-center gap-1 rounded-sm bg-accent-soft px-2 py-0.5 text-xs font-medium text-accent">
          <Icon name={c.icon} size={12} />
          {c.text}
        </li>
      ))}
    </ul>
  );
}

export function QuickAdd() {
  const open = quickAddOpen.value;
  return open ? <QuickAddDialog /> : null;
}

function QuickAddDialog() {
  const [text, setText] = useState(quickAddSeed.value);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const s = state.value;
  const parsed = parseQuickAdd(text, { categories: s.categories, members: s.members });
  const close = () => {
    quickAddOpen.value = false;
  };

  useEffect(() => {
    requestAnimationFrame(() => input.current?.focus());
  }, []);

  const submit = (e: Event) => {
    e.preventDefault();
    if (!parsed.title) {
      setError('Type what needs doing, for example “Call Sam tomorrow 3pm”.');
      input.current?.focus();
      return;
    }
    const created = createTask({ ...quickAddDraft.value, ...parsedToDraft(parsed) });
    if (quickAddInboxId.value) void setItemStatus(quickAddInboxId.value, 'converted', created.id);
    setText('');
    setError('');
    close();
  };

  return (
    <Dialog
      open
      onClose={close}
      title="Add task"
      description="Type naturally. Dates, times, #category, !priority and @person are detected."
      footer={
        <>
          <span class="mr-auto hidden text-xs text-mute sm:inline">
            <Kbd>Enter</Kbd> to add
          </span>
          <Button
            onClick={() => {
              close();
              newTask({ ...quickAddDraft.value, ...(parsed.title ? parsedToDraft(parsed) : {}) }, quickAddInboxId.value ?? undefined);
            }}
          >
            Add Details…
          </Button>
          <Button variant="primary" type="submit" form="quick-add">
            Add Task
          </Button>
        </>
      }
    >
      <form id="quick-add" onSubmit={submit} class="space-y-3 p-5" autocomplete="off">
        <label for="quick-add-input" class="sr-only">
          Task
        </label>
        <input
          ref={input}
          id="quick-add-input"
          name="quick-add"
          class="field h-11 text-base"
          placeholder="e.g. Review budget friday 2pm #work !high…"
          value={text}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby="quick-add-help"
          onInput={(e) => {
            setText(e.currentTarget.value);
            setError('');
          }}
        />
        {error ? (
          <p class="text-sm text-danger" id="quick-add-help">
            {error}
          </p>
        ) : (
          <div id="quick-add-help" aria-live="polite" class="min-h-6">
            {parsed.title && text.trim() ? (
              <div class="space-y-2">
                <p class="text-sm">
                  <span class="text-mute">Title: </span>
                  <span class="font-medium">{parsed.title}</span>
                </p>
                <ParsePreview parsed={parsed} />
              </div>
            ) : (
              <p class="text-sm text-mute">Try “Pay rent friday !p1 #personal” or “Call Mei tomorrow 9:30am @me”.</p>
            )}
          </div>
        )}
      </form>
    </Dialog>
  );
}
