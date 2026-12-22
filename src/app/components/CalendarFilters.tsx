import { useMemo, useState } from 'preact/hooks';
import { calendarTasks, categoryOf, providerColor, providerName } from '../lib/calendar-view';
import type { CachedEvents } from '../lib/calendar-client';
import { accountDisplayLabel, calendarConnectUrl, type MailAccount } from '../lib/inbox';
import { liveTasks, state } from '../lib/store';
import { categoryColorVar, IconButton, Popover } from '../ui/primitives';
import { Icon } from '../ui/icons';
import './calendar.css';

type Preference = { hidden?: boolean; color?: string; label?: string };
type Preferences = Record<string, Preference>;

const COLOR_PRESETS = ['#15803d', '#0b7347', '#2563eb', '#5b45d6', '#dc2626', '#d97706', '#0891b2', '#64748b'];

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
  const storageKey = user ? `tm:calendar-display:${user}` : '';
  const saved = useMemo(() => (user && storageKey ? read(storageKey) : {}), [storageKey, user]);
  const [session, setSession] = useState({ storageKey: '', prefs: {} as Preferences });
  const prefs = user && session.storageKey === storageKey ? session.prefs : saved;
  function change(keys: string[], patch: Preference, only?: string) {
    const next = { ...prefs };
    if (only?.startsWith('category:')) next.tasks = { hidden: false };
    for (const key of keys) next[key] = { ...next[key], ...patch, ...(only ? { hidden: key !== only } : {}) };
    if (!storageKey) return;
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
        customized: !!(p?.label?.trim() || (p?.color && /^#[a-f0-9]{6}$/i.test(p.color))),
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

function Check({
  label,
  sublabel,
  keys,
  model,
  color,
  tinted = false,
  hideText = false,
}: {
  label: string;
  sublabel?: string;
  keys: string[];
  model: Display;
  color?: string;
  tinted?: boolean;
  hideText?: boolean;
}) {
  const count = keys.filter(model.visible).length;
  const checked = !!count && count === keys.length;
  const textStyle = tinted && color && checked ? { color: `var(--check-label-color, light-dark(color-mix(in srgb, ${color} 72%, #0f1c17), ${color}))` } : undefined;
  return (
    <label
      class={`flex min-h-9 min-w-0 cursor-pointer items-center gap-2.5 max-md:min-h-11 ${hideText ? '' : 'flex-1'}`}
      title={sublabel ? `${label} (${sublabel})` : label}
    >
      <input
        class="cal-check"
        style={color ? { '--mark': color } : undefined}
        type="checkbox"
        aria-label={label}
        disabled={!keys.length}
        checked={checked}
        ref={(el) => {
          if (el) el.indeterminate = count > 0 && count < keys.length;
        }}
        onChange={(e) => model.change(keys, { hidden: !e.currentTarget.checked })}
      />
      {!hideText && !tinted && color && <span class="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} aria-hidden="true" />}
      {!hideText && (
        <span class="min-w-0 flex-1">
          <span
            class={`cal-check-label block truncate leading-tight ${tinted && !checked ? 'text-secondary' : ''}`}
            style={textStyle}
          >
            {label}
          </span>
          {sublabel && <span class="block truncate text-xs font-normal leading-tight text-secondary">{sublabel}</span>}
        </span>
      )}
    </label>
  );
}

function Visibility({ model, errors, close }: { model: Display; errors: Record<string, string>; close: () => void }) {
  const { categories, counts, sources, visible, change, accounts, prefs } = model;
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({ tasks: true });
  const [editing, setEditing] = useState('');
  const cats = categories.map((c) => c.key);
  const keys = sources.map((c) => c.key);
  const tasksVisible = visible('tasks');
  const namedCatCount = state.value.categories.length;
  const expand = (key: string, name: string, text = '', accent = false) => (
    <button
      type="button"
      class={`cal-action ${accent ? 'cal-action--accent font-semibold text-accent hover:bg-accent-soft hover:text-accent' : ''}`}
      aria-label={`Expand or collapse ${name}`}
      aria-expanded={!collapsed[key]}
      onClick={() => setCollapsed({ ...collapsed, [key]: !collapsed[key] })}
    >
      {text && <span class={`text-xs tabular-nums ${accent ? '' : 'font-normal text-secondary'}`}>{text}</span>}
      <Icon name="chevronDown" size={14} />
    </button>
  );
  const only = (key: string, group: string[]) => (
    <button
      type="button"
      class="cal-action hover:bg-accent-soft hover:text-accent"
      onClick={() => {
        change(group, {}, key);
      }}
    >
      Only
    </button>
  );
  return (
    <>
      <div class="mx-auto mb-2.5 hidden h-1 w-10 shrink-0 rounded-full bg-mute/40 max-md:block" aria-hidden="true" />
      <div class="flex shrink-0 items-center gap-2 px-1.5 pt-0.5 pb-2 max-md:px-1 max-md:pb-3">
        <strong class="min-w-0 flex-1 text-[17px] font-bold tracking-[-0.015em] max-md:text-[22px] max-[359px]:text-[19px]">Calendar visibility</strong>
        <button
          type="button"
          class="cal-action cal-action--accent text-secondary hover:bg-hover hover:text-ink max-md:text-[13px] max-md:font-semibold max-md:text-accent max-md:hover:bg-accent-soft max-md:hover:text-accent"
          onClick={() => change(['tasks', ...keys, ...cats], { hidden: false })}
        >
          Show all
        </button>
        <IconButton icon="x" size="sm" label="Close calendar visibility" class="max-md:-mr-1.5 max-md:size-11" onClick={close} />
      </div>
      <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain py-1 max-md:px-0.5">
        <div class="cal-row font-semibold max-md:text-[15px]">
          <Check label="My tasks" keys={['tasks']} model={model} />
          {expand('tasks', 'Categories', `${namedCatCount} ${namedCatCount === 1 ? 'category' : 'categories'}`, true)}
        </div>
        {!collapsed.tasks && (
          <div class="mt-0.5 mb-2 ml-3 border-l border-divider pl-2" data-muted={!tasksVisible || undefined}>
            <div class="cal-row">
              <Check label="All categories" keys={cats} model={model} />
              <button type="button" class="cal-action" onClick={() => change(['tasks', ...cats], { hidden: false })}>
                Reset
              </button>
            </div>
            <div class={tasksVisible ? '' : 'opacity-55'}>
              {categories.map((c) => (
                <div class="cal-row" key={c.key}>
                  <Check label={c.name} color={c.color} keys={[c.key]} model={model} tinted />
                  <span class="shrink-0 text-xs text-secondary tabular-nums">{counts.get(c.key) ?? 0}</span>
                  {only(c.key, cats)}
                </div>
              ))}
            </div>
          </div>
        )}
        {accounts.length === 0 && (
          <p class="mx-1 mt-2 mb-1 rounded-[10px] border border-divider bg-panel px-3 py-2.5 text-xs leading-relaxed text-secondary">
            Connect Google or Outlook in Settings to view external calendars alongside your tasks.
          </p>
        )}
        {(['google', 'microsoft'] as const).map((provider) => {
          const group = accounts.filter((a) => a.provider === provider);
          if (!group.length) return null;
          const all = sources.filter((c) => c.account.provider === provider).map((c) => c.key);
          const name = providerName(provider);
          const pColor = providerColor(provider);
          return (
            <section key={provider} class="mt-2 border-t border-divider pt-2 max-md:mt-3 max-md:pt-3">
              <div class="cal-row min-h-8">
                <Check label={name} keys={all} model={model} color={pColor} hideText />
                <span
                  class="min-w-0 flex-1 truncate text-[11px] font-bold tracking-[0.06em] uppercase max-md:text-[15px] max-md:tracking-[-0.01em] max-md:normal-case max-md:text-ink!"
                  style={{ color: `light-dark(color-mix(in srgb, ${pColor} 78%, #0f1c17), ${pColor})` }}
                >
                  {name}
                </span>
                {expand(provider, name, `${all.filter(visible).length} visible`)}
              </div>
              {!collapsed[provider] &&
                group.map((a) => {
                  const list = sources.filter((c) => c.account.id === a.id);
                  const accountLabel = accountDisplayLabel(a);
                  return (
                    <div key={a.id} class="mt-1 mb-2 max-md:mb-3">
                      <div class="flex min-h-9 items-center gap-2 px-1.5">
                        <span class="min-w-0 flex-1 truncate text-[13px] font-normal text-secondary md:hidden" title={a.email}>
                          <span class="font-medium text-secondary">{accountLabel}</span> · {a.email}
                        </span>
                        <span class="hidden min-w-0 max-w-[46%] shrink truncate text-[14px] font-semibold text-ink md:inline" title={accountLabel}>
                          {accountLabel}
                        </span>
                        <span class="hidden min-w-0 flex-1 truncate text-right text-xs text-secondary md:inline" title={a.email}>
                          {a.email}
                        </span>
                        {expand(a.id, a.email)}
                      </div>
                      {(errors[a.id] || !a.calendarAuthorized) && (
                        <div class="mx-1.5 my-1 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-[8px] bg-danger-soft px-2.5 py-2 text-xs text-danger [overflow-wrap:anywhere]">
                          <Icon name="alert" size={13} class="shrink-0" />
                          <span class="min-w-0 flex-1">{errors[a.id] || 'Calendar access needs to be reauthorized.'}</span>
                          <a href={calendarConnectUrl(a)} class="font-semibold underline underline-offset-2">
                            Reconnect calendar
                          </a>
                        </div>
                      )}
                      {!collapsed[a.id] && list.length === 0 && (
                        <p class="px-4 py-1.5 text-xs text-mute">No calendars found for this account.</p>
                      )}
                      {!collapsed[a.id] &&
                        list.map((c) => (
                          <div key={c.key} class="pl-3 max-md:pl-1.5">
                            <div class="cal-row min-h-9 max-md:text-[15px] max-md:font-medium">
                              <Check label={c.label} color={c.color} keys={[c.key]} model={model} tinted />
                              {only(c.key, keys)}
                              <button
                                type="button"
                                aria-expanded={editing === c.key}
                                aria-label={`Customize ${c.label}`}
                                class="cal-action cal-overflow max-md:-ml-1"
                                onClick={() => setEditing(editing === c.key ? '' : c.key)}
                              >
                                <Icon name="more" size={16} />
                              </button>
                            </div>
                            {editing === c.key && (
                              <div class="mx-1 mb-1.5 space-y-2 rounded-[10px] border border-divider bg-panel p-2.5">
                                <div class="flex items-center gap-2">
                                  <input
                                    class="h-9 min-w-0 flex-1 rounded-[8px] border border-divider bg-elevated px-2.5 text-[13px] text-ink placeholder:text-mute"
                                    aria-label="Display label"
                                    placeholder={c.name}
                                    value={prefs[c.key]?.label ?? ''}
                                    onInput={(e) => change([c.key], { label: e.currentTarget.value })}
                                  />
                                  <input
                                    type="color"
                                    aria-label="Calendar color"
                                    class="size-9 shrink-0 cursor-pointer rounded-[8px] border border-divider bg-elevated p-0.5"
                                    value={c.color}
                                    onInput={(e) => change([c.key], { color: e.currentTarget.value })}
                                  />
                                </div>
                                <div class="flex items-center justify-between gap-2">
                                  <fieldset class="flex flex-wrap items-center gap-1.5">
                                    <legend class="sr-only">Color presets</legend>
                                    {COLOR_PRESETS.map((hex) => (
                                      <button
                                        key={hex}
                                        type="button"
                                        aria-label={`Set color ${hex}`}
                                        class={`size-5 rounded-full border transition-transform hover:scale-110 ${c.color.toLowerCase() === hex ? 'border-ink ring-1 ring-ink' : 'border-transparent'}`}
                                        style={{ backgroundColor: hex }}
                                        onClick={() => change([c.key], { color: hex })}
                                      />
                                    ))}
                                  </fieldset>
                                  <div class="flex shrink-0 items-center gap-1">
                                    {c.customized && (
                                      <button
                                        type="button"
                                        class="cal-action"
                                        onClick={() => change([c.key], { label: '', color: undefined })}
                                      >
                                        Reset
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      class="cal-action"
                                      onClick={() => change([c.key], { hidden: visible(c.key) })}
                                    >
                                      {visible(c.key) ? 'Hide' : 'Show'}
                                    </button>
                                  </div>
                                </div>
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
      <div class="shrink-0 space-y-2.5 border-t border-divider pt-3 max-md:px-1 max-md:pb-[max(0.5rem,env(safe-area-inset-bottom))]">
        <a
          class="flex h-10 w-full items-center justify-center gap-1.5 rounded-[10px] border border-divider bg-panel text-[13px] font-semibold text-ink transition-colors hover:bg-hover max-md:h-11 max-md:rounded-[12px] max-md:text-[14px]"
          href="/app/settings"
        >
          <span>Manage connected accounts</span>
          <Icon name="chevronRight" size={15} class="text-secondary" />
        </a>
        <button
          type="button"
          class="hidden h-12 w-full items-center justify-center rounded-[12px] bg-brand text-[15px] font-semibold text-on-inverse transition-colors hover:bg-brand-hover active:scale-[0.99] max-md:flex"
          onClick={close}
        >
          Done
        </button>
        <p class="px-0.5 text-[11px] text-secondary max-md:hidden">Visibility changes apply immediately.</p>
      </div>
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
      width={396}
      label="Calendar visibility"
      panelClass="cal-panel"
      trigger={(props) => (
        <button
          type="button"
          class="cal-trigger max-md:rounded-[12px] max-md:border-transparent max-md:bg-accent-soft max-md:px-3.5 max-md:text-[14px] max-md:font-semibold max-md:text-accent max-md:hover:bg-accent-soft/80"
          {...props}
        >
          <Icon name="calendar" size={15} class="text-secondary max-md:hidden" />
          <span>Calendars</span>
          <span class="rounded-full bg-accent-soft px-2 py-0.5 text-xs font-semibold text-accent tabular-nums max-md:bg-transparent max-md:px-0 max-md:text-[14px]">
            {model.active.length}
          </span>
          <Icon name="chevronDown" size={14} class="text-secondary max-md:text-accent" />
        </button>
      )}
    >
      {(close) => <Visibility model={model} errors={errors} close={close} />}
    </Popover>
  );
}
