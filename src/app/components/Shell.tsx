import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { timeAgo } from '../lib/dates';
import {
  checkReminders,
  clearNotifications,
  loadError,
  markAllRead,
  markNotificationRead,
  signOut,
  state,
  toast,
  undo,
  unreadCount,
  syncStatus,
  updateSettings,
} from '../lib/store';
import type { AppNotification } from '../lib/types';
import { editor, mobileNavOpen, openQuickAdd, openTask, paletteOpen, planOpen, quickAddOpen, shortcutsOpen } from '../lib/ui-state';
import { Icon, type IconName } from '../ui/icons';
import { Button, CATEGORY_DOT, IconButton, initials, Kbd, MenuItem, MenuSeparator, Popover } from '../ui/primitives';
import { counts as inboxCounts, loadBadge } from '../lib/inbox';
import { CommandPalette } from './CommandPalette';
import { PlanDialog, ShortcutsDialog, Toaster } from './Overlays';
import { QuickAdd } from './QuickAdd';
import { TaskEditor } from './TaskEditor';

export type PageKey = 'home' | 'inbox' | 'calendar' | 'tasks' | 'insights' | 'settings' | 'profile' | 'trash';

const NAV: { key: PageKey; label: string; href: string; icon: IconName }[] = [
  { key: 'home', label: 'Home', href: '/app', icon: 'home' },
  { key: 'inbox', label: 'Inbox', href: '/app/inbox', icon: 'inbox' },
  { key: 'calendar', label: 'Calendar', href: '/app/calendar', icon: 'calendar' },
  { key: 'tasks', label: 'Tasks', href: '/app/tasks', icon: 'tasks' },
  { key: 'insights', label: 'Insights', href: '/app/insights', icon: 'insights' },
];

function isTyping(e: KeyboardEvent): boolean {
  const el = e.target as HTMLElement | null;
  if (!el) return false;
  return el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName);
}

function anyOverlayOpen() {
  return paletteOpen.value || quickAddOpen.value || editor.value != null || shortcutsOpen.value || planOpen.value || !!document.querySelector('dialog[open]');
}

export function Shell({ page, children }: { page: PageKey; children: ComponentChildren }) {
  const collapsed = state.value.settings.sidebarCollapsed;
  const gPressed = useRef(0);

  // Deep link: /app/tasks?task=ID opens the editor.
  useEffect(() => {
    const id = new URL(window.location.href).searchParams.get('task');
    if (id) openTask(id);
    if (loadError.value) toast(loadError.value, { kind: 'error' });
  }, []);

  // Inbox badge count (counts-only, cached for 2 minutes). The Inbox page loads its own list.
  useEffect(() => {
    if (page !== 'inbox') void loadBadge();
  }, []);

  // Reminders tick.
  useEffect(() => {
    checkReminders();
    const t = setInterval(() => checkReminders(), 30_000);
    return () => clearInterval(t);
  }, []);

  // Global keyboard shortcuts.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        paletteOpen.value = !paletteOpen.value;
        return;
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === 'a' && !isTyping(e) && !anyOverlayOpen()) {
        e.preventDefault();
        openQuickAdd();
        return;
      }
      if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey && !isTyping(e)) {
        e.preventDefault();
        undo();
        return;
      }
      if (mod || e.altKey || isTyping(e) || anyOverlayOpen()) return;
      const k = e.key;
      if (Date.now() - gPressed.current < 1200) {
        gPressed.current = 0;
        const dest: Record<string, string> = { h: '/app', i: '/app/inbox', c: '/app/calendar', t: '/app/tasks', n: '/app/insights', s: '/app/settings' };
        const path = dest[k.toLowerCase()];
        if (path) {
          e.preventDefault();
          window.location.href = path;
        }
        return;
      }
      switch (k) {
        case 'g':
          gPressed.current = Date.now();
          break;
        case 'c':
        case 'q':
          e.preventDefault();
          openQuickAdd();
          break;
        case 'n':
          e.preventDefault();
          openQuickAdd();
          break;
        case 'p':
          e.preventDefault();
          planOpen.value = true;
          break;
        case '/':
          e.preventDefault();
          paletteOpen.value = true;
          break;
        case '?':
          e.preventDefault();
          shortcutsOpen.value = true;
          break;
        case '[':
          e.preventDefault();
          updateSettings({ sidebarCollapsed: !state.value.settings.sidebarCollapsed });
          break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div class="flex min-h-dvh bg-surface">
      <a href="#main" class="sr-only z-[70] rounded-sm bg-inverse px-3 py-2 text-on-inverse focus:not-sr-only focus:fixed focus:top-2 focus:left-2">
        Skip to content
      </a>
      {/* Desktop sidebar */}
      <aside
        class={`sticky top-0 hidden h-dvh shrink-0 flex-col border-r border-divider bg-panel transition-[width] duration-200 lg:flex ${collapsed ? 'w-[76px]' : 'w-[224px]'}`}
        aria-label="Sidebar"
      >
        <SidebarContent page={page} collapsed={collapsed} />
      </aside>
      {/* Mobile drawer */}
      <MobileDrawer page={page} />

      <div class="flex min-w-0 flex-1 flex-col">
        <Topbar />
        <main id="main" tabIndex={-1} class="min-w-0 flex-1 px-4 pt-2 pb-24 focus:outline-none sm:px-6 sm:pb-10 lg:px-10">
          <div class="mx-auto w-full max-w-[1320px]">{children}</div>
        </main>
      </div>

      <button
        type="button"
        aria-label="Add task"
        title="Add task"
        onClick={() => openQuickAdd()}
        class="fixed right-5 bottom-[max(1.25rem,env(safe-area-inset-bottom))] z-40 inline-flex size-14 items-center justify-center rounded-full bg-brand text-white shadow-float transition-[background-color,transform] duration-150 hover:bg-brand-hover active:scale-95 active:bg-brand-hover sm:hidden"
      >
        <Icon name="plus" size={24} />
      </button>

      <TaskEditor />
      <QuickAdd />
      <CommandPalette />
      <ShortcutsDialog />
      <PlanDialog />
      <Toaster />
    </div>
  );
}

