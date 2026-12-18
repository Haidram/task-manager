import { dismissToast, toasts, undo } from '../lib/store';
import { shortcutsOpen } from '../lib/ui-state';
import { Icon } from '../ui/icons';
import { Dialog, Kbd } from '../ui/primitives';

export function Toaster() {
  const list = toasts.value;
  return (
    <div data-popover-safe data-toaster class="pointer-events-none fixed right-0 bottom-0 z-[60] flex w-full max-w-sm flex-col gap-2 p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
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
              {t.action && (
                <button type="button" class="rounded-sm px-1.5 py-0.5 font-medium underline-offset-2 hover:underline" onClick={() => { t.action?.run(); dismissToast(t.id); }}>
                  {t.action.label}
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

export { PlanDialog } from './PlanDialog';
