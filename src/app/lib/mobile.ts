import { signal } from '@preact/signals';
import { useEffect, useRef } from 'preact/hooks';

/**
 * The phone layout (bottom tabs, compact header, sheets). It matches Tailwind's `max-sm` (< 640px), the breakpoint
 * the app already used for its floating button and bottom-sheet popovers, so tablet and desktop stay unchanged.
 */
export const MOBILE_QUERY = '(max-width: 639px)';

/* ---------------- Soft keyboard ---------------- */

/** True while a text field has focus. On a phone that means the soft keyboard is up, so floating actions hide. */
export const textFieldFocused = signal(false);

function isTextField(el: Element | null): boolean {
  if (!el) return false;
  if ((el as HTMLElement).isContentEditable) return true;
  if (el.tagName === 'TEXTAREA') return true;
  if (el.tagName !== 'INPUT') return false;
  const type = (el as HTMLInputElement).type;
  return !['button', 'checkbox', 'radio', 'range', 'submit', 'reset', 'color', 'file', 'image'].includes(type);
}

let keyboardWatch = false;
/** Starts tracking text-field focus (idempotent; listeners are passive and app-wide). */
export function watchSoftKeyboard() {
  if (keyboardWatch || typeof document === 'undefined') return;
  keyboardWatch = true;
  const sync = () => {
    textFieldFocused.value = isTextField(document.activeElement);
  };
  document.addEventListener('focusin', sync);
  // focusout fires before focus moves on; wait a frame so moving between two fields doesn't flicker.
  document.addEventListener('focusout', () => requestAnimationFrame(sync));
  // Keep a focused field above the keyboard when the visual viewport shrinks.
  window.visualViewport?.addEventListener('resize', () => {
    const el = document.activeElement as HTMLElement | null;
    if (el && isTextField(el)) el.scrollIntoView({ block: 'nearest' });
  });
}

/* ---------------- Sheets and the Back button ---------------- */

/** Number of bottom sheets open right now (popover sheets and sheet dialogs). Floating actions hide while > 0. */
export const openSheets = signal(0);

/** Set just before a sheet navigates away, so closing the sheet doesn't also step history back. */
let leaving = false;
/** Back steps a closing sheet started itself. A sheet opened meanwhile must not treat them as the user's Back. */
let pendingBacks = 0;
/** History entries currently owned by open sheets. */
let liveEntries = 0;
let ownPop = false;
/** The URL a closing sheet's entry had. Query changes made while the sheet was open (filters, tabs) must survive. */
let carryUrl: string | null = null;
if (typeof window !== 'undefined') {
  // Registered before any sheet listener, so it runs first for every popstate.
  window.addEventListener('popstate', () => {
    ownPop = pendingBacks > 0;
    if (!ownPop) return;
    pendingBacks--;
    if (pendingBacks === 0 && carryUrl && carryUrl !== location.href) history.replaceState(history.state, '', carryUrl);
    if (pendingBacks === 0) carryUrl = null;
  });
}

/**
 * While `active`, a phone sheet owns one history entry: the Back button closes the sheet instead of leaving the page,
 * and the page underneath keeps its state. Closing the sheet another way removes that entry again.
 */
export function useBackDismiss(active: boolean, onDismiss: () => void, remainsOpen?: () => boolean) {
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  useEffect(() => {
    if (!active) return;
    openSheets.value++;
    let entry = true;
    history.pushState({ ...(history.state ?? {}), tmSheet: true }, '');
    const depth = ++liveEntries;
    const onPop = () => {
      if (ownPop || !entry || depth < liveEntries) return;
      entry = false;
      liveEntries--;
      dismiss.current();
      // A multi-step form may consume Back without closing the sheet.
      if (remainsOpen?.()) {
        history.pushState({ ...(history.state ?? {}), tmSheet: true }, '');
        entry = true;
        liveEntries++;
      }
    };
    // A bfcache restore must never bring a sheet back open over the page.
    const onHide = () => dismiss.current();
    window.addEventListener('popstate', onPop);
    window.addEventListener('pagehide', onHide);
    return () => {
      openSheets.value = Math.max(0, openSheets.value - 1);
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('pagehide', onHide);
      if (entry) liveEntries--;
      if (entry && !leaving) {
        pendingBacks++;
        carryUrl = location.href;
        history.back();
      }
    };
  }, [active, remainsOpen]);
}

/**
 * Swipe a phone sheet down to close it. The sheet follows the thumb; past a quarter of its height (at most 120px), or
 * on a quick flick, it slides away and `onDismiss` runs, otherwise it springs back. A swipe only drags the sheet when
 * the content under the thumb is scrolled to the top, so scrolling the content keeps working. `ref` is the sheet or
 * any element inside it; the enclosing <dialog> or `[data-sheet]` panel is what moves.
 */
