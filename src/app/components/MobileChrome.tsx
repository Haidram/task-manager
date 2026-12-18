import { computed } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { counts as inboxCounts } from '../lib/inbox';
import { type FabSide, fabPosition, openSheets, setFabPosition, textFieldFocused } from '../lib/mobile';
import { editor, openQuickAdd, paletteOpen, planOpen, quickAddOpen, shortcutsOpen } from '../lib/ui-state';
import { Icon, type IconName } from '../ui/icons';
import type { PageKey } from './Shell';

/* ---------------- Shared policy ---------------- */

/**
 * One rule for task creation on phones: Home has the only draggable round +, the calendar and task views share the
 * inline rectangular Add task button above the tabs, and every other page has no global task button.
 */
export const MOBILE_ACTION: Record<PageKey, 'fab' | 'inline' | 'none'> = {
  home: 'fab',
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

/** Floating and inline actions step aside while a sheet, dialog, form or the soft keyboard is up. */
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

/* ---------------- Home's draggable + ---------------- */

const FAB = 56;
const EDGE = 18;
const GAP = 16;
const LONG_PRESS_MS = 350;
const SLOP = 8;

type Bounds = { top: number; bottom: number; width: number };

/** The band the button may occupy: below the header and 16px above the tabs. */
function measureBounds(): Bounds {
  const header = document.querySelector('header[data-topbar]')?.getBoundingClientRect();
  const tabs = document.querySelector('nav[data-tabbar]')?.getBoundingClientRect();
  const vh = window.innerHeight;
  const top = (header?.bottom ?? 64) + 12;
  const tabTop = tabs && tabs.height > 0 ? tabs.top : vh - TAB_BAR_H;
  const bottom = Math.max(top, tabTop - GAP - FAB);
  return { top, bottom, width: document.documentElement.clientWidth };
}

/**
 * Tap opens Quick Add. Long press, then drag, moves it; on release it snaps to the nearer side. A quick swipe that
 * starts on the button scrolls the page instead. Arrow keys (or Settings) switch sides without dragging.
 */
export function HomeFab() {
  const btn = useRef<HTMLButtonElement>(null);
  const [bounds, setBounds] = useState<Bounds | null>(null);
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const [lifted, setLifted] = useState(false);
  const [announce, setAnnounce] = useState('');
  const g = useRef({ id: -1, x0: 0, y0: 0, armed: false, moved: false, timer: 0, suppress: false });
  const hidden = mobileActionsHidden.value;
  const pos = fabPosition.value;

  // Measure after layout, and again whenever the viewport changes size (rotation, browser chrome, resize).
  useLayoutEffect(() => {
    const update = () => setBounds(measureBounds());
    update();
    window.addEventListener('resize', update);
    window.visualViewport?.addEventListener('resize', update);
    return () => {
      window.removeEventListener('resize', update);
      window.visualViewport?.removeEventListener('resize', update);
    };
  }, [hidden]);

  const top = bounds ? bounds.top + pos.y * (bounds.bottom - bounds.top) : null;

  // Content can always scroll clear of the button, wherever it sits.
  useEffect(() => {
    const root = document.documentElement;
    if (top == null || hidden) root.style.removeProperty('--fab-clear');
    else root.style.setProperty('--fab-clear', `${Math.ceil(window.innerHeight - top + 12)}px`);
    return () => root.style.removeProperty('--fab-clear');
  }, [top, hidden]);

  // While dragging, stop the page from scrolling under the finger (needs a non-passive listener).
  useEffect(() => {
    const el = btn.current;
    if (!el) return;
    const onTouchMove = (e: TouchEvent) => {
      if (g.current.armed) e.preventDefault();
    };
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    return () => el.removeEventListener('touchmove', onTouchMove);
  }, [hidden]);

  if (hidden || top == null || !bounds) return null;

  const reset = () => {
    clearTimeout(g.current.timer);
    g.current.id = -1;
    g.current.armed = false;
    g.current.moved = false;
    setLifted(false);
    setDrag(null);
  };

  const switchSide = (side: FabSide) => {
    if (side === pos.side) return;
    setFabPosition({ ...pos, side });
    setAnnounce(`Add task button moved to the ${side}.`);
  };

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 || g.current.id !== -1) return;
    g.current = { ...g.current, id: e.pointerId, x0: e.clientX, y0: e.clientY, armed: false, moved: false, suppress: false };
    g.current.timer = window.setTimeout(() => {
      g.current.armed = true;
      setLifted(true);
      try {
        btn.current?.setPointerCapture(e.pointerId);
      } catch {
        /* The pointer is already gone. */
      }
      navigator.vibrate?.(10);
    }, LONG_PRESS_MS);
  };

  const onPointerMove = (e: PointerEvent) => {
    const s = g.current;
    if (e.pointerId !== s.id) return;
    const dist = Math.hypot(e.clientX - s.x0, e.clientY - s.y0);
    if (!s.armed) {
      // Moving before the long press completes is a scroll or swipe, not a drag.
      if (dist > SLOP) {
        clearTimeout(s.timer);
        s.id = -1;
      }
      return;
    }
    s.moved = s.moved || dist > SLOP;
    const x = Math.min(Math.max(e.clientX - FAB / 2, 8), bounds.width - FAB - 8);
    const y = Math.min(Math.max(e.clientY - FAB / 2, bounds.top), bounds.bottom);
    setDrag({ x, y });
  };

  const onPointerUp = (e: PointerEvent) => {
    const s = g.current;
    if (e.pointerId !== s.id) return;
    if (s.armed) {
      // A long press never also counts as a tap.
      s.suppress = true;
      if (s.moved && drag) {
        const side: FabSide = drag.x + FAB / 2 < bounds.width / 2 ? 'left' : 'right';
        const span = bounds.bottom - bounds.top;
        setFabPosition({ side, y: span > 0 ? (drag.y - bounds.top) / span : 1 });
        setAnnounce(`Add task button moved to the ${side}.`);
      }
    }
    reset();
  };

  const style = drag
    ? { left: `${drag.x}px`, top: `${drag.y}px` }
    : { top: `${top}px`, [pos.side]: `${EDGE}px` };

  return (
    <>
      <button
        ref={btn}
        type="button"
        aria-label="Add task"
        aria-describedby="home-fab-hint"
        data-home-fab
        data-side={pos.side}
        title="Add task"
        style={style}
        class={`fixed z-40 inline-flex size-14 touch-manipulation items-center justify-center rounded-full bg-brand text-on-inverse shadow-float select-none [-webkit-touch-callout:none] sm:hidden ${
          drag ? '' : 'transition-[background-color,transform,top,left,right] duration-200 ease-out'
        } ${lifted ? 'scale-110 ring-4 ring-[color-mix(in_oklab,var(--brand),transparent_70%)]' : 'hover:bg-brand-hover active:scale-95'}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={reset}
        onContextMenu={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') {
            e.preventDefault();
            switchSide('left');
          } else if (e.key === 'ArrowRight') {
            e.preventDefault();
            switchSide('right');
          }
        }}
        onClick={(e) => {
          if (g.current.suppress) {
            g.current.suppress = false;
            e.preventDefault();
            return;
          }
          openQuickAdd();
        }}
      >
        <Icon name="plus" size={26} />
      </button>
      <p id="home-fab-hint" class="sr-only">
        Long press and drag to move it, or use the left and right arrow keys. You can also choose its side in Settings.
      </p>
      <p class="sr-only" role="status">
        {announce}
      </p>
    </>
  );
}
