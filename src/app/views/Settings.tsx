import { useEffect, useRef, useState } from 'preact/hooks';
import { IntegrationsSection } from '../components/Integrations';
import { SettingsChoice } from '../components/MobileChoice';
import { formatDuration } from '../lib/dates';
import { clearAllTasks, clearHistory, commit, createCategory, resetDemoData, state, syncStatus, toast, updateSettings } from '../lib/store';
import type { CategoryColor, ThemePref } from '../lib/types';
import { Icon, type IconName } from '../ui/icons';
import { Button, CATEGORY_DOT, Card, ConfirmDialog, Dialog, IconButton, MenuItem, PageHeader, Popover, Segmented, Switch } from '../ui/primitives';

const SECTIONS = [
  { id: 'appearance', label: 'Appearance', icon: 'sun', directoryIcon: 'palette', description: 'Theme and display settings' },
  { id: 'notifications', label: 'Notifications', icon: 'bell', description: 'Task alerts and reminders' },
  { id: 'planning', label: 'Planning', icon: 'calendar', description: 'Daily capacity and schedule' },
  { id: 'categories', label: 'Categories', icon: 'tag', description: 'Manage task categories' },
  { id: 'integrations', label: 'Integrations', icon: 'plug', description: 'Connect Gmail, Outlook and calendars' },
  { id: 'data', label: 'Data Management', icon: 'archive', directoryIcon: 'database', description: 'Export, sample data and cleanup' },
] as const;
const SECTION_GROUPS = [['Preferences', SECTIONS.slice(0, 4)], ['Account', SECTIONS.slice(4)]] as const;
const SETTINGS_DESCRIPTION = 'Manage your preferences, integrations and data.';

