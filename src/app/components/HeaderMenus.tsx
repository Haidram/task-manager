import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { formatDueShort, timeAgo } from '../lib/dates';
import { groupNotifications, type NotificationGroup, splitByDay, STATUS_LABEL } from '../lib/notification-groups';
import {
  completeTask,
  loadError,
  markAllRead,
  pullInFlight,
  removeNotifications,
  rescheduleTo,
  setNotificationsRead,
  signOut,
  state,
  syncStatus,
  tasksById,
  truncate,
  unreadCount,
} from '../lib/store';
import { MOBILE_QUERY, navigateFromSheet } from '../lib/mobile';
import type { AppNotification } from '../lib/types';
import { openTask, shortcutsOpen } from '../lib/ui-state';
import { Icon, type IconName } from '../ui/icons';
import { buttonClass, initials, Kbd, MenuItem, MenuSeparator, Popover, Skeleton, useMedia } from '../ui/primitives';
import { ReschedulePicker, rescheduleOptions } from './ReschedulePicker';

/** Shared surface for both header popovers: elevated card, hairline border, float shadow. */
const SURFACE = 'rounded-md border border-divider bg-elevated shadow-float';

/* ---------------- Profile ---------------- */

const SYNC: Record<'saved' | 'saving' | 'offline' | 'error', { icon: IconName; text: string; cls: string }> = {
  saved: { icon: 'check', text: 'All changes saved', cls: 'text-accent' },
  saving: { icon: 'refresh', text: 'Saving…', cls: 'text-secondary' },
  offline: { icon: 'alert', text: 'Offline. Changes sync when you reconnect.', cls: 'text-warning' },
  error: { icon: 'alert', text: 'Some changes aren’t saved yet.', cls: 'text-danger' },
};

const MENU_ROW = 'min-h-11 gap-3 px-3 text-[15px]';

export function ProfileMenu() {
  const s = state.value;
  const me = s.members.find((m) => m.id === 'me');
  const name = s.profile.name || me?.name || 'Your account';
  const email = s.profile.email;
  const [signingOut, setSigningOut] = useState(false);
  const sync = SYNC[syncStatus.value];
  const small = useMedia(MOBILE_QUERY);
  const go = (close: () => void, href: string) => {
    close();
    if (small) navigateFromSheet(href);
    else window.location.href = href;
  };
  const signOutNow = () => {
    if (signingOut) return;
    setSigningOut(true);
    void signOut();
  };
  return (
    <Popover
      label="Account"
      width={320}
      sheet
      panelClass={`overflow-y-auto overscroll-contain ${small ? 'px-[18px] pt-2' : 'p-2'} ${SURFACE}`}
      trigger={(p) => (
        <button
          type="button"
          aria-label={`Account menu, ${initials(name)}`}
          class="inline-flex size-11 items-center justify-center rounded-full bg-accent-soft text-sm font-semibold text-accent transition-colors duration-150 hover:bg-hover max-sm:rounded-[14px] max-sm:text-[15px]"
          {...p}
        >
          {initials(name)}
        </button>
      )}
    >
      {(close) =>
        small ? (
          <AccountSheet name={name} email={email} sync={sync} signingOut={signingOut} onClose={close} onGo={(href) => go(close, href)} onSignOut={signOutNow} />
        ) : (
        <>
          <SheetHandle />
          <div class="flex items-center gap-3 px-3 pt-2.5 pb-3">
            <span class="inline-flex size-11 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[15px] font-semibold text-accent" aria-hidden="true">
              {initials(name)}
            </span>
            <div class="min-w-0 flex-1">
              <p class="truncate text-[15px] font-semibold tracking-[-0.01em]" title={name}>
                {name}
              </p>
              {email && (
                <p class="truncate text-[13px] text-secondary" title={email}>
                  {email}
                </p>
              )}
              <p role="status" class={`mt-1 flex items-start gap-1.5 text-xs font-medium ${sync.cls}`}>
                <Icon name={sync.icon} size={12} class={`mt-0.5 shrink-0 ${syncStatus.value === 'saving' ? 'motion-safe:animate-spin' : ''}`} />
                <span>{sync.text}</span>
              </p>
            </div>
          </div>
          <MenuSeparator />
          <div class="py-1">
            <MenuItem icon="user" iconSize={18} class={MENU_ROW} hint={<Icon name="chevronRight" size={16} class="text-mute" />} onSelect={() => go(close, '/app/profile')}>
              View profile
            </MenuItem>
            <MenuItem icon="settings" iconSize={18} class={MENU_ROW} hint={<Icon name="chevronRight" size={16} class="text-mute" />} onSelect={() => go(close, '/app/settings')}>
              Settings
            </MenuItem>
            <MenuItem
              icon="keyboard"
              iconSize={18}
              class={MENU_ROW}
              hint={<Kbd>?</Kbd>}
              onSelect={() => {
                close();
                shortcutsOpen.value = true;
              }}
            >
              Keyboard shortcuts
            </MenuItem>
          </div>
          <MenuSeparator />
          <div class="pt-1">
            <MenuItem
              icon="logout"
              iconSize={18}
              danger
              class={MENU_ROW}
              disabled={signingOut}
              onSelect={signOutNow}
            >
              {signingOut ? 'Signing out…' : 'Sign out'}
            </MenuItem>
          </div>
        </>
        )
      }
    </Popover>
  );
}

