import { useState } from 'preact/hooks';
import { IntegrationsSection } from '../components/Integrations';
import { SelectField } from '../components/TaskEditor';
import { formatDuration } from '../lib/dates';
import { clearAllTasks, clearHistory, commit, createCategory, resetDemoData, state, toast, updateSettings } from '../lib/store';
import type { CategoryColor, ThemePref } from '../lib/types';
import { Icon, type IconName } from '../ui/icons';
import { fabPosition, setFabPosition } from '../lib/mobile';
import { Button, CATEGORY_DOT, Card, ConfirmDialog, IconButton, PageHeader, Segmented, Switch } from '../ui/primitives';

const SECTIONS = [
  { id: 'appearance', label: 'Appearance' },
  { id: 'notifications', label: 'Notifications' },
  { id: 'planning', label: 'Planning' },
  { id: 'categories', label: 'Categories' },
  { id: 'integrations', label: 'Integrations' },
  { id: 'data', label: 'Data' },
];

const THEMES: { value: ThemePref; label: string; icon: IconName }[] = [
  { value: 'light', label: 'Light', icon: 'sun' },
  { value: 'dark', label: 'Dark', icon: 'moon' },
  { value: 'system', label: 'System', icon: 'monitor' },
];

const COLORS: CategoryColor[] = ['blue', 'violet', 'teal', 'pink', 'amber', 'gray'];

function Section({ id, title, description, children }: { id: string; title: string; description: string; children: preact.ComponentChildren }) {
  return (
    <Card class="scroll-mt-20">
      <div id={id} class="scroll-mt-20 border-b border-divider px-5 py-4">
        <h2 class="text-base font-semibold tracking-tight">{title}</h2>
        <p class="mt-0.5 text-sm text-secondary">{description}</p>
      </div>
      <div class="px-5 py-4">{children}</div>
    </Card>
  );
}