function SettingsDirectory() {
  return (
    <div class="space-y-6 md:hidden">
      {SECTION_GROUPS.map(([group, items]) => (
        <div key={group}>
          <h2 class="mb-2 px-1 text-lg font-semibold tracking-tight text-accent">{group}</h2>
          <ul role="list" class="divide-y divide-divider rounded-2xl border border-divider bg-panel px-2">
            {items.map((item) => (
              <li key={item.id}>
                <a
                  href={`#${item.id}`}
                  aria-labelledby={`directory-${item.id}-label`}
                  aria-describedby={`directory-${item.id}-description`}
                  class="flex min-h-[72px] items-center gap-3 rounded-lg px-2 py-2.5 hover:bg-hover sm:gap-5"
                >
                  <Icon name={'directoryIcon' in item ? item.directoryIcon : item.icon} size={28} class="text-accent" />
                  <span class="min-w-0 flex-1">
                    <span id={`directory-${item.id}-label`} class="block font-semibold tracking-tight">{item.label}</span>
                    <span id={`directory-${item.id}-description`} class="mt-0.5 block text-sm leading-snug text-secondary">{item.description}</span>
                  </span>
                  <Icon name="chevronRight" size={18} />
                </a>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

const THEMES: { value: ThemePref; label: string; icon: IconName }[] = [
  { value: 'light', label: 'Light', icon: 'sun' },
  { value: 'dark', label: 'Dark', icon: 'moon' },
  { value: 'system', label: 'System', icon: 'monitor' },
];

const CATEGORY_COLORS = {
  blue: 'Blue',
  violet: 'Violet',
  teal: 'Teal',
  pink: 'Pink',
  amber: 'Amber',
  gray: 'Gray',
} satisfies Record<CategoryColor, string>;
const COLOR_OPTIONS = Object.keys(CATEGORY_COLORS) as CategoryColor[];

function SaveFeedback() {
  const status = syncStatus.value;
  const message = {
    saving: 'Saving changes…',
    saved: 'Saved',
    offline: 'Offline. Changes will sync when you reconnect.',
    error: 'Failed to save changes',
  }[status];
  return (
    <p role="status" class={`mt-3 flex items-center gap-2 border-t border-divider pt-3 text-xs ${status === 'error' || status === 'offline' ? 'text-warning' : 'text-secondary'}`}>
      <Icon name={status === 'saved' ? 'check' : status === 'saving' ? 'refresh' : 'alert'} size={14} />
      {message}
    </p>
  );
}

function Section({ id, title, description, action, children }: { id: string; title: string; description: string; action?: preact.ComponentChildren; children: preact.ComponentChildren }) {
  return (
    <Card class="rounded-[12px]!">
      <div id={id} tabIndex={-1} class="flex scroll-mt-20 flex-wrap items-start justify-between gap-3 border-b border-divider p-5">
        <div class="min-w-0">
          <h2 class="text-base font-semibold tracking-tight">{title}</h2>
          <p class="mt-0.5 text-sm text-secondary">{description}</p>
        </div>
        {action}
      </div>
      <div class="p-5">{children}</div>
    </Card>
  );
}

function CategorySettings() {
  const { categories, tasks } = state.value;
  const [dialog, setDialog] = useState<{ kind: 'add' } | { kind: 'rename' | 'delete'; id: string } | null>(null);
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState('');
  const addButton = useRef<HTMLButtonElement>(null);
  const category = dialog && 'id' in dialog ? categories.find((item) => item.id === dialog.id) : undefined;
  const counts = new Map<string, number>();
  for (const task of tasks) {
    if (task.categoryId != null) counts.set(task.categoryId, (counts.get(task.categoryId) ?? 0) + 1);
  }
  const affected = category ? counts.get(category.id) ?? 0 : 0;
  const taskCount = (count: number) => `${count} ${count === 1 ? 'task' : 'tasks'}`;
  const close = () => setDialog(null);
  const openNameDialog = (id?: string, currentName = '') => {
    setName(currentName);
    setNameError('');
    setDialog(id ? { kind: 'rename', id } : { kind: 'add' });
  };

  return (
    <Section
      id="categories"
      title="Categories"
      description="Tasks without a category appear as Uncategorised."
      action={<Button ref={addButton} variant="primary" size="sm" icon="plus" onClick={() => openNameDialog()}>Add Category</Button>}
    >
      {categories.length ? (
        <ul aria-label="Categories" class="divide-y divide-divider">
          {categories.map((item) => (
            <li key={item.id} class="grid grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-2 py-1.5 sm:gap-3">
              <Popover width={160} align="start" label={`Colour for ${item.name}`} trigger={(props) => (
                <button
                  {...props}
                  type="button"
                  aria-label={`Change colour for ${item.name}, currently ${CATEGORY_COLORS[item.color]}`}
                  class="inline-flex h-10 items-center gap-1 rounded-sm px-1.5 text-secondary hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <span aria-hidden="true" class={`size-4 rounded-sm ${CATEGORY_DOT[item.color]}`} />
                  <Icon name="chevronDown" size={13} />
                </button>
              )}>
                {(closeMenu) => COLOR_OPTIONS.map((color) => (
                  <MenuItem key={color} checked={color === item.color} onSelect={() => {
                    closeMenu();
                    if (color === item.color) return;
                    commit(null, (draft) => {
                      const target = draft.categories.find((entry) => entry.id === item.id);
                      if (target) target.color = color;
                    });
                  }}>
                    <span class="flex items-center gap-2">
                      <span aria-hidden="true" class={`size-3 shrink-0 rounded-full ${CATEGORY_DOT[color]}`} />
                      {CATEGORY_COLORS[color]}
                    </span>
                  </MenuItem>
                ))}
              </Popover>
              <span class="min-w-0 text-sm font-medium wrap-anywhere">{item.name}</span>
              <span class="whitespace-nowrap text-xs text-secondary tabular-nums sm:text-sm">{taskCount(counts.get(item.id) ?? 0)}</span>
              <Popover width={144} label={`Actions for ${item.name}`} trigger={(props) => (
                <IconButton {...props} icon="more" label={`Actions for ${item.name}`} class="focus-visible:outline-2 focus-visible:outline-ring" />
              )}>
                {(closeMenu) => (
                  <>
                    <MenuItem onSelect={() => { closeMenu(); openNameDialog(item.id, item.name); }}>Rename</MenuItem>
                    <MenuItem icon="trash" danger onSelect={() => { closeMenu(); setDialog({ kind: 'delete', id: item.id }); }}>Delete…</MenuItem>
                  </>
                )}
              </Popover>
            </li>
          ))}
        </ul>
      ) : <p class="text-sm text-secondary">No categories yet.</p>}
      <Dialog
        open={dialog?.kind === 'add' || (dialog?.kind === 'rename' && !!category)}
        onClose={close}
        title={dialog?.kind === 'rename' ? 'Rename category' : 'Add category'}
        size="sm"
        footer={
          <>
            <Button onClick={close}>Cancel</Button>
            <Button type="submit" form="category-name-form" variant="primary" disabled={!name.trim()}>{dialog?.kind === 'rename' ? 'Rename' : 'Add Category'}</Button>
          </>
        }
      >
        <form id="category-name-form" class="px-5 py-4" onSubmit={(event) => {
          event.preventDefault();
          const trimmedName = name.trim();
          if (!trimmedName) return;
          if (dialog?.kind === 'rename' && category) {
            commit(null, (draft) => {
              const target = draft.categories.find((entry) => entry.id === category.id);
              if (target) target.name = trimmedName;
            });
          } else if (dialog?.kind === 'add') {
            if (state.value.categories.some((item) => item.name.toLowerCase() === trimmedName.toLowerCase())) {
              setNameError('A category with this name already exists.');
              return;
            }
            createCategory(trimmedName);
            toast(`Added category “${trimmedName}”`);
          }
          close();
        }}>
          <label for="category-name" class="label">Category name</label>
          <input id="category-name" class="field" value={name} required autofocus
            aria-invalid={!!nameError} aria-describedby={nameError ? 'category-name-error' : undefined}
            onInput={(event) => { setName(event.currentTarget.value); setNameError(''); }} />
          {nameError && <p id="category-name-error" role="alert" class="mt-2 text-sm text-danger">{nameError}</p>}
        </form>
      </Dialog>
      <ConfirmDialog
        open={dialog?.kind === 'delete' && !!category}
        title={`Delete “${category?.name ?? ''}”?`}
        body={affected === 0
          ? 'This category has 0 tasks.'
          : `Removing this category will make ${taskCount(affected)} Uncategorised, including any in Trash. Your tasks will be kept.`}
        confirmLabel="Delete Category"
        onClose={close}
        onConfirm={() => {
          if (!category) return;
          commit(`Deleted category “${category.name}”`, (draft) => {
            draft.categories = draft.categories.filter((item) => item.id !== category.id);
            for (const task of draft.tasks) if (task.categoryId === category.id) task.categoryId = null;
          });
          requestAnimationFrame(() => addButton.current?.focus());
        }}
      />
    </Section>
  );
}

export function Settings() {
  const readSection = () => typeof window === 'undefined' ? '' : window.location.hash.slice(1);
  const [hash, setHash] = useState(readSection);
  const navigation = useRef<HTMLElement>(null);
  const focusSection = useRef(false);
  useEffect(() => {
    const sync = () => {
      if (window.location.hash === '#main') return;
      focusSection.current = true;
      setHash(readSection());
    };
    window.addEventListener('hashchange', sync);
    setHash(readSection());
    return () => window.removeEventListener('hashchange', sync);
  }, []);
  const selected = SECTIONS.find((section) => section.id === hash);
  const active = selected?.id ?? 'appearance';
  useEffect(() => {
    if (!focusSection.current) return;
    focusSection.current = false;
    const target = selected
      ? document.getElementById(active)
      : Array.from(navigation.current?.querySelectorAll('a') ?? []).find((link) => link.getClientRects().length);
    target?.focus();
  }, [hash, selected, active]);
  const s = state.value;
  const [confirm, setConfirm] = useState<'reset' | 'clear' | 'history' | null>(null);
  const [permission, setPermission] = useState<NotificationPermission | 'unsupported'>();
  const [requestingPermission, setRequestingPermission] = useState(false);
  useEffect(() => {
    if (active !== 'notifications') return;
    const refresh = () => setPermission(typeof Notification === 'undefined' ? 'unsupported' : Notification.permission);
    refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [active]);

  const setAlert = (key: keyof typeof s.settings.notify, value: boolean) => {
    updateSettings({ notify: { ...state.value.settings.notify, [key]: value } });
  };

  const enableBrowser = async (on: boolean) => {
    if (!on) return setAlert('browser', false);
    if (typeof Notification === 'undefined') return;
    setRequestingPermission(true);
    try {
      const result = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
      setPermission(result);
      if (result === 'granted') setAlert('browser', true);
      if (result === 'denied') toast('Allow notifications in your browser’s site settings, then try again.', { kind: 'error' });
    } catch {
      toast('Could not request browser notification permission.', { kind: 'error' });
    } finally {
      setRequestingPermission(false);
    }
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
    <div class="mx-auto max-w-[960px]">
      <div class={selected ? undefined : 'hidden md:block'}>
        <PageHeader title="Settings" description={SETTINGS_DESCRIPTION} />
      </div>
      {!selected && (
        <header data-settings-directory class="mb-6 pt-1 md:hidden">
          <h1 class="flex items-center gap-3 text-2xl font-semibold tracking-tight">
            <Icon name="settings" size={32} class="text-accent" />
            Settings
          </h1>
          <p class="mt-4 text-base leading-snug text-secondary">{SETTINGS_DESCRIPTION}</p>
        </header>
      )}
      <div class="grid items-start gap-5 md:grid-cols-[190px_minmax(0,1fr)]">
        <nav ref={navigation} aria-label="Settings sections" class={selected ? 'hidden md:block' : ''}>
          {!selected && <SettingsDirectory />}
          <Card class="hidden rounded-[12px]! px-2 py-5 md:block">
            {SECTION_GROUPS.map(([group, items], index) => (
              <div key={group} class={index ? 'mt-4 border-t border-divider pt-4' : ''}>
                <h2 class="mb-2 px-3 text-xs font-semibold uppercase tracking-wide text-secondary">{group}</h2>
                {items.map((item) => (
                  <a key={item.id} href={`#${item.id}`} aria-current={active === item.id ? 'location' : undefined}
                    class={`block rounded-md border-l-[3px] px-3 py-2.5 text-sm ${active === item.id ? 'border-transparent md:border-accent md:bg-accent-soft md:font-semibold md:text-accent' : 'border-transparent text-secondary hover:bg-hover hover:text-ink'}`}>
                    {item.label}
                  </a>
                ))}
              </div>
            ))}
          </Card>
        </nav>
        <div class={selected ? 'min-w-0' : 'hidden min-w-0 md:block'}>
          <a href="#settings" class="mb-3 inline-block text-sm font-medium text-accent md:hidden">&larr; All settings</a>
          {active === 'appearance' && <Section id="appearance" title="Appearance" description="Choose a theme. System follows your device setting.">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <p class="text-sm font-medium">Theme</p>
              <Segmented
                label="Theme"
                value={s.settings.theme}
                options={THEMES}
                onChange={(theme) => updateSettings({ theme })}
              />
            </div>
            <SaveFeedback />
          </Section>}

          {active === 'notifications' && <Section id="notifications" title="Notifications" description="Decide what deserves your attention.">
            <section aria-labelledby="task-alerts-heading">
              <h3 id="task-alerts-heading" class="border-b border-divider pb-2 text-sm font-semibold">Task Alerts</h3>
              <div class="divide-y divide-divider">
                <Switch label="Reminders" description="Notify before a task’s start time." checked={s.settings.notify.reminders} onChange={(v) => setAlert('reminders', v)} />
                <Switch label="Overdue alerts" description="Notify once when a task passes its due date." checked={s.settings.notify.overdue} onChange={(v) => setAlert('overdue', v)} />
                <Switch label="Unblocked tasks" description="Notify when all of a task’s dependencies are done." checked={s.settings.notify.unblocked} onChange={(v) => setAlert('unblocked', v)} />
              </div>
            </section>
            <section aria-labelledby="delivery-preferences-heading" class="mt-2 border-t border-divider pt-3">
              <h3 id="delivery-preferences-heading" class="border-b border-divider pb-2 text-sm font-semibold">Delivery Preferences</h3>
              <Switch
                label="Browser notifications"
                description="Show system notifications while Task Manager is open."
                checked={s.settings.notify.browser && permission === 'granted'}
                disabled={!permission || permission === 'unsupported' || requestingPermission}
                onChange={enableBrowser}
              />
              <p role="status" class="pb-3 text-xs text-secondary">
                {permission && {
                  granted: 'Browser permission granted',
                  denied: 'Browser permission blocked. Allow notifications in site settings.',
                  default: 'Browser permission has yet to be granted.',
                  unsupported: 'Browser notifications are unavailable on this device.',
                }[permission]}
              </p>
            </section>
            <div class="mt-2 border-t border-divider pt-4">
              <SettingsChoice
                label="Default reminder"
                value={String(s.settings.defaultReminder)}
                compact
                disabled={!s.settings.notify.reminders}
                hint={s.settings.notify.reminders ? 'Applied to new tasks that have a start time.' : 'Turn on Reminders under Task Alerts to change the default.'}
                onChange={(v) => updateSettings({ defaultReminder: Number(v) })}
                options={[0, 5, 10, 15, 30, 60, 120].map((m) => ({ value: String(m), label: m === 0 ? 'At start time' : `${formatDuration(m)} before` }))}
              />
            </div>
            <SaveFeedback />
          </Section>}

          {active === 'planning' && <Section id="planning" title="Planning" description="Set preferences for Plan My Day and your calendar.">
            <SettingsChoice
              label="Daily planning capacity"
              hint="Time Plan My Day can allocate to tasks each day."
              compact
              value={String(s.settings.dailyCapacityMin)}
              onChange={(v) => updateSettings({ dailyCapacityMin: Number(v) })}
              options={[120, 180, 240, 300, 360, 420, 480, 600].map((m) => ({ value: String(m), label: formatDuration(m) }))}
            />
            <div class="mt-3 border-t border-divider pt-3">
              <SettingsChoice
                label="Week starts on"
                hint="First day displayed in your calendar."
                compact
                value={String(s.settings.weekStart)}
                onChange={(v) => updateSettings({ weekStart: Number(v) as 0 | 1 })}
                options={[
                  { value: '1', label: 'Monday' },
                  { value: '0', label: 'Sunday' },
                ]}
              />
            </div>
            <SaveFeedback />
          </Section>}

          {active === 'categories' && <CategorySettings />}

          {active === 'integrations' && <Section id="integrations" title="Integrations" description="Connect Gmail or Outlook to bring email into your Inbox.">
            <IntegrationsSection />
          </Section>}

          {active === 'data' && <Section id="data" title="Data Management" description="Your tasks are saved to your account and sync across your devices.">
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
          </Section>}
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
