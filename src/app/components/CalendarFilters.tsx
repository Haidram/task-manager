import { useMemo, useState } from 'preact/hooks';
import { calendarTasks, categoryOf, providerColor, providerName } from '../lib/calendar-view';
import type { CachedEvents } from '../lib/calendar-client';
import { calendarConnectUrl, type MailAccount } from '../lib/inbox';
import { liveTasks, state } from '../lib/store';
import { categoryColorVar, IconButton, Popover } from '../ui/primitives';
import { Icon } from '../ui/icons';
import './calendar.css';

type Preference = { hidden?: boolean; color?: string; label?: string };
type Preferences = Record<string, Preference>;
function read(key: string): Preferences {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? '{}');
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}
const categoryKey = (id?: string) => `category:${id ?? ''}`;
export function useDisplay(user: string | null, accounts: MailAccount[], results: Record<string, CachedEvents>, start: number, end: number) {
  const storageKey = `tm:calendar-display:${user}`;
  const saved = useMemo(() => (user ? read(storageKey) : {}), [storageKey, user]);
  const [session, setSession] = useState({ storageKey: '', prefs: {} as Preferences });
  const prefs = session.storageKey === storageKey ? session.prefs : saved;
  function change(keys: string[], patch: Preference, only?: string) {
    const next = { ...prefs };
    if (only?.startsWith('category:')) next.tasks = { hidden: false };
    for (const key of keys) next[key] = { ...next[key], ...patch, ...(only ? { hidden: key !== only } : {}) };
    setSession({ storageKey, prefs: next });
    if (user)
      try {
        localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        /* In-memory preferences still work. */
      }
  }
  const visible = (key: string) => !prefs[key]?.hidden;
  const sources = accounts.flatMap((a) =>
    (results[a.id]?.calendars ?? []).map((c) => {
      const key = JSON.stringify([a.provider, a.id, c.id]);
      const p = prefs[key];
      return {
        key,
        account: a,
        id: c.id,
        name: c.name,
        label: (typeof p?.label === 'string' && p.label.trim()) || c.name,
        color: p?.color && /^#[a-f0-9]{6}$/i.test(p.color) ? p.color : providerColor(a.provider),
      };
    }),
  );
  const active = sources.filter((c) => visible(c.key));
  const lookup = new Map(active.map((c) => [c.key, c]));
  const events = accounts.flatMap((a) =>
    (results[a.id]?.events ?? []).flatMap((e) => {
      const source = lookup.get(JSON.stringify([a.provider, a.id, e.calendarId]));
      return source ? [{ ...e, label: source.label, color: source.color }] : [];
    }),
  );
  const counts = new Map<string, number>();
  const internal = liveTasks.value.filter((t) => {
    const key = categoryKey(categoryOf(t)?.id);
    const date = t.startAt ?? t.dueAt;
    if (date != null && date >= start && date < end) counts.set(key, (counts.get(key) ?? 0) + 1);
    return visible('tasks') && visible(key);
  });
  const categories = [...state.value.categories, undefined].map((c) => ({
    key: categoryKey(c?.id),
    name: c?.name ?? 'Uncategorised',
    color: categoryColorVar(c),
  }));
  return { internal, external: calendarTasks(events, start, end), categories, counts, sources, active, visible, change, accounts, prefs };
}
type Display = ReturnType<typeof useDisplay>;
function Check({ label, keys, model, color }: { label: string; keys: string[]; model: Display; color?: string }) {
  const count = keys.filter(model.visible).length;
  return (
    <label class="flex min-h-10 min-w-0 flex-1 cursor-pointer items-center gap-2 max-md:min-h-11" title={label}>
      <input
        class="cal-check"
        type="checkbox"
        aria-label={label}
        disabled={!keys.length}
        checked={!!count && count === keys.length}
        ref={(el) => {
          if (el) el.indeterminate = count > 0 && count < keys.length;
        }}
        onChange={(e) => model.change(keys, { hidden: !e.currentTarget.checked })}
      />
      {color && <span class="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />}
      <span class="truncate">{label}</span>
    </label>
  );
}
function Visibility({ model, errors, close }: { model: Display; errors: Record<string, string>; close: () => void }) {
  const { categories, counts, sources, visible, change, accounts, prefs } = model;
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({ tasks: true });
  const [editing, setEditing] = useState('');
  const cats = categories.map((c) => c.key);
  const keys = sources.map((c) => c.key);
  const expand = (key: string, name: string, text = '') => (
    <button
      type="button"
      class="cal-action"
      aria-label={`Expand or collapse ${name}`}
      aria-expanded={!collapsed[key]}
      onClick={() => setCollapsed({ ...collapsed, [key]: !collapsed[key] })}
    >
      {text}
      <Icon name="chevronDown" size={16} />
    </button>
  );
  const only = (key: string, group: string[]) => (
    <button
      type="button"
      class="cal-action"
      onClick={() => {
        change(group, {}, key);
      }}
    >
      Only
    </button>
  );
  return (
    <>
      <div class="cal-row shrink-0 border-b border-divider">
        <strong class="flex-1">Calendar visibility</strong>
        <button type="button" class="cal-action" onClick={() => change(['tasks', ...keys, ...cats], { hidden: false })}>
          Show all
        </button>
        <IconButton icon="x" label="Close calendar visibility" onClick={close} />
      </div>
      <div class="min-h-0 overflow-y-auto overscroll-contain">
        <div class="cal-row">
          <Check label="My tasks" keys={['tasks']} model={model} />
          {expand('tasks', 'Categories', 'Categories')}
        </div>
        {!collapsed.tasks && (
          <div class="pl-4">
            <div class="cal-row">
              <Check label="All categories" keys={cats} model={model} />
              <button type="button" class="cal-action" onClick={() => change(['tasks', ...cats], { hidden: false })}>
                Reset
              </button>
            </div>
            {categories.map((c) => (
              <div class="cal-row" key={c.key}>
                <Check label={c.name} color={c.color} keys={[c.key]} model={model} />
                <span class="text-xs text-secondary">{counts.get(c.key) ?? 0}</span>
                {only(c.key, cats)}
              </div>
            ))}
          </div>
        )}
        {(['google', 'microsoft'] as const).map((provider) => {
          const group = accounts.filter((a) => a.provider === provider);
          if (!group.length) return null;
          const all = sources.filter((c) => c.account.provider === provider).map((c) => c.key);
          const name = providerName(provider);
          return (
            <section key={provider} class="border-t border-divider">
              <div class="cal-row text-xs font-semibold uppercase">
                <Check label={name} model={model} keys={all} />
                {expand(provider, name, `${all.filter(visible).length} visible`)}
              </div>
              {!collapsed[provider] &&
                group.map((a) => {
                  const list = sources.filter((c) => c.account.id === a.id);
                  return (
                    <div key={a.id}>
                      <div class="cal-row">
                        <Check label={a.email.split('@')[0] || a.email} model={model} keys={list.map((c) => c.key)} />
                        <span class="max-w-[48%] truncate text-xs text-secondary" title={a.email}>
                          {a.email}
                        </span>
                        {expand(a.id, a.email)}
                      </div>
                      {(errors[a.id] || !a.calendarAuthorized) && (
                        <p class="px-2 text-xs text-danger [overflow-wrap:anywhere]">
                          {errors[a.id]}{' '}
                          <a href={calendarConnectUrl(a)} class="underline">
                            Reconnect calendar
                          </a>
                        </p>
                      )}
                      {!collapsed[a.id] &&
                        list.map((c) => (
                          <div key={c.key} class="pl-4">
                            <div class="cal-row">
                              <Check label={c.label} color={c.color} model={model} keys={[c.key]} />
                              {only(c.key, keys)}
                              <button
                                type="button"
                                aria-expanded={editing === c.key}
                                aria-label={`Customize ${c.label}`}
                                class="cal-action cal-overflow"
                                onClick={() => setEditing(editing === c.key ? '' : c.key)}
                              >
                                <Icon name="more" size={18} />
                              </button>
                            </div>
                            {editing === c.key && (
                              <div class="cal-row bg-panel">
                                <input
                                  class="h-10 min-w-0 flex-1 rounded-md border border-divider px-2"
                                  aria-label="Display label"
                                  placeholder={c.name}
                                  value={prefs[c.key]?.label ?? ''}
                                  onInput={(e) => change([c.key], { label: e.currentTarget.value })}
                                />
                                <input
                                  type="color"
                                  aria-label="Calendar color"
                                  class="size-10"
                                  value={c.color}
                                  onInput={(e) => change([c.key], { color: e.currentTarget.value })}
                                />
                                <button type="button" class="cal-action" onClick={() => change([c.key], { hidden: visible(c.key) })}>
                                  {visible(c.key) ? 'Hide' : 'Show'}
                                </button>
                              </div>
                            )}
                          </div>
                        ))}
                    </div>
                  );
                })}
            </section>
          );
        })}
      </div>
      <a class="cal-row shrink-0 border-t border-divider font-medium" href="/app/settings">
        Manage connected accounts →
      </a>
    </>
  );
}
export function SourceButton({ model, errors }: { model: Display; errors: Record<string, string> }) {
  return (
    <Popover
      kind="dialog"
      sheetQuery="(max-width: 767px)"
      sheet
      align="start"
      width={408}
      label="Calendar visibility"
      panelClass="cal-panel"
      trigger={(props) => (
        <button type="button" class="cal-trigger" {...props}>
          <Icon name="calendar" size={16} /> Calendars <span class="rounded-full bg-accent-soft px-2 text-xs">{model.active.length}</span>
          <Icon name="chevronDown" size={16} />
        </button>
      )}
    >
      {(close) => <Visibility model={model} errors={errors} close={close} />}
    </Popover>
  );
}