export function Settings() {
  const s = state.value;
  const [confirm, setConfirm] = useState<'reset' | 'clear' | 'history' | null>(null);
  const [newCat, setNewCat] = useState('');
  const perm = typeof Notification === 'undefined' ? 'unsupported' : Notification.permission;

  const enableBrowser = async (on: boolean) => {
    if (!on) return updateSettings({ notify: { ...s.settings.notify, browser: false } });
    if (perm === 'unsupported') return toast('This browser does not support notifications.', { kind: 'error' });
    const result = await Notification.requestPermission();
    if (result === 'granted') {
      updateSettings({ notify: { ...s.settings.notify, browser: true } });
      toast('Browser notifications are on.');
    } else toast('Notifications are blocked. Allow them in your browser’s site settings, then try again.', { kind: 'error' });
  };

  const exportData = () => {
    const blob = new Blob([JSON.stringify(state.value, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `task-manager-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  return (
    <div>
      <PageHeader title="Settings" description="Personalise how Task Manager looks and behaves." />
      <div class="grid gap-8 lg:grid-cols-[180px_minmax(0,1fr)]">
        <nav aria-label="Settings sections" class="hidden lg:block">
          <ul class="sticky top-20 space-y-0.5">
            {SECTIONS.map((x) => (
              <li key={x.id}>
                <a href={`#${x.id}`} class="block rounded-sm px-2.5 py-1.5 text-sm text-secondary hover:bg-hover hover:text-ink">
                  {x.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <div class="space-y-6">
          <Section id="appearance" title="Appearance" description="Choose a theme. System follows your device setting.">
            <div role="radiogroup" aria-label="Theme" class="grid grid-cols-3 gap-3">
              {THEMES.map((t) => {
                const on = s.settings.theme === t.value;
                return (
                  // biome-ignore lint/a11y/useSemanticElements: theme picker cards implement the ARIA radio pattern.
                  <button
                    key={t.value}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => updateSettings({ theme: t.value })}
                    class={`flex flex-col items-center gap-2 rounded-md border px-3 py-4 text-sm font-medium transition-colors ${on ? 'border-ink bg-panel' : 'border-divider text-secondary hover:bg-hover hover:text-ink'}`}
                  >
                    <Icon name={t.icon} size={18} />
                    {t.label}
                  </button>
                );
              })}
            </div>
            <div class="mt-4 border-t border-divider">
              <SelectField
                label="Week starts on"
                value={String(s.settings.weekStart)}
                onChange={(v) => updateSettings({ weekStart: Number(v) as 0 | 1 })}
                options={[
                  { value: '1', label: 'Monday' },
                  { value: '0', label: 'Sunday' },
                ]}
              />
            </div>
            {/* Phones only: the draggable + on Home can also be moved here, without dragging. Saved on this device. */}
            <div class="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-divider pt-4 sm:hidden">
              <div>
                <p class="text-sm font-medium">Add button side</p>
                <p class="text-[13px] text-secondary">Where Home’s + button sits on this device.</p>
              </div>
              <Segmented
                label="Add button side"
                value={fabPosition.value.side}
                onChange={(side) => setFabPosition({ ...fabPosition.value, side })}
                options={[
                  { value: 'left', label: 'Left' },
                  { value: 'right', label: 'Right' },
                ]}
              />
            </div>
          </Section>

          <Section id="notifications" title="Notifications" description="Decide what deserves your attention.">
            <div class="divide-y divide-divider">
              <Switch label="Reminders" description="Notify before a task’s start time." checked={s.settings.notify.reminders} onChange={(v) => updateSettings({ notify: { ...s.settings.notify, reminders: v } })} />
              <Switch label="Overdue alerts" description="Notify once when a task passes its due date." checked={s.settings.notify.overdue} onChange={(v) => updateSettings({ notify: { ...s.settings.notify, overdue: v } })} />
              <Switch label="Unblocked tasks" description="Notify when all of a task’s dependencies are done." checked={s.settings.notify.unblocked} onChange={(v) => updateSettings({ notify: { ...s.settings.notify, unblocked: v } })} />
              <Switch
                label="Browser notifications"
                description={perm === 'denied' ? 'Blocked by your browser. Allow notifications in site settings first.' : 'Show system notifications while Task Manager is open.'}
                checked={s.settings.notify.browser && perm === 'granted'}
                onChange={enableBrowser}
              />
            </div>
            <div class="mt-2 border-t border-divider pt-4">
              <SelectField
                label="Default reminder"
                value={String(s.settings.defaultReminder)}
                hint="Applied to new tasks that have a start time."
                onChange={(v) => updateSettings({ defaultReminder: Number(v) })}
                options={[0, 5, 10, 15, 30, 60, 120].map((m) => ({ value: String(m), label: m === 0 ? 'At start time' : `${formatDuration(m)} before` }))}
              />
            </div>
          </Section>

          <Section id="planning" title="Planning" description="Used by Plan My Day to size your daily plan.">
            <SelectField
              label="Daily capacity"
              value={String(s.settings.dailyCapacityMin)}
              onChange={(v) => updateSettings({ dailyCapacityMin: Number(v) })}
              options={[120, 180, 240, 300, 360, 420, 480, 600].map((m) => ({ value: String(m), label: formatDuration(m) }))}
            />
          </Section>

          <Section id="categories" title="Categories" description="Tasks without a category show as Uncategorised.">
            <ul class="divide-y divide-divider">
              {s.categories.map((c) => (
                <li key={c.id} class="flex items-center gap-3 py-2">
                  <div class="flex gap-1" role="radiogroup" aria-label={`Colour for ${c.name}`}>
                    {COLORS.map((col) => (
                      // biome-ignore lint/a11y/useSemanticElements: colour swatches implement the ARIA radio pattern.
                      <button
                        key={col}
                        type="button"
                        role="radio"
                        aria-checked={c.color === col}
                        aria-label={col}
                        onClick={() =>
                          commit(null, (d) => {
                            const x = d.categories.find((y) => y.id === c.id);
                            if (x) x.color = col;
                          })
                        }
                        class={`size-4 rounded-full ${CATEGORY_DOT[col]} ${c.color === col ? 'ring-2 ring-ink ring-offset-2 ring-offset-surface' : 'opacity-50 hover:opacity-100'}`}
                      />
                    ))}
                  </div>
                  <input
                    class="field h-8 flex-1"
                    aria-label={`Name of ${c.name}`}
                    value={c.name}
                    onChange={(e) => {
                      const name = e.currentTarget.value.trim();
                      if (!name) return;
                      commit(null, (d) => {
                        const x = d.categories.find((y) => y.id === c.id);
                        if (x) x.name = name;
                      });
                    }}
                  />
                  <IconButton
                    icon="trash"
                    size="sm"
                    label={`Delete category ${c.name}`}
                    onClick={() =>
                      commit(`Deleted category “${c.name}”`, (d) => {
                        d.categories = d.categories.filter((y) => y.id !== c.id);
                        for (const t of d.tasks) if (t.categoryId === c.id) t.categoryId = null;
                      })
                    }
                  />
                </li>
              ))}
            </ul>
            <form
              class="mt-3 flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (!newCat.trim()) return;
                createCategory(newCat);
                toast(`Added category “${newCat.trim()}”`);
                setNewCat('');
              }}
            >
              <input class="field" aria-label="New category name" placeholder="New category…" value={newCat} onInput={(e) => setNewCat(e.currentTarget.value)} />
              <Button type="submit" icon="plus">
                Add
              </Button>
            </form>
          </Section>

          <Section id="integrations" title="Integrations" description="Connect Gmail or Outlook to bring email into your Inbox.">
            <IntegrationsSection />
          </Section>

          <Section id="data" title="Data" description="Your tasks are saved to your account and sync across your devices.">
            <div class="flex flex-wrap gap-2">
              <Button icon="download" onClick={exportData}>
                Export JSON
              </Button>
              <Button icon="refresh" onClick={() => setConfirm('reset')}>
                Load Sample Data
              </Button>
              <Button variant="danger" icon="trash" onClick={() => setConfirm('history')}>
                Clear History
              </Button>
              <Button variant="danger" icon="trash" onClick={() => setConfirm('clear')}>
                Delete All Tasks
              </Button>
            </div>
          </Section>
        </div>
      </div>
      <ConfirmDialog
        open={confirm === 'reset'}
        title="Load sample data?"
        body="All tasks and notifications are replaced with example tasks and team members, to try the app out. Connected mailboxes are not affected. You can undo right after."
        confirmLabel="Load Sample Data"
        onConfirm={resetDemoData}
        onClose={() => setConfirm(null)}
      />
      <ConfirmDialog
        open={confirm === 'history'}
        title="Clear task history?"
        body="Insights starts over: reschedules, reopens, recurring-task consistency and the streak history are deleted from your account on every device. Your tasks are not affected. This can’t be undone."
        confirmLabel="Clear History"
        onConfirm={() => {
          clearHistory()
            .then((n) => toast(n ? `History cleared (${n.toLocaleString()} record${n === 1 ? '' : 's'})` : 'History was already empty'))
            .catch((err: unknown) => toast(err instanceof Error ? err.message : 'Could not clear history. Try again.', { kind: 'error' }));
        }}
        onClose={() => setConfirm(null)}
      />
      <ConfirmDialog
        open={confirm === 'clear'}
        title="Delete all tasks?"
        body="Every task and notification is removed. Connected mailboxes are not affected. You can undo right after."
        confirmLabel="Delete Everything"
        onConfirm={clearAllTasks}
        onClose={() => setConfirm(null)}
      />
    </div>
  );
}