const SHEET_ROW = '-mx-2 min-h-[52px] w-[calc(100%+1rem)]! px-2! text-[16px]!';

/** Phone layout of the account menu (Mobile UI v4, frame 03): a bottom sheet with full-width rows. */
function AccountSheet({
  name,
  email,
  sync,
  signingOut,
  onClose,
  onGo,
  onSignOut,
}: {
  name: string;
  email: string;
  sync: (typeof SYNC)[keyof typeof SYNC];
  signingOut: boolean;
  onClose: () => void;
  onGo: (href: string) => void;
  onSignOut: () => void;
}) {
  const chevron = <Icon name="chevronRight" size={18} class="text-secondary" />;
  return (
    <>
      <SheetHandle />
      <div class="flex items-center justify-between gap-3 pt-1">
        <h2 class="text-[24px] font-bold tracking-[-0.03em]">Your account</h2>
        <button type="button" aria-label="Close account menu" onClick={onClose} class="-mr-2.5 inline-flex size-11 shrink-0 items-center justify-center rounded-full text-ink transition-colors hover:bg-hover">
          <Icon name="x" size={20} />
        </button>
      </div>
      <div class="flex items-start gap-4 pt-4 pb-5">
        <span class="inline-flex size-[52px] shrink-0 items-center justify-center rounded-[14px] bg-accent-soft text-[17px] font-semibold text-accent" aria-hidden="true">
          {initials(name)}
        </span>
        <div class="min-w-0 flex-1">
          <p class="text-[17px] leading-snug font-semibold tracking-[-0.01em] [overflow-wrap:anywhere]">{name}</p>
          {email && <p class="mt-0.5 text-[15px] text-secondary [overflow-wrap:anywhere]">{email}</p>}
          <p role="status" class={`mt-2 flex items-start gap-1.5 text-[14px] font-medium ${sync.cls}`}>
            <Icon name={sync.icon} size={14} class={`mt-0.5 shrink-0 ${syncStatus.value === 'saving' ? 'motion-safe:animate-spin' : ''}`} />
            <span>{sync.text}</span>
          </p>
        </div>
      </div>
      <div class="divide-y divide-divider border-t border-divider">
        <MenuItem class={SHEET_ROW} hint={chevron} onSelect={() => onGo('/app/profile')}>
          View profile
        </MenuItem>
        <MenuItem class={SHEET_ROW} hint={chevron} onSelect={() => onGo('/app/settings')}>
          Settings
        </MenuItem>
        <MenuItem
          class={SHEET_ROW}
          hint={chevron}
          onSelect={() => {
            onClose();
            shortcutsOpen.value = true;
          }}
        >
          Keyboard shortcuts
        </MenuItem>
        <MenuItem class={SHEET_ROW} hint={chevron} onSelect={() => onGo('/app/trash')}>
          Trash
        </MenuItem>
      </div>
      {/* Sign out stands apart from the navigation rows. */}
      <div class="mt-3 border-t border-divider pb-2">
        <MenuItem danger class={SHEET_ROW} hint={chevron} disabled={signingOut} onSelect={onSignOut}>
          {signingOut ? 'Signing out…' : 'Sign out'}
        </MenuItem>
      </div>
    </>
  );
}

