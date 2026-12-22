import { useEffect, useState } from 'preact/hooks';
import { MOBILE_QUERY, useBackDismiss } from '../lib/mobile';
import type { Task } from '../lib/types';
import { editor, quickAddOpen } from '../lib/ui-state';
import './task-entry.css';

// Quick entry can receive an edited schedule when returning from Details.
export function scheduleError({ startAt, dueAt, allDay, recurrence }: Partial<Task>) {
  if (startAt != null && dueAt != null && (dueAt < startAt || (!allDay && dueAt === startAt))) {
    return allDay ? 'End date must be on or after the start date.' : 'End time must be after the start time.';
  }
  if (recurrence && dueAt == null && startAt == null) return 'Repeating tasks need a date.';
  return null;
}

const editing = () => editor.value?.mode === 'new';

export function useTaskEntry(mode: false | 'quick' | 'details', back: () => void) {
  const [phone, setPhone] = useState(() => matchMedia(MOBILE_QUERY).matches);
  const active = !!mode && phone;
  useBackDismiss(active, back, mode === 'details' ? editing : undefined);

  // The mobile action bar unmounts its opener while a form is open.
  useEffect(() => {
    if (!active) return;
    return () => {
      requestAnimationFrame(() => {
        if (editing() || quickAddOpen.value || document.activeElement !== document.body) return;
        document.querySelector<HTMLElement>('[data-home-add], [data-mobile-actions] > button, [data-free-slot] button')?.focus({ preventScroll: true });
      });
    };
  }, [active]);

  useEffect(() => {
    const media = matchMedia(MOBILE_QUERY);
    const resize = () => setPhone(media.matches);
    media.addEventListener('change', resize);
    return () => media.removeEventListener('change', resize);
  }, []);
  useEntryViewport(active);
  return active;
}

export function useEntryViewport(active: boolean) {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!active || !viewport) return;
    const root = document.documentElement.style;
    const update = () => {
      root.setProperty('--entry-height', `${viewport.height}px`);
      root.setProperty('--entry-top', `${viewport.offsetTop}px`);
    };
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
      root.removeProperty('--entry-height');
      root.removeProperty('--entry-top');
    };
  }, [active]);
}
