import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { parseQuickAdd } from '../lib/nlp';
import { createTask, liveTasks, state, undo, updateSettings } from '../lib/store';
import { isDone } from '../lib/tasks';
import { openQuickAdd, openTask, paletteOpen, planOpen, shortcutsOpen, newTask } from '../lib/ui-state';
import { Icon, type IconName } from '../ui/icons';
import { Dialog, Kbd } from '../ui/primitives';
import { parsedToDraft } from './QuickAdd';

interface Command {
  id: string;
  group: 'Tasks' | 'Actions' | 'Navigation';
  label: string;
  hint?: string;
  icon: IconName;
  keywords?: string;
  run: () => void;
}

const go = (path: string) => () => {
  window.location.href = path;
};

export function CommandPalette() {
  return paletteOpen.value ? <Palette /> : null;
}

function Palette() {
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const close = () => {
    paletteOpen.value = false;
  };

  useEffect(() => {
    requestAnimationFrame(() => input.current?.focus());
  }, []);

  const commands = useMemo<Command[]>(() => {
    const base: Command[] = [
      { id: 'new', group: 'Actions', label: 'New Task', hint: 'C', icon: 'plus', keywords: 'add create', run: () => openQuickAdd() },
      { id: 'new-detail', group: 'Actions', label: 'New Task With Details', icon: 'plus', keywords: 'add create form', run: () => newTask() },
      { id: 'plan', group: 'Actions', label: 'Plan My Day', hint: 'P', icon: 'sparkles', keywords: 'smart daily planning today', run: () => { planOpen.value = true; } },
      { id: 'undo', group: 'Actions', label: 'Undo Last Action', hint: 'Ctrl Z', icon: 'undo', run: () => undo() },
      { id: 'theme-light', group: 'Actions', label: 'Theme: Light', icon: 'sun', keywords: 'appearance', run: () => updateSettings({ theme: 'light' }) },
      { id: 'theme-dark', group: 'Actions', label: 'Theme: Dark', icon: 'moon', keywords: 'appearance', run: () => updateSettings({ theme: 'dark' }) },
      { id: 'theme-system', group: 'Actions', label: 'Theme: System', icon: 'monitor', keywords: 'appearance auto', run: () => updateSettings({ theme: 'system' }) },
      { id: 'shortcuts', group: 'Actions', label: 'Keyboard Shortcuts', hint: '?', icon: 'keyboard', keywords: 'help keys', run: () => { shortcutsOpen.value = true; } },
      { id: 'go-home', group: 'Navigation', label: 'Go to Home', hint: 'G H', icon: 'home', keywords: 'dashboard', run: go('/app') },
      { id: 'go-inbox', group: 'Navigation', label: 'Go to Inbox', hint: 'G I', icon: 'inbox', run: go('/app/inbox') },
      { id: 'go-calendar', group: 'Navigation', label: 'Go to Calendar', hint: 'G C', icon: 'calendar', run: go('/app/calendar') },
      { id: 'go-tasks', group: 'Navigation', label: 'Go to Tasks', hint: 'G T', icon: 'tasks', run: go('/app/tasks') },
      { id: 'go-kanban', group: 'Navigation', label: 'Open Kanban Board', icon: 'kanban', keywords: 'board', run: go('/app/tasks?view=kanban') },
      { id: 'go-overdue', group: 'Navigation', label: 'Show Overdue Tasks', icon: 'alert', keywords: 'late', run: go('/app/tasks?due=overdue') },
      { id: 'go-insights', group: 'Navigation', label: 'Go to Insights', hint: 'G N', icon: 'insights', keywords: 'metrics stats', run: go('/app/insights') },
      { id: 'go-settings', group: 'Navigation', label: 'Go to Settings', hint: 'G S', icon: 'settings', keywords: 'preferences', run: go('/app/settings') },
      { id: 'go-trash', group: 'Navigation', label: 'Go to Trash', icon: 'trash', keywords: 'deleted restore', run: go('/app/trash') },
      { id: 'go-profile', group: 'Navigation', label: 'Go to Profile', icon: 'user', run: go('/app/profile') },
    ];
    return base;
  }, []);

  const query = q.trim().toLowerCase();
  const taskResults: Command[] = query
    ? liveTasks.value
        .filter((t) => `${t.title} ${t.description} tm-${t.seq}`.toLowerCase().includes(query))
        .sort((a, b) => Number(isDone(a)) - Number(isDone(b)) || b.updatedAt - a.updatedAt)
        .slice(0, 8)
        .map((t) => ({ id: `task-${t.id}`, group: 'Tasks' as const, label: t.title, hint: `TM-${t.seq}`, icon: isDone(t) ? 'check' : 'circle', run: () => openTask(t.id) }))
    : [];
  const cmdResults = commands.filter((c) => !query || `${c.label} ${c.keywords ?? ''}`.toLowerCase().includes(query));
  const results: Command[] = [...taskResults, ...cmdResults];
  if (query) {
    const s = state.value;
    const parsed = parseQuickAdd(q, { categories: s.categories, members: s.members });
    if (parsed.title) {
      results.push({
        id: 'create',
        group: 'Actions',
        label: `Create task “${parsed.title}”`,
        icon: 'plus',
        run: () => createTask(parsedToDraft(parsed)),
      });
    }
  }
  const safeActive = Math.min(active, Math.max(0, results.length - 1));

  const run = (c: Command | undefined) => {
    if (!c) return;
    close();
    c.run();
  };

  useEffect(() => {
    list.current?.querySelector(`[data-index="${safeActive}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [safeActive]);

  let lastGroup = '';
  return (
    <Dialog open onClose={close} title="Command palette" hideTitle size="md">
      <div class="flex items-center gap-2 border-b border-divider px-4">
        <Icon name="search" size={16} class="text-mute" />
        <input
          ref={input}
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={results[safeActive] ? `cmd-${results[safeActive].id}` : undefined}
          aria-label="Search tasks and commands"
          class="h-12 min-w-0 flex-1 bg-transparent text-[15px] placeholder:text-mute focus-visible:outline-none"
          placeholder="Search tasks or type a command…"
          value={q}
          autocomplete="off"
          spellcheck={false}
          onInput={(e) => {
            setQ(e.currentTarget.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActive((safeActive + 1) % Math.max(1, results.length));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((safeActive - 1 + results.length) % Math.max(1, results.length));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              run(results[safeActive]);
            }
          }}
        />
        <Kbd>Esc</Kbd>
      </div>
      <div ref={list} id="palette-list" role="listbox" aria-label="Results" class="max-h-[min(60dvh,420px)] overflow-y-auto p-1.5">
        {results.length === 0 && <p class="px-3 py-8 text-center text-sm text-mute">No results for “{q}”.</p>}
        {results.map((c, i) => {
          const header = c.group !== lastGroup ? c.group : null;
          lastGroup = c.group;
          return (
            <div key={c.id}>
              {header && <div class="px-2.5 pt-2.5 pb-1 eyebrow">{header}</div>}
              <div
                id={`cmd-${c.id}`}
                role="option"
                tabIndex={-1}
                aria-selected={i === safeActive}
                data-index={i}
                onMouseMove={() => i !== safeActive && setActive(i)}
                onClick={() => run(c)}
                onKeyDown={(e) => e.key === 'Enter' && run(c)}
                class={`flex cursor-pointer items-center gap-2.5 rounded-sm px-2.5 py-2 text-sm ${i === safeActive ? 'bg-hover text-ink' : 'text-secondary'}`}
              >
                <Icon name={c.icon} size={15} />
                <span class="min-w-0 flex-1 truncate text-ink">{c.label}</span>
                {c.hint && <span class="font-mono text-[11px] text-mute">{c.hint}</span>}
              </div>
            </div>
          );
        })}
      </div>
    </Dialog>
  );
}
