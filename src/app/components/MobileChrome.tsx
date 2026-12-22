import { computed } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import { counts as inboxCounts } from '../lib/inbox';
import { openSheets, textFieldFocused } from '../lib/mobile';
import { editor, openQuickAdd, paletteOpen, planOpen, quickAddOpen, shortcutsOpen } from '../lib/ui-state';
import { Icon, type IconName } from '../ui/icons';
import type { PageKey } from './Shell';

/* ---------------- Shared policy ---------------- */

// Calendar and Tasks use inline bars; Home places Add Task in Quick Actions.
export const MOBILE_ACTION: Record<PageKey, 'inline' | 'none'> = {
  home: 'none',
  calendar: 'inline',
  tasks: 'inline',
  inbox: 'none',
  insights: 'none',
  settings: 'none',
  profile: 'none',
  trash: 'none',
};

/**
 * Inline pages that render their own MobileActionBar because its left side or target depends on page state
 * (Calendar: Unscheduled count, the selected date, and no bar in Day view; Tasks: the Completed toggle, the Kanban
 * column, and the bulk bar while selecting). The shell renders a plain one otherwise.
 */
export const PAGE_OWNS_ACTION_BAR: ReadonlySet<PageKey> = new Set(['calendar', 'tasks']);

export const PAGE_TITLE: Record<PageKey, string> = {
  home: 'Home',
  inbox: 'Inbox',
  calendar: 'Calendar',
  tasks: 'Tasks',
  insights: 'Insights',
  settings: 'Settings',
  profile: 'Profile',
  trash: 'Trash',
};

export const MOBILE_TABS: { key: PageKey; label: string; href: string; icon: IconName }[] = [
  { key: 'home', label: 'Home', href: '/app', icon: 'home' },
  { key: 'inbox', label: 'Inbox', href: '/app/inbox', icon: 'inbox' },
  { key: 'calendar', label: 'Calendar', href: '/app/calendar', icon: 'calendar' },
  { key: 'tasks', label: 'Tasks', href: '/app/tasks', icon: 'tasks' },
  { key: 'insights', label: 'Insights', href: '/app/insights', icon: 'insights' },
];

/** Inline actions step aside while a sheet, dialog, form or the soft keyboard is up. */
export const mobileActionsHidden = computed(
  () => openSheets.value > 0 || textFieldFocused.value || quickAddOpen.value || editor.value != null || paletteOpen.value || planOpen.value || shortcutsOpen.value,
);

/** Height of the bottom tab bar, not counting the safe-area inset under it. */
export const TAB_BAR_H = 64;

/* ---------------- Bottom tabs ---------------- */

export function MobileTabBar({ page }: { page: PageKey }) {
  const inboxNew = inboxCounts.value.new;
  return (
    <nav
      aria-label="Main"
      data-tabbar
      class={`fixed inset-x-0 bottom-0 z-40 border-t border-divider bg-panel/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md sm:hidden ${textFieldFocused.value ? 'hidden' : ''}`}
    >
      <ul class="mx-auto grid max-w-[640px] grid-cols-5" style={{ height: `${TAB_BAR_H}px` }}>
        {MOBILE_TABS.map((t) => {
          const active = page === t.key;
          return (
            <li key={t.key} class="min-w-0">
              <a
                href={t.href}
                aria-current={active ? 'page' : undefined}
                class={`group flex h-full flex-col items-center justify-center gap-1 text-[12px] font-semibold transition-colors ${active ? 'text-accent' : 'text-secondary hover:text-ink'}`}
              >
                <span class={`relative inline-flex h-8 w-12 items-center justify-center rounded-full transition-colors ${active ? 'bg-accent-soft' : ''}`}>
                  <Icon name={t.icon} size={22} />
                  {t.key === 'inbox' && inboxNew > 0 && (
                    <span class="absolute top-0 right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-semibold text-white tabular-nums">
                      {inboxNew > 99 ? '99+' : inboxNew}
                      <span class="sr-only"> new</span>
                    </span>
                  )}
                </span>
                <span class="max-w-full truncate px-0.5">{t.label}</span>
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/* ---------------- Inline Add task (Month, Week, List, Kanban) ---------------- */

/** The rectangular mint button shared by the calendar and task views: about 174 × 44 at 390px wide. */
export const MOBILE_ADD_BUTTON =
  'inline-flex h-11 min-w-[174px] shrink-0 items-center justify-center gap-2 rounded-[12px] bg-brand px-5 text-[15px] max-[359px]:min-w-0 max-[359px]:px-4 font-semibold text-on-inverse transition-[background-color,transform] duration-150 hover:bg-brand-hover active:scale-[0.98] active:bg-brand-hover';

export function MobileAddTaskButton({ onClick, label = 'Add task' }: { onClick?: () => void; label?: string }) {
  return (
    <button type="button" class={MOBILE_ADD_BUTTON} onClick={onClick ?? (() => openQuickAdd())}>
      <Icon name="plus" size={18} />
      {label}
    </button>
  );
}

/** The action row that sits right above the tabs: optional content on the left, the Add task button on the right. */
export function MobileActionBar({ start, onAdd }: { start?: ComponentChildren; onAdd?: () => void }) {
  if (mobileActionsHidden.value) return null;
  return (
    <div
      data-mobile-actions
      class="fixed inset-x-0 z-30 flex items-center justify-between gap-3 bg-surface/95 px-[18px] py-2 backdrop-blur-md sm:hidden"
      style={{ bottom: `calc(${TAB_BAR_H}px + env(safe-area-inset-bottom))` }}
    >
      <div class="min-w-0 flex-1">{start}</div>
      <MobileAddTaskButton onClick={onAdd} />
    </div>
  );
}
