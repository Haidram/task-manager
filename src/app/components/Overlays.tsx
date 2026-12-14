import { useState } from 'preact/hooks';
import { dateKey, formatDuration } from '../lib/dates';
import { commit, dismissToast, state, tasksById, toasts, undo } from '../lib/store';
import { suggestPlan } from '../lib/tasks';
import { PRIORITY_LABEL } from '../lib/types';
import { openTask, planOpen, shortcutsOpen } from '../lib/ui-state';
import { Icon } from '../ui/icons';
import { Button, Dialog, Kbd, PriorityBadge } from '../ui/primitives';

export function Toaster() {
  const list = toasts.value;
  return (
    <div class="pointer-events-none fixed right-0 bottom-0 z-[60] flex w-full max-w-sm flex-col gap-2 p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
      <div aria-live="polite" class="flex flex-col gap-2">
        {list
          .filter((t) => t.kind !== 'error')
          .map((t) => (
            <div key={t.id} class="pointer-events-auto flex animate-pop-in items-center gap-3 rounded-md bg-inverse px-3.5 py-2.5 text-sm text-on-inverse shadow-float">
              <span class="min-w-0 flex-1">{t.message}</span>
              {t.undo && (
                <button type="button" class="rounded-sm px-1.5 py-0.5 font-medium underline-offset-2 hover:underline" onClick={() => undo()}>
                  Undo
                </button>
              )}
              <button type="button" aria-label="Dismiss" class="opacity-70 hover:opacity-100" onClick={() => dismissToast(t.id)}>
                <Icon name="x" size={14} />
              </button>
            </div>
          ))}
      </div>
      <div role="alert" class="flex flex-col gap-2">
        {list
          .filter((t) => t.kind === 'error')
          .map((t) => (
            <div key={t.id} class="pointer-events-auto flex animate-pop-in items-start gap-3 rounded-md border border-danger/40 bg-elevated px-3.5 py-2.5 text-sm shadow-float">
              <Icon name="alert" size={16} class="mt-0.5 text-danger" />
              <span class="min-w-0 flex-1">{t.message}</span>
              <button type="button" aria-label="Dismiss error" class="text-mute hover:text-ink" onClick={() => dismissToast(t.id)}>
                <Icon name="x" size={14} />
              </button>
            </div>
          ))}
      </div>
    </div>
  );
}

const SHORTCUTS: [string[], string][] = [
  [['Ctrl', 'K'], 'Command palette & search'],
  [['/'], 'Search'],
  [['C'], 'Quick add task'],
  [['N'], 'New task with details'],
  [['P'], 'Plan my day'],
  [['Ctrl', 'Z'], 'Undo'],
  [['['], 'Collapse sidebar'],
  [['G', 'H'], 'Go to Home'],
  [['G', 'I'], 'Go to Inbox'],
  [['G', 'C'], 'Go to Calendar'],
  [['G', 'T'], 'Go to Tasks'],
  [['G', 'N'], 'Go to Insights'],
  [['G', 'S'], 'Go to Settings'],
  [['?'], 'Show shortcuts'],
];

export function ShortcutsDialog() {
  const close = () => {
    shortcutsOpen.value = false;
  };
  if (!shortcutsOpen.value) return null;
  return (
    <Dialog open onClose={close} title="Keyboard shortcuts" size="sm">
      <dl class="divide-y divide-divider px-5 py-2">
        {SHORTCUTS.map(([keys, label]) => (
          <div key={label} class="flex items-center justify-between py-2 text-sm">
            <dt class="text-secondary">{label}</dt>
            <dd class="flex gap-1">
              {keys.map((k) => (
                <Kbd key={k}>{k}</Kbd>
              ))}
            </dd>
          </div>
        ))}
      </dl>
      <p class="border-t border-divider px-5 py-3 text-xs text-mute">On macOS use ⌘ instead of Ctrl.</p>
    </Dialog>
  );
}

export function PlanDialog() {
  return planOpen.value ? <PlanInner /> : null;
}

function PlanInner() {
  const s = state.value;
  const plan = suggestPlan(s.tasks, tasksById.value, s.settings.dailyCapacityMin);
  const [picked, setPicked] = useState<Set<string>>(() => new Set(plan.map((p) => p.task.id)));
  const total = plan.filter((p) => picked.has(p.task.id)).reduce((a, p) => a + p.minutes, 0);
  const close = () => {
    planOpen.value = false;
  };
  const accept = () => {
    const today = dateKey(Date.now());
    commit(`Planned ${picked.size} task${picked.size === 1 ? '' : 's'} for today`, (d) => {
      for (const t of d.tasks) {
        if (picked.has(t.id)) t.plannedFor = today;
        else if (t.plannedFor === today) t.plannedFor = null;
      }
    });
    close();
  };
  return (
    <Dialog
      open
      onClose={close}
      title="Plan my day"
      description={`Suggested from deadlines, priority and dependencies, up to your ${formatDuration(s.settings.dailyCapacityMin)} daily capacity.`}
      footer={
        <>
          <span class="mr-auto text-sm text-secondary tabular-nums">
            {picked.size} tasks · {formatDuration(total)}
          </span>
          <Button onClick={close}>Cancel</Button>
          <Button variant="primary" onClick={accept} disabled={picked.size === 0}>
            Save Plan
          </Button>
        </>
      }
    >
      {plan.length === 0 ? (
        <p class="px-5 py-8 text-center text-sm text-secondary">Nothing urgent. Enjoy a lighter day or pick something from Tasks.</p>
      ) : (
        <ul class="divide-y divide-divider">
          {plan.map((p) => (
            <li key={p.task.id} class="flex items-center gap-3 px-5 py-3">
              <input
                type="checkbox"
                id={`plan-${p.task.id}`}
                class="size-4 accent-[var(--ink)]"
                checked={picked.has(p.task.id)}
                onChange={(e) => {
                  const next = new Set(picked);
                  if (e.currentTarget.checked) next.add(p.task.id);
                  else next.delete(p.task.id);
                  setPicked(next);
                }}
              />
              <label for={`plan-${p.task.id}`} class="min-w-0 flex-1 cursor-pointer">
                <span class="block truncate text-sm font-medium">{p.task.title}</span>
                <span class="mt-0.5 flex items-center gap-2 text-xs text-secondary">
                  <Icon name="sparkles" size={12} />
                  {p.reason}
                  <span aria-hidden="true">·</span>
                  {formatDuration(p.minutes)}
                </span>
              </label>
              <span title={`${PRIORITY_LABEL[p.task.priority]} priority`}>
                <PriorityBadge priority={p.task.priority} compact />
              </span>
              <button
                type="button"
                class="text-xs text-secondary hover:text-ink hover:underline"
                onClick={() => {
                  close();
                  openTask(p.task.id);
                }}
              >
                Open
              </button>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