function SidebarContent({ page, collapsed, onNavigate }: { page: PageKey; collapsed: boolean; onNavigate?: () => void }) {
  const s = state.value;
  const openTasks = s.tasks.filter((t) => t.deletedAt == null && t.status !== 'done');
  const counts: Partial<Record<PageKey, number>> = { inbox: inboxCounts.value.new };
  const linkCls = (active: boolean) =>
    `group flex h-11 items-center gap-3 rounded-sm px-3 text-sm transition-colors ${
      active ? 'bg-accent-soft font-medium text-accent' : 'text-secondary hover:bg-hover hover:text-ink'
    } ${collapsed ? 'justify-center px-0' : ''}`;
  return (
    <div class="flex h-full flex-col">
      <div class={`flex h-[74px] shrink-0 items-center ${collapsed ? 'justify-center' : 'px-5'}`}>
        <a href="/app" class="flex items-center gap-3 text-xl font-bold tracking-[-0.03em]" aria-label="Task Manager home" onClick={onNavigate}>
          <Logo size={34} />
          {!collapsed && <span>Task Manager</span>}
        </a>
      </div>
      <nav aria-label="Main" class={`mt-2 flex-1 overflow-y-auto ${collapsed ? 'px-3' : 'px-4'}`}>
        <ul class="space-y-1">
          {NAV.map((n) => {
            const count = counts[n.key] ?? 0;
            return (
              <li key={n.key}>
                <a href={n.href} class={linkCls(page === n.key)} aria-current={page === n.key ? 'page' : undefined} title={collapsed ? n.label : undefined} onClick={onNavigate}>
                  <Icon name={n.icon} size={20} />
                  <span class={collapsed ? 'sr-only' : 'flex-1'}>{n.label}</span>
                  {count > 0 && (
                    <span class={collapsed ? 'sr-only' : 'inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-hover px-1.5 text-xs font-semibold tabular-nums text-secondary'}>
                      {count}
                    </span>
                  )}
                </a>
              </li>
            );
          })}
        </ul>
        {!collapsed && (
          <div class="mt-7">
            <p class="px-3 pb-2 text-[11px] font-semibold tracking-[0.12em] text-secondary">Categories</p>
            <ul class="space-y-0.5">
              {s.categories.map((c) => {
                const n = openTasks.filter((t) => t.categoryId === c.id).length;
                return (
                  <li key={c.id}>
                    <a href={`/app/tasks?category=${c.id}`} class={`${linkCls(false)} h-10`} onClick={onNavigate}>
                      <span class={`mx-1 size-2.5 rounded-full ${CATEGORY_DOT[c.color]}`} aria-hidden="true" />
                      <span class="flex-1 truncate">{c.name}</span>
                      {n > 0 && <span class="text-xs tabular-nums text-mute">{n}</span>}
                    </a>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </nav>
      <div class={`space-y-1 border-t border-divider py-3 ${collapsed ? 'px-3' : 'px-4'}`}>
        <a href="/app/trash" class={linkCls(page === 'trash')} aria-current={page === 'trash' ? 'page' : undefined} title={collapsed ? 'Trash' : undefined} onClick={onNavigate}>
          <Icon name="trash" size={19} />
          <span class={collapsed ? 'sr-only' : ''}>Trash</span>
        </a>
        <a href="/app/settings" class={linkCls(page === 'settings')} aria-current={page === 'settings' ? 'page' : undefined} title={collapsed ? 'Settings' : undefined} onClick={onNavigate}>
          <Icon name="settings" size={19} />
          <span class={collapsed ? 'sr-only' : ''}>Settings</span>
        </a>
        {!onNavigate && (
          <button
            type="button"
            class={`${linkCls(false)} w-full`}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            title={collapsed ? 'Expand sidebar ( [ )' : 'Collapse sidebar ( [ )'}
            onClick={() => updateSettings({ sidebarCollapsed: !collapsed })}
          >
            <Icon name="sidebar" size={19} />
            {!collapsed && <span class="flex-1 text-left">Collapse</span>}
            {!collapsed && <Kbd>[</Kbd>}
          </button>
        )}
      </div>
    </div>
  );
}

export function Logo({ size = 22 }: { size?: number }) {
  return <img src="/logo.svg" width={size} height={size} alt="" class="shrink-0" />;
}

function MobileDrawer({ page }: { page: PageKey }) {
  const ref = useRef<HTMLDialogElement>(null);
  const open = mobileNavOpen.value;
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: backdrop click only; Escape is handled by the native dialog cancel event.
    <dialog
      ref={ref}
      aria-label="Navigation"
      class="m-0 h-dvh max-h-none w-[280px] max-w-[85vw] border-r border-divider bg-panel p-0 open:animate-fade-in lg:hidden"
      onCancel={(e) => {
        e.preventDefault();
        mobileNavOpen.value = false;
      }}
      onClick={(e) => {
        if (e.target === ref.current) mobileNavOpen.value = false;
      }}
    >
      <div class="relative h-full">
        <IconButton icon="x" label="Close navigation" class="absolute top-2.5 right-2" onClick={() => (mobileNavOpen.value = false)} />
        <SidebarContent page={page} collapsed={false} onNavigate={() => (mobileNavOpen.value = false)} />
      </div>
    </dialog>
  );
}

function Topbar() {
  const s = state.value;
  const me = s.members.find((m) => m.id === 'me');
  return (
    <header class="sticky top-0 z-30 flex h-[74px] items-center gap-2 border-b border-divider bg-surface/95 px-4 backdrop-blur-md sm:gap-3 sm:px-6 lg:px-10">
      <IconButton icon="menu" label="Open navigation" class="shrink-0 lg:hidden" onClick={() => (mobileNavOpen.value = true)} />
      <button
        type="button"
        onClick={() => (paletteOpen.value = true)}
        class="flex h-11 min-w-0 flex-1 items-center gap-3 rounded-sm border border-divider bg-elevated px-4 text-sm text-mute transition-colors hover:border-[color-mix(in_oklab,var(--divider),var(--ink)_25%)] sm:max-w-xl"
        aria-label="Search tasks and commands"
      >
        <Icon name="search" size={18} />
        <span class="flex-1 truncate text-left">Search tasks, categories, commands…</span>
        <span class="hidden items-center gap-0.5 sm:flex">
          <Kbd>Ctrl</Kbd>
          <Kbd>K</Kbd>
        </span>
      </button>
      <div class="ml-auto flex shrink-0 items-center gap-1 sm:gap-3">
        <Button variant="secondary" icon="plus" onClick={() => openQuickAdd()} class="h-10 rounded-sm px-4 text-sm font-semibold max-sm:hidden" aria-label="Add task">
          Add task
        </Button>
        <SyncBadge />
        <NotificationsMenu />
        <Popover
          label="Account"
          width={240}
          trigger={(p) => (
            <button
              type="button"
              aria-label="Account menu"
              class="inline-flex size-[42px] items-center justify-center rounded-full bg-accent-soft text-sm font-semibold text-accent transition-colors hover:bg-hover"
              {...p}
            >
              {initials(me?.name ?? s.profile.name)}
            </button>
          )}
        >
          {(close) => (
            <>
              <div class="px-2 py-2">
                <p class="truncate text-sm font-medium">{s.profile.name}</p>
                <p class="truncate text-xs text-secondary">{s.profile.email}</p>
                <p class="mt-1 text-xs text-mute" aria-live="polite">
                  {SYNC_LABEL[syncStatus.value]}
                </p>
              </div>
              <MenuSeparator />
              <MenuItem icon="user" onSelect={() => { close(); window.location.href = '/app/profile'; }}>
                Profile
              </MenuItem>
              <MenuItem icon="settings" onSelect={() => { close(); window.location.href = '/app/settings'; }}>
                Settings
              </MenuItem>
              <MenuItem icon="keyboard" onSelect={() => { close(); shortcutsOpen.value = true; }} hint={<Kbd>?</Kbd>}>
                Shortcuts
              </MenuItem>
              <MenuSeparator />
              <MenuItem icon="logout" onSelect={() => signOut()}>
                Log Out
              </MenuItem>
            </>
          )}
        </Popover>
      </div>
    </header>
  );
}

const SYNC_LABEL = {
  saved: 'All changes saved',
  saving: 'Saving…',
  offline: 'Offline. Changes will sync when you reconnect.',
  error: 'Some changes aren’t saved yet.',
} as const;

/** Only shown when changes can't reach the server, so the user knows their work is local for now. */
function SyncBadge() {
  const status = syncStatus.value;
  if (status !== 'offline' && status !== 'error') return null;
  return (
    <span role="status" title={SYNC_LABEL[status]} class="inline-flex h-8 items-center gap-1.5 rounded-full border border-warning/40 px-3 text-xs font-medium text-warning">
      <Icon name="alert" size={13} />
      <span class="hidden sm:inline">{status === 'offline' ? 'Offline' : 'Not saved'}</span>
    </span>
  );
}

const NOTE_ICON: Record<AppNotification['kind'], IconName> = {
  reminder: 'clock',
  overdue: 'alert',
  unblocked: 'link',
  assigned: 'user',
  system: 'sparkles',
};

function NotificationsMenu() {
  const notes = state.value.notifications;
  const unread = unreadCount.value;
  return (
    <Popover
      label="Notifications"
      width={360}
      trigger={(p) => (
        <button type="button" aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`} class="relative inline-flex size-12 items-center justify-center rounded-[14px] text-secondary hover:bg-hover hover:text-ink" {...p}>
          <Icon name="bell" size={21} />
          {unread > 0 && (
            <span class="absolute top-2 right-2 flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-semibold text-white tabular-nums" aria-hidden="true">
              {unread > 9 ? '9+' : unread}
            </span>
          )}
        </button>
      )}
    >
      {(close) => (
        <div>
          <div class="flex items-center justify-between px-2 py-1.5">
            <p class="text-sm font-semibold">Notifications</p>
            <div class="flex gap-1">
              {unread > 0 && (
                <button type="button" class="rounded-sm px-1.5 py-0.5 text-xs text-secondary hover:bg-hover hover:text-ink" onClick={() => markAllRead()}>
                  Mark all read
                </button>
              )}
              {notes.length > 0 && (
                <button type="button" class="rounded-sm px-1.5 py-0.5 text-xs text-secondary hover:bg-hover hover:text-ink" onClick={() => clearNotifications()}>
                  Clear
                </button>
              )}
            </div>
          </div>
          {notes.length === 0 ? (
            <div class="px-2 py-8 text-center">
              <p class="text-sm font-medium">You’re all caught up</p>
              <p class="mt-1 text-xs text-secondary">Reminders and overdue alerts show up here.</p>
            </div>
          ) : (
            <ul class="max-h-96 overflow-y-auto">
              {notes.slice(0, 30).map((n) => (
                <li key={n.id}>
                  <button
                    type="button"
                    role="menuitem"
                    class="flex w-full items-start gap-2.5 rounded-sm px-2 py-2 text-left hover:bg-hover focus-visible:bg-hover focus-visible:outline-none"
                    onClick={() => {
                      markNotificationRead(n.id);
                      close();
                      if (n.taskId) openTask(n.taskId);
                    }}
                  >
                    <span class={`mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-full ${n.kind === 'overdue' ? 'bg-danger-soft text-danger' : 'bg-hover text-secondary'}`}>
                      <Icon name={NOTE_ICON[n.kind]} size={13} />
                    </span>
                    <span class="min-w-0 flex-1">
                      <span class={`block truncate text-sm ${n.readAt ? 'text-secondary' : 'font-medium'}`}>{n.title}</span>
                      <span class="block text-xs text-secondary">{n.body}</span>
                      <span class="mt-0.5 block text-[11px] text-mute">{timeAgo(n.createdAt)}</span>
                    </span>
                    {!n.readAt && (
                      <>
                        <span class="mt-2 size-2 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                        <span class="sr-only">Unread</span>
                      </>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Popover>
  );
}
