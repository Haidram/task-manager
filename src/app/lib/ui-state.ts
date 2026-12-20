import { signal } from '@preact/signals';
import type { Task } from './types';

export type QuickReturn = { newCategoryName?: string; seed: string; draft: Partial<Task> };
export type EditorState = { mode: 'edit'; id: string } | { mode: 'new'; draft: Partial<Task>; inboxId?: string; quickReturn?: QuickReturn } | null;

export const editor = signal<EditorState>(null);
export const paletteOpen = signal(false);
export const quickAddOpen = signal(false);
export const quickAddSeed = signal('');
export const quickAddDraft = signal<Partial<Task>>({});
export const quickAddInboxId = signal<string | null>(null);
export const shortcutsOpen = signal(false);
export const planOpen = signal(false);
export const mobileNavOpen = signal(false);

export function openTask(id: string) {
  editor.value = { mode: 'edit', id };
  const url = new URL(window.location.href);
  url.searchParams.set('task', id);
  history.replaceState(null, '', url);
}

export function newTask(draft: Partial<Task> = {}, inboxId?: string, quickReturn?: QuickReturn) {
  editor.value = { mode: 'new', draft, inboxId, quickReturn };
}

export function returnToQuickAdd(value: QuickReturn) {
  editor.value = null;
  quickAddSeed.value = value.seed;
  quickAddDraft.value = value.draft;
  quickAddOpen.value = true;
}

export function closeEditor() {
  editor.value = null;
  const url = new URL(window.location.href);
  if (url.searchParams.has('task')) {
    url.searchParams.delete('task');
    history.replaceState(null, '', url);
  }
}

export function openQuickAdd(seed = '', draft: Partial<Task> = {}, inboxId: string | null = null) {
  quickAddSeed.value = seed;
  quickAddDraft.value = draft;
  quickAddInboxId.value = inboxId;
  quickAddOpen.value = true;
}

/** Read and write URL query params so views can be deep-linked. */
export function getParam(key: string, fallback = ''): string {
  if (typeof window === 'undefined') return fallback;
  return new URL(window.location.href).searchParams.get(key) ?? fallback;
}

export function setParams(params: Record<string, string | null>) {
  const url = new URL(window.location.href);
  for (const [k, v] of Object.entries(params)) {
    if (v == null || v === '') url.searchParams.delete(k);
    else url.searchParams.set(k, v);
  }
  history.replaceState(null, '', url);
}