/** Grab handle shown only when a popover opens as a bottom sheet on small phones. */
function SheetHandle() {
  return <div class="mx-auto mt-1 mb-2 h-1 w-10 rounded-full bg-divider sm:hidden" aria-hidden="true" />;
}

/* ---------------- Notifications ---------------- */

/** Groups shown before "View all"; keeps the panel quick to scan with a full notification history. */
const PAGE = 12;

type Tab = 'all' | 'unread';

const KIND_ICON: Record<AppNotification['kind'], IconName> = {
  reminder: 'clock',
  overdue: 'alert',
  unblocked: 'link',
  assigned: 'user',
  system: 'sparkles',
};

const KIND_LABEL: Record<AppNotification['kind'], string> = {
  reminder: 'Start reminder',
  overdue: 'Overdue',
  unblocked: 'Ready to start',
  assigned: 'Assigned',
  system: 'Update',
};

export function NotificationsMenu() {
  const unread = unreadCount.value;
  return (
    <Popover
      label="Notifications"
      kind="dialog"
      width={420}
      sheet
      panelClass={`overflow-hidden ${SURFACE}`}
      trigger={(p) => (
        <button
          type="button"
          aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`}
          class="relative inline-flex size-12 items-center justify-center rounded-[14px] text-secondary transition-colors duration-150 hover:bg-hover hover:text-ink aria-expanded:bg-hover aria-expanded:text-ink"
          {...p}
        >
          <Icon name="bell" size={21} />
          {unread > 0 && (
            <span class="absolute top-2 right-2 flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-semibold text-white tabular-nums" aria-hidden="true">
              {unread > 9 ? '9+' : unread}
            </span>
          )}
        </button>
      )}
    >
      {(close) => <NotificationsPanel close={close} />}
    </Popover>
  );
}

function NotificationsPanel({ close }: { close: () => void }) {
  const [tab, setTab] = useState<Tab>('all');
  const [showAll, setShowAll] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [now, setNow] = useState(Date.now());
  const closeBtn = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const tabId = useId();

  // Relative times stay fresh while the panel is open (local only: no requests).
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  const notes = state.value.notifications;
  const unread = unreadCount.value;
  const small = useMedia(MOBILE_QUERY);
  const all = groupNotifications(notes, tasksById.value, now);
  const visible = tab === 'unread' ? all.filter((g) => g.unread > 0) : all;
  const shown = showAll ? visible : visible.slice(0, PAGE);
  const hidden = visible.length - shown.length;
  const { recent, earlier } = splitByDay(shown, now);
  const status = syncStatus.value;

  /** After an action removes the focused control, keep focus inside the panel. */
  const refocus = (key?: string) =>
    requestAnimationFrame(() => {
      const el = (key && document.querySelector<HTMLElement>(`[data-note-row="${CSS.escape(key)}"]`)) || closeBtn.current;
      el?.focus();
    });

  const toggle = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const onTabKey = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const next: Tab = e.key === 'Home' ? 'all' : e.key === 'End' ? 'unread' : tab === 'all' ? 'unread' : 'all';
    setTab(next);
    requestAnimationFrame(() => document.getElementById(`${tabId}-${next}`)?.focus());
  };

  // Arrow keys move between notification rows; Tab still reaches each row's actions.
  const onListKey = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const rows = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('[data-note-row]')];
    if (!rows.length) return;
    e.preventDefault();
    const i = rows.findIndex((r) => r === document.activeElement || r.contains(document.activeElement));
    const next = e.key === 'ArrowDown' ? Math.min(rows.length - 1, i + 1) : Math.max(0, i - 1);
    rows[next]?.focus();
  };

  const rowProps = { now, close, refocus, expanded, toggle };

  const markAll = unread > 0 && (
    <button
      type="button"
      class="rounded-sm px-2 py-1 text-[13px] font-semibold text-accent transition-colors duration-150 hover:bg-hover max-sm:-mr-2 max-sm:min-h-11 max-sm:text-[15px]"
      onClick={() => {
        markAllRead();
        refocus();
      }}
    >
      Mark all as read
    </button>
  );
  const moreActions = notes.length > 0 && (
    <Popover
      label="More notification actions"
      width={220}
      trigger={(p) => (
        <button type="button" aria-label="More notification actions" title="More actions" class="inline-flex size-8 items-center justify-center rounded-sm text-secondary transition-colors duration-150 hover:bg-hover hover:text-ink max-sm:size-11" {...p}>
          <Icon name="more" size={18} />
        </button>
      )}
    >
      {(closeMenu) => (
        <MenuItem
          icon="trash"
          danger
          onSelect={() => {
            closeMenu();
            const n = state.value.notifications.length;
            removeNotifications(
              state.value.notifications.map((x) => x.id),
              `Cleared ${n} notification${n === 1 ? '' : 's'}`,
            );
            refocus();
          }}
        >
          Clear all
        </MenuItem>
      )}
    </Popover>
  );

  return (
    <div class="flex max-h-[min(40rem,calc(100dvh-5.5rem))] flex-col max-sm:max-h-[88dvh]">
      {/* Header */}
      <div class="shrink-0">
        <SheetHandle />
        <div class="flex items-center gap-2 px-5 pt-4 pb-2 max-sm:px-[18px] max-sm:pt-1">
          <h2 class="flex-1 text-[17px] font-bold tracking-[-0.02em] max-sm:text-[24px] max-sm:tracking-[-0.03em]">Notifications</h2>
          {!small && markAll}
          <button
            ref={closeBtn}
            type="button"
            aria-label="Close notifications"
            title="Close"
            class="inline-flex size-8 items-center justify-center rounded-sm text-secondary transition-colors duration-150 hover:bg-hover hover:text-ink max-sm:-mr-2.5 max-sm:size-11 max-sm:rounded-full max-sm:text-ink"
            onClick={close}
          >
            <Icon name="x" size={small ? 20 : 17} />
          </button>
        </div>
        <div class="flex items-center gap-1 border-b border-divider px-3 max-sm:border-b-0 max-sm:px-[18px] max-sm:pt-2">
          <div
            role="tablist"
            aria-label="Filter notifications"
            class="flex flex-1 gap-1 max-sm:grid max-sm:grid-cols-2 max-sm:rounded-[14px] max-sm:border max-sm:border-divider max-sm:p-1"
            onKeyDown={onTabKey}
          >
            {(['all', 'unread'] as const).map((t) => {
              const active = tab === t;
              return (
                <button
                  key={t}
                  id={`${tabId}-${t}`}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  aria-controls={panelId}
                  tabIndex={active ? 0 : -1}
                  data-autofocus={active ? '' : undefined}
                  onClick={() => setTab(t)}
                  class={`relative -mb-px h-10 rounded-t-sm px-2 text-sm transition-colors duration-150 max-sm:mb-0 max-sm:h-11 max-sm:rounded-[11px] max-sm:text-[15px] max-sm:font-semibold max-sm:after:hidden ${
                    active ? 'font-semibold text-accent after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full after:bg-accent max-sm:bg-accent-soft' : 'text-secondary hover:text-ink'
                  }`}
                >
                  {t === 'all' ? 'All' : 'Unread'}
                  {t === 'unread' && <span class="tabular-nums">{small ? ` ${unread}` : ` (${unread})`}</span>}
                </button>
              );
            })}
          </div>
          {!small && moreActions}
        </div>
        {small && (markAll || moreActions) && (
          <div class="flex min-h-11 items-center justify-end gap-1 px-[18px] pt-2">
            {markAll}
            {moreActions}
          </div>
        )}
        <StatusBanner status={status} error={loadError.value} />
      </div>

      {/* The only scroll area: header and footer stay put. */}
      <div id={panelId} role="tabpanel" aria-labelledby={`${tabId}-${tab}`} class="min-h-0 flex-1 overflow-y-auto overscroll-contain" onKeyDown={onListKey}>
        {visible.length === 0 ? (
          pullInFlight.value && notes.length === 0 ? (
            <LoadingRows />
          ) : (
            <EmptyNotifications unreadTab={tab === 'unread' && notes.length > 0} onShowAll={() => setTab('all')} />
          )
        ) : (
          <>
            {recent.length > 0 && (
              <ul aria-label="Today" class="divide-y divide-divider">
                {recent.map((g) => (
                  <GroupRow key={g.key} g={g} {...rowProps} />
                ))}
              </ul>
            )}
            {earlier.length > 0 && (
              <section aria-labelledby={`${tabId}-earlier`} class={recent.length ? 'border-t border-divider' : ''}>
                <h3 id={`${tabId}-earlier`} class="px-5 pt-3 pb-1 text-xs font-semibold text-secondary">
                  Earlier
                </h3>
                <ul class="divide-y divide-divider">
                  {earlier.map((g) => (
                    <GroupRow key={g.key} g={g} compact {...rowProps} />
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </div>

      {/* Footer */}
      <div class="flex shrink-0 items-center justify-between gap-3 border-t border-divider px-5 py-3 max-sm:px-[18px] max-sm:py-1.5">
        <button
          type="button"
          class="rounded-sm text-[13px] text-secondary transition-colors duration-150 hover:text-ink max-sm:min-h-11 max-sm:text-[15px]"
          onClick={() => {
            close();
            // On a phone the sheet owns a history entry: replace it so Back returns to this page.
            if (small) navigateFromSheet('/app/settings#notifications');
            else window.location.href = '/app/settings#notifications';
          }}
        >
          Notification settings
        </button>
        {(hidden > 0 || showAll) && visible.length > PAGE && (
          <button type="button" class="inline-flex items-center gap-1 rounded-sm text-[13px] font-semibold text-accent hover:underline max-sm:min-h-11 max-sm:text-[15px]" aria-controls={panelId} onClick={() => setShowAll((v) => !v)}>
            {showAll ? 'Show fewer' : small ? 'View all' : `View all (${visible.length})`}
            {!showAll && <Icon name={small ? 'chevronRight' : 'arrowRight'} size={small ? 16 : 14} />}
          </button>
        )}
      </div>
    </div>
  );
}

function StatusBanner({ status, error }: { status: string; error: string | null }) {
  if (status === 'offline')
    return (
      <p role="status" class="flex items-center gap-2 border-b border-divider bg-warning-soft px-5 py-2 text-xs font-medium text-warning">
        <Icon name="alert" size={13} />
        You’re offline. Changes here sync when you reconnect.
      </p>
    );
  if (status === 'error' || error)
    return (
      <p role="alert" class="flex items-center gap-2 border-b border-divider bg-danger-soft px-5 py-2 text-xs font-medium text-danger">
        <Icon name="alert" size={13} />
        {error ?? 'Some changes aren’t saved yet. They’ll retry automatically.'}
      </p>
    );
  return null;
}

function LoadingRows() {
  return (
    <div role="status" aria-label="Loading notifications" class="space-y-4 px-5 py-4">
      {[0, 1, 2].map((i) => (
        <div key={i} class="flex items-start gap-3">
          <Skeleton class="mt-1.5 size-2 rounded-full" />
          <div class="flex-1 space-y-2">
            <Skeleton class="h-4 w-3/5" />
            <Skeleton class="h-3 w-2/5" />
          </div>
        </div>
      ))}
    </div>
  );
}

function EmptyNotifications({ unreadTab, onShowAll }: { unreadTab: boolean; onShowAll: () => void }) {
  return (
    <div class="px-6 py-10 text-center">
      <span class="mx-auto mb-3 inline-flex size-11 items-center justify-center rounded-full bg-accent-soft text-accent" aria-hidden="true">
        <Icon name={unreadTab ? 'check' : 'bell'} size={20} />
      </span>
      <p class="text-sm font-semibold">{unreadTab ? 'No unread notifications' : 'You’re all caught up'}</p>
      <p class="mt-1 text-[13px] text-secondary">{unreadTab ? 'Everything here has been read.' : 'Start reminders and overdue alerts show up here.'}</p>
      {unreadTab && (
        <button type="button" class={buttonClass('secondary', 'sm', 'mt-4')} onClick={onShowAll}>
          Show All
        </button>
      )}
    </div>
  );
}

function detail(g: NotificationGroup): string {
  if (g.status === 'reminder') return g.primary.body.replace(/\.$/, '');
  if (g.status === 'rescheduled' && g.task?.dueAt != null) return `Rescheduled to ${formatDueShort(g.task.dueAt, g.task.allDay)}`;
  if (g.status === 'system') return g.primary.body.replace(/\.$/, '');
  return STATUS_LABEL[g.status];
}

const STATUS_CLS: Partial<Record<NotificationGroup['status'], string>> = {
  overdue: 'font-semibold text-danger',
  done: 'font-medium text-accent',
  reminder: 'font-medium text-ink',
  unblocked: 'font-medium text-accent',
};

interface RowProps {
  g: NotificationGroup;
  compact?: boolean;
  now: number;
  close: () => void;
  refocus: (key?: string) => void;
  expanded: Set<string>;
  toggle: (key: string) => void;
}

function GroupRow({ g, compact = false, now, close, refocus, expanded, toggle }: RowProps) {
  const ids = g.notes.map((n) => n.id);
  const isOpen = expanded.has(g.key);
  const historyId = `history-${g.key}`;
  const unread = g.unread > 0;

  const open = () => {
    setNotificationsRead(ids, true);
    if (g.task) {
      close();
      openTask(g.task.id);
    }
  };
  // Reads the live task so a double click can't complete, then reopen, the same task.
  const markDone = () => {
    const t = g.task && tasksById.value.get(g.task.id);
    if (!t || t.status === 'done') return;
    if (completeTask(t.id)) setNotificationsRead(ids, true);
    refocus(g.key);
  };
  const reschedule = (day: Date, when: string) => {
    const t = g.task && tasksById.value.get(g.task.id);
    if (!t || t.status === 'done') return;
    rescheduleTo([t.id], day.getTime(), `Rescheduled “${truncate(t.title)}” to ${when}`);
    setNotificationsRead(ids, true);
    refocus(g.key);
  };
  const remove = () => {
    removeNotifications(ids, g.notes.length === 1 ? 'Notification removed' : `${g.notes.length} notifications removed`);
    refocus();
  };

  const statusText = (
    <>
      <span class={STATUS_CLS[g.status] ?? 'font-medium text-secondary'}>{detail(g)}</span>
      <span class="text-secondary"> · {timeAgo(g.primary.createdAt, now)}</span>
    </>
  );

  const title = (
    <button
      type="button"
      data-note-row={g.key}
      onClick={open}
      title={g.title}
      class={`min-w-0 truncate rounded-sm text-left text-[15px] tracking-[-0.01em] max-sm:text-[17px] transition-colors duration-150 after:absolute after:inset-0 after:content-[''] focus-visible:outline-offset-1 ${
        unread ? 'font-semibold text-ink' : 'font-medium text-ink/85'
      }`}
    >
      {g.title}
      {unread && <span class="sr-only">, unread</span>}
    </button>
  );

  const more = <RowMenu g={g} compact={compact} ids={ids} unread={unread} open={open} markDone={markDone} reschedule={reschedule} remove={remove} />;

  if (compact) {
    return (
      <li class="relative flex items-center gap-3 px-5 py-2.5 transition-colors duration-150 hover:bg-hover/60 max-sm:px-[18px] max-sm:py-3">
        <UnreadDot unread={unread} />
        <div class="flex min-w-0 flex-1 flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-3">
          {title}
          <p class="truncate text-[13px] max-sm:text-[15px] sm:ml-auto sm:shrink-0">{statusText}</p>
        </div>
        <div class="relative z-10 shrink-0">{more}</div>
      </li>
    );
  }

  return (
    <li class="relative px-5 py-3.5 transition-colors duration-150 hover:bg-hover/60 max-sm:px-[18px] max-sm:py-4">
      <div class="flex items-start gap-3">
        <UnreadDot unread={unread} class="mt-[9px]" />
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-2">
            {title}
            <span class="flex-1" />
            {g.history.length > 0 && (
              <button
                type="button"
                aria-expanded={isOpen}
                aria-controls={historyId}
                onClick={() => toggle(g.key)}
                class="relative z-10 inline-flex shrink-0 items-center gap-1 rounded-sm px-1.5 py-0.5 text-[13px] text-secondary transition-colors duration-150 hover:bg-hover hover:text-ink max-sm:-my-2 max-sm:min-h-11 max-sm:text-[15px]"
              >
                {g.notes.length} alerts
                <Icon name="chevronDown" size={14} class={`transition-transform duration-150 ${isOpen ? 'rotate-180' : ''}`} />
              </button>
            )}
            {!g.actionable && <div class="relative z-10 -mr-2 shrink-0">{more}</div>}
          </div>
          <p class="mt-0.5 truncate text-[13px] max-sm:mt-1 max-sm:text-[15px]">{statusText}</p>
          {g.actionable && (
            <div class="relative z-10 mt-3 flex items-center gap-2 max-sm:gap-2.5">
              <button
                type="button"
                class={buttonClass('secondary', 'sm', 'border-accent/40! bg-accent-soft! font-semibold text-accent! hover:brightness-110 max-sm:h-11 max-sm:flex-1 max-sm:rounded-[12px] max-sm:border-transparent! max-sm:text-[15px]')}
                onClick={markDone}
              >
                <Icon name="check" size={14} class="max-sm:hidden" />
                Mark done
              </button>
              <ReschedulePicker
                onPick={reschedule}
                onCustom={open}
                triggerClass={buttonClass('secondary', 'sm', 'font-semibold max-sm:h-11 max-sm:flex-1 max-sm:rounded-[12px] max-sm:border-transparent max-sm:bg-surface max-sm:text-[15px]')}
              />
              <span class="flex-1 max-sm:hidden" />
              <div class="-mr-2">{more}</div>
            </div>
          )}
          {isOpen && (
            <ul id={historyId} aria-label={`Earlier alerts for ${g.title}`} class="relative z-10 mt-3 space-y-2 border-l-2 border-divider pl-3">
              {g.history.map((n) => (
                <li key={n.id} class="flex items-center gap-2 text-[13px] text-secondary">
                  <Icon name={KIND_ICON[n.kind]} size={13} class="shrink-0 text-mute" />
                  <span class="min-w-0 flex-1 truncate">
                    <span class="text-ink/85">{KIND_LABEL[n.kind]}</span>
                    {n.kind === 'reminder' && ` · ${n.body.replace(/\.$/, '')}`}
                  </span>
                  <span class="shrink-0 text-mute">{timeAgo(n.createdAt, now)}</span>
                  {!n.readAt && (
                    <>
                      <span class="size-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                      <span class="sr-only">Unread</span>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </li>
  );
}

function UnreadDot({ unread, class: cls = '' }: { unread: boolean; class?: string }) {
  return <span class={`size-2 shrink-0 rounded-full ${unread ? 'bg-accent' : 'bg-transparent'} ${cls}`} aria-hidden="true" />;
}

function RowMenu({
  g,
  compact,
  ids,
  unread,
  open,
  markDone,
  reschedule,
  remove,
}: {
  g: NotificationGroup;
  compact: boolean;
  ids: string[];
  unread: boolean;
  open: () => void;
  markDone: () => void;
  reschedule: (day: Date, when: string) => void;
  remove: () => void;
}) {
  const many = g.notes.length > 1;
  return (
    <Popover
      label={`Actions for ${g.title}`}
      width={230}
      trigger={(p) => (
        <button
          type="button"
          aria-label={`More actions for ${g.title}`}
          title="More actions"
          class="inline-flex size-8 items-center justify-center rounded-sm text-secondary transition-colors duration-150 hover:bg-hover hover:text-ink max-sm:size-11"
          {...p}
        >
          <Icon name="more" size={18} />
        </button>
      )}
    >
      {(closeMenu) => {
        const run = (fn: () => void) => () => {
          closeMenu();
          fn();
        };
        const tomorrow = rescheduleOptions()[0];
        return (
          <>
            {g.task && (
              <MenuItem icon="arrowRight" onSelect={run(open)}>
                Open task
              </MenuItem>
            )}
            {/* Earlier rows are compact, so their overdue actions live here. */}
            {compact && g.actionable && (
              <>
                <MenuItem icon="check" onSelect={run(markDone)}>
                  Mark done
                </MenuItem>
                {tomorrow && (
                  <MenuItem icon="calendar" onSelect={run(() => reschedule(tomorrow.day, tomorrow.when))}>
                    Reschedule to tomorrow
                  </MenuItem>
                )}
              </>
            )}
            <MenuItem icon={unread ? 'check' : 'circle'} onSelect={run(() => setNotificationsRead(ids, unread))}>
              {unread ? 'Mark as read' : 'Mark as unread'}
            </MenuItem>
            <MenuSeparator />
            <MenuItem icon="trash" danger onSelect={run(remove)}>
              {many ? `Remove ${g.notes.length} notifications` : 'Remove notification'}
            </MenuItem>
          </>
        );
      }}
    </Popover>
  );
}