export function useSwipeToDismiss(ref: { current: HTMLElement | null }, active: boolean, onDismiss: () => void) {
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  useEffect(() => {
    const inner = ref.current;
    if (!active || !inner) return;
    // A sheet <dialog> (Plan my day) or a popover opened as a phone sheet (Notifications, account, menus).
    const sheet = (inner.closest('dialog, [data-sheet]') ?? inner) as HTMLElement;
    const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let startY = 0;
    let startT = 0;
    let dy = 0;
    let tracking = false;
    let dragging = false;

    /** True if anything between the touch and the sheet is scrolled down: the swipe should scroll it back first. */
    const scrolled = (from: EventTarget | null) => {
      for (let n = from as HTMLElement | null; n && n !== sheet; n = n.parentElement) if (n.scrollTop > 0) return true;
      return sheet.scrollTop > 0;
    };
    const settle = (to: string, ms: number) => {
      sheet.style.transition = reduced() ? 'none' : `transform ${ms}ms cubic-bezier(0.2, 0.8, 0.2, 1)`;
      sheet.style.transform = to;
    };

    const onStart = (e: TouchEvent) => {
      const touch = e.touches[0];
      // Form controls keep their own gestures (time pickers in Edit times).
      tracking = e.touches.length === 1 && !!touch && !(e.target as Element).closest?.('select,input,textarea') && !scrolled(e.target);
      dragging = false;
      if (!tracking || !touch) return;
      startY = touch.clientY;
      startT = e.timeStamp;
      dy = 0;
    };
    const onMove = (e: TouchEvent) => {
      const touch = e.touches[0];
      if (!tracking || !touch) return;
      const d = touch.clientY - startY;
      if (!dragging) {
        if (d < -6) tracking = false; // Swiping up: an ordinary scroll.
        if (d <= 6) return;
        dragging = true;
        sheet.style.transition = 'none';
      }
      // Moving the sheet, not scrolling the page or the content.
      if (e.cancelable) e.preventDefault();
      dy = Math.max(0, d);
      sheet.style.transform = `translateY(${dy}px)`;
    };
    const onEnd = (e: TouchEvent) => {
      if (!dragging) {
        tracking = false;
        return;
      }
      tracking = false;
      dragging = false;
      const speed = dy / Math.max(1, e.timeStamp - startT); // px per ms
      const height = sheet.offsetHeight;
      if (dy > Math.min(120, height / 4) || (speed > 0.5 && dy > 30)) {
        if (reduced()) return dismiss.current();
        settle(`translateY(${height}px)`, 160);
        window.setTimeout(() => dismiss.current(), 160);
      } else settle('', 200);
    };
    const onCancel = () => {
      if (dragging) settle('', 200);
      tracking = false;
      dragging = false;
    };

    sheet.addEventListener('touchstart', onStart, { passive: true });
    sheet.addEventListener('touchmove', onMove, { passive: false });
    sheet.addEventListener('touchend', onEnd);
    sheet.addEventListener('touchcancel', onCancel);
    return () => {
      sheet.removeEventListener('touchstart', onStart);
      sheet.removeEventListener('touchmove', onMove);
      sheet.removeEventListener('touchend', onEnd);
      sheet.removeEventListener('touchcancel', onCancel);
      sheet.style.transform = '';
      sheet.style.transition = '';
    };
  }, [active]);
}

/**
 * Navigate from inside a sheet. The sheet's history entry is replaced by the destination, so Back returns to the
 * page the sheet was opened on (not to a duplicate of it).
 */
export function navigateFromSheet(href: string) {
  if (liveEntries > 0) {
    leaving = true;
    window.location.replace(href);
  } else window.location.href = href;
}

/* ---------------- Home's draggable add button ---------------- */

export type FabSide = 'left' | 'right';
/** `y` is the button's place between the highest and lowest allowed positions: 0 = top, 1 = bottom (the default). */
export type FabPosition = { side: FabSide; y: number };

const FAB_KEY = 'tm.homeFab';
const DEFAULT_FAB: FabPosition = { side: 'right', y: 1 };

function readFab(): FabPosition {
  try {
    const raw = JSON.parse(localStorage.getItem(FAB_KEY) ?? 'null') as Partial<FabPosition> | null;
    if (!raw) return DEFAULT_FAB;
    const side = raw.side === 'left' ? 'left' : 'right';
    const y = typeof raw.y === 'number' && Number.isFinite(raw.y) ? Math.min(1, Math.max(0, raw.y)) : 1;
    return { side, y };
  } catch {
    return DEFAULT_FAB;
  }
}

/** Stored per device (it depends on the hand and screen), never synced to the account. */
export const fabPosition = signal<FabPosition>(typeof localStorage === 'undefined' ? DEFAULT_FAB : readFab());

export function setFabPosition(next: FabPosition) {
  const value = { side: next.side, y: Math.min(1, Math.max(0, next.y)) };
  fabPosition.value = value;
  try {
    localStorage.setItem(FAB_KEY, JSON.stringify(value));
  } catch {
    /* Private mode or full storage: the position still applies for this visit. */
  }
}
