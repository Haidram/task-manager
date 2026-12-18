import type { ButtonHTMLAttributes, ComponentChildren, JSX } from 'preact';
import { createPortal } from 'preact/compat';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Category, CategoryColor, Member, Priority, Status, Task } from '../lib/types';
import { PRIORITY_LABEL, STATUS_LABEL } from '../lib/types';
import { Icon, type IconName } from './icons';

/** Preact 11 no longer appends "px" to numeric style values, so lengths must be strings. */
export const px = (n: number) => `${n}px`;

/** Tracks a CSS media query, e.g. useMedia('(max-width: 767px)'). */
export function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMatches(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return matches;
}

/* ---------------- Buttons ---------------- */

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';
type Size = 'sm' | 'md';

const VARIANT: Record<Variant, string> = {
  primary: 'bg-brand text-on-inverse hover:bg-brand-hover active:bg-brand-hover shadow-[0_1px_2px_rgb(0_0_0/0.15)]',
  secondary: 'bg-elevated text-ink border border-divider hover:bg-hover active:bg-hover',
  ghost: 'text-secondary hover:bg-hover hover:text-ink active:bg-hover',
  danger: 'bg-danger text-white hover:opacity-90 active:opacity-80',
};
const SIZE: Record<Size, string> = {
  sm: 'h-8 px-3 text-[13px] gap-1.5',
  md: 'h-10 px-4 text-sm gap-2',
};

export function buttonClass(variant: Variant = 'secondary', size: Size = 'md', extra = '') {
  return `inline-flex items-center justify-center rounded-sm font-medium whitespace-nowrap select-none transition-[background-color,opacity,color,border-color] duration-150 disabled:opacity-50 disabled:pointer-events-none ${VARIANT[variant]} ${SIZE[size]} ${extra}`;
}

export function Button({
  variant = 'secondary',
  size = 'md',
  icon,
  class: cls = '',
  children,
  type = 'button',
  ...rest
}: {
  variant?: Variant;
  size?: Size;
  icon?: IconName;
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type={type} class={buttonClass(variant, size, String(cls))} {...rest}>
      {icon && <Icon name={icon} size={size === 'sm' ? 14 : 16} />}
      {children}
    </button>
  );
}

export function IconButton({
  icon,
  label,
  size = 'md',
  class: cls = '',
  ...rest
}: {
  icon: IconName;
  label: string;
  size?: Size;
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  const dim = size === 'sm' ? 'size-8' : 'size-10';
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      class={`inline-flex ${dim} items-center justify-center rounded-sm text-secondary transition-colors hover:bg-hover hover:text-ink ${cls}`}
      {...rest}
    >
      <Icon name={icon} size={size === 'sm' ? 15 : 17} />
    </button>
  );
}

export function Kbd({ children }: { children: ComponentChildren }) {
  return (
    <kbd class="inline-flex h-5 min-w-5 items-center justify-center rounded-md border border-divider bg-hover px-1.5 font-sans text-[11px] font-medium text-secondary">
      {children}
    </kbd>
  );
}

/* ---------------- Dialog ---------------- */

export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  size = 'md',
  hideTitle = false,
  className = '',
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: ComponentChildren;
  footer?: ComponentChildren;
  size?: 'sm' | 'md' | 'lg';
  hideTitle?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const descId = useId();

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      opener.current = document.activeElement as HTMLElement | null;
      d.showModal();
    } else if (!open && d.open) {
      d.close();
      opener.current?.focus?.();
    }
  }, [open]);

  useEffect(
    () => () => {
      if (ref.current?.open) opener.current?.focus?.();
    },
    [],
  );

  const width = { sm: 'max-w-md', md: 'max-w-xl', lg: 'max-w-3xl' }[size];
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: backdrop click only; Escape is handled by the native dialog cancel event.
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      aria-modal="true"
      aria-describedby={description ? descId : undefined}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
      class={`m-auto max-h-[min(88dvh,860px)] w-[calc(100%-1.5rem)] ${width} overflow-hidden rounded-md border border-divider bg-elevated p-0 shadow-float backdrop:animate-fade-in open:animate-pop-in ${className}`}
    >
      {open && (
        <div class={`flex ${className.includes('task-details-dialog') || className.includes('quick-add-dialog') ? 'h-full' : ''} ${className.includes('task-details-dialog') ? 'max-h-full' : 'max-h-[min(88dvh,860px)]'} flex-col`}>
        <div class={`${hideTitle ? 'sr-only' : `flex items-start justify-between gap-4 ${className.includes('quick-add-dialog') ? 'px-6 pt-5' : 'border-b border-divider px-5 py-4'}`} ${className.includes('quick-add-dialog') ? 'shrink-0' : ''}`}>
            <div class="min-w-0">
              <h2 id={titleId} class={`${className.includes('quick-add-dialog') || className.includes('task-details-dialog') ? 'text-[22px] font-bold' : 'text-base font-semibold'} tracking-tight`}>
                {title}
              </h2>
              {description && (
                <p id={descId} class="mt-1 text-sm text-secondary">
                  {description}
                </p>
              )}
            </div>
            {!hideTitle && (className.includes('quick-add-dialog')
              ? <button type="button" aria-label="Close" onClick={onClose} class="-mr-1.5 inline-flex size-8 items-center justify-center rounded-sm text-ink hover:bg-hover"><Icon name="x" size={20} /></button>
              : <IconButton icon="x" label="Close" size="sm" onClick={onClose} />)}
          </div>
          <div class={`min-h-0 flex-1 overflow-y-auto overscroll-contain ${className.includes('quick-add-dialog') ? 'h-full' : ''}`}>{children}</div>
          {footer && <div class="flex flex-wrap items-center justify-end gap-2 border-t border-divider px-5 py-3">{footer}</div>}
        </div>
      )}
    </dialog>
  );
}

export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  body: string;
  confirmLabel: string;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      size="sm"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="danger"
            onClick={() => {
              onConfirm();
              onClose();
            }}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <p class="px-5 py-4 text-sm text-secondary">{body}</p>
    </Dialog>
  );
}

/* ---------------- Popover / menu ---------------- */

export function Popover({
  trigger,
  children,
  align = 'end',
  width = 220,
  label,
}: {
  trigger: (props: { onClick: () => void; 'aria-expanded': boolean; 'aria-haspopup': 'menu' | 'dialog'; ref: (el: HTMLElement | null) => void }) => JSX.Element;
  children: (close: () => void) => ComponentChildren;
  align?: 'start' | 'end';
  width?: number;
  label: string;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{
    top: number;
    left: number;
    maxH: number;
    width: number;
  } | null>(null);
  const [host, setHost] = useState<Element | null>(null);
  const triggerEl = useRef<HTMLElement | null>(null);
  const panel = useRef<HTMLDivElement>(null);

  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) triggerEl.current?.focus();
  };

  const place = () => {
    const r = triggerEl.current?.getBoundingClientRect();
    if (!r) return;
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    // Never wider than the viewport, and always fully on screen.
    const w = Math.min(width, vw - 16);
    let left = align === 'end' ? r.right - w : r.left;
    left = Math.max(8, Math.min(left, vw - w - 8));
    const below = vh - r.bottom - 12;
    const above = r.top - 12;
    if (below < 240 && above > below) {
      setPos({ top: -1, left, maxH: Math.min(420, above), width: w });
      requestAnimationFrame(() => {
        const h = panel.current?.offsetHeight ?? 0;
        setPos({
          top: Math.max(8, r.top - h - 6),
          left,
          maxH: Math.min(420, above),
          width: w,
        });
      });
    } else setPos({ top: r.bottom + 6, left, maxH: Math.min(420, below), width: w });
  };

  useLayoutEffect(() => {
    if (!open) return;
    place();
    const first = panel.current?.querySelector<HTMLElement>('[role="menuitem"],[role="menuitemradio"],button,input,a');
    first?.focus();
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!panel.current?.contains(t) && !triggerEl.current?.contains(t)) close(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // Also cancel the default so an enclosing modal <dialog> stays open: Escape closes only the panel.
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    };
    const onScroll = (e: Event) => {
      if (panel.current?.contains(e.target as Node)) return;
      close(false);
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onScroll);
    document.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onScroll);
      document.removeEventListener('scroll', onScroll, true);
    };
  }, [open]);

  const onPanelKey = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const items = [...(panel.current?.querySelectorAll<HTMLElement>('[role="menuitem"],[role="menuitemradio"]') ?? [])];
    if (!items.length) return;
    e.preventDefault();
    const i = items.indexOf(document.activeElement as HTMLElement);
    const next = e.key === 'ArrowDown' ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
    items[next]?.focus();
  };

  return (
    <>
      {trigger({
        onClick: () => {
          // Render at the top level (or inside the open modal dialog, which makes everything else inert),
          // so ancestors with transforms or backdrop filters can't offset the fixed-position panel.
          setHost(triggerEl.current?.closest('dialog[open]') ?? document.body);
          setOpen((o) => !o);
        },
        'aria-expanded': open,
        'aria-haspopup': 'menu',
        ref: (el) => {
          triggerEl.current = el;
        },
      })}
      {open &&
        host &&
        createPortal(
          <div
            ref={panel}
            role="menu"
            aria-label={label}
            tabIndex={-1}
            onKeyDown={onPanelKey}
            style={{
              top: px(pos?.top ?? -9999),
              left: px(pos?.left ?? -9999),
              width: px(pos?.width ?? width),
              maxHeight: pos ? px(pos.maxH) : undefined,
              visibility: pos && pos.top >= 0 ? 'visible' : 'hidden',
            }}
            class="fixed z-50 animate-pop-in overflow-y-auto overscroll-contain rounded-md border border-divider bg-elevated p-1 shadow-float"
          >
            {children(() => close())}
          </div>,
          host,
        )}
    </>
  );
}

export function MenuItem({
  icon,
  children,
  onSelect,
  danger,
  checked,
  hint,
}: {
  icon?: IconName;
  children: ComponentChildren;
  onSelect: () => void;
  danger?: boolean;
  checked?: boolean;
  hint?: ComponentChildren;
}) {
  return (
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: role is menuitemradio whenever aria-checked is set.
    <button
      type="button"
      role={checked === undefined ? 'menuitem' : 'menuitemradio'}
      aria-checked={checked}
      onClick={onSelect}
      class={`flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm transition-colors hover:bg-hover focus-visible:bg-hover focus-visible:outline-none ${danger ? 'text-danger' : 'text-ink'}`}
    >
      {icon && <Icon name={icon} size={15} class={danger ? '' : 'text-secondary'} />}
      <span class="min-w-0 flex-1 truncate">{children}</span>
      {hint}
      {checked && <Icon name="check" size={14} class="text-ink" />}
    </button>
  );
}

export function MenuLabel({ children }: { children: ComponentChildren }) {
  return <div class="px-2 pt-2 pb-1 eyebrow">{children}</div>;
}

export function MenuSeparator() {
  return <hr class="my-1 border-divider" />;
}

/* ---------------- Badges & tags ---------------- */

const PRIORITY_STYLE: Record<Priority, string> = {
  urgent: 'bg-danger-soft text-danger',
  high: 'bg-warning-soft text-warning',
  medium: 'bg-accent-soft text-accent',
  low: 'bg-hover text-secondary',
};

export function PriorityBadge({ priority, compact = false }: { priority: Priority; compact?: boolean }) {
  return (
    <span class={`inline-flex h-5 items-center gap-1 rounded px-1.5 text-xs font-medium ${PRIORITY_STYLE[priority]}`}>
      <Icon name="flag" size={11} />
      {compact ? PRIORITY_LABEL[priority].slice(0, 1) : PRIORITY_LABEL[priority]}
      {compact && <span class="sr-only">{PRIORITY_LABEL[priority].slice(1)} priority</span>}
    </span>
  );
}

export const CATEGORY_DOT: Record<CategoryColor, string> = {
  blue: 'bg-[var(--category-work)]',
  violet: 'bg-[var(--category-product)]',
  teal: 'bg-accent',
  pink: 'bg-[var(--priority-high)]',
  amber: 'bg-[var(--category-personal)]',
  gray: 'bg-secondary',
};

/** The CSS colour of a category, from its stored colour, so every view agrees with the sidebar and Settings. */
export const CATEGORY_COLOR: Record<CategoryColor, string> = {
  blue: 'var(--category-work)',
  violet: 'var(--category-product)',
  teal: 'var(--accent)',
  pink: 'var(--priority-high)',
  amber: 'var(--category-personal)',
  gray: 'var(--secondary)',
};

export function categoryColorVar(category: Category | undefined | null): string {
  return category ? CATEGORY_COLOR[category.color] : 'var(--mute)';
}

export function CategoryTag({ category }: { category: Category | undefined | null }) {
  return (
    <span class="inline-flex min-w-0 items-center gap-1.5 text-xs text-secondary">
      <span class={`size-2 shrink-0 rounded-full ${category ? CATEGORY_DOT[category.color] : 'border border-mute'}`} aria-hidden="true" />
      <span class="truncate">{category?.name ?? 'Uncategorised'}</span>
    </span>
  );
}

const AVATAR_BG = ['bg-accent-soft text-accent', 'bg-violet-soft text-violet', 'bg-warning-soft text-warning', 'bg-danger-soft text-danger', 'bg-hover text-ink'];

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? '?') + (parts.length > 1 ? (parts.at(-1)?.[0] ?? '') : '')).toUpperCase();
}

export function Avatar({ member, size = 22 }: { member: Member | undefined; size?: number }) {
  const name = member?.name ?? 'Unassigned';
  let h = 0;
  for (const ch of member?.id ?? '') h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return (
    <span
      class={`inline-flex shrink-0 items-center justify-center rounded-full font-medium ${AVATAR_BG[h % AVATAR_BG.length]}`}
      style={{
        width: px(size),
        height: px(size),
        fontSize: px(Math.round(size * 0.42)),
      }}
      title={name}
      aria-hidden="true"
    >
      {initials(name)}
    </span>
  );
}

export function StatusDot({ status }: { status: Status }) {
  const cls = {
    todo: 'border-[1.5px] border-mute',
    in_progress: 'border-[1.5px] border-accent bg-[conic-gradient(var(--accent)_0_50%,transparent_50%_100%)]',
    done: 'bg-ink',
  }[status];
  return (
    <span class="inline-flex items-center gap-1.5 text-xs text-secondary">
      <span class={`size-2.5 rounded-full ${cls}`} aria-hidden="true" />
      {STATUS_LABEL[status]}
    </span>
  );
}

const RING: Record<Priority, string> = {
  urgent: 'border-danger',
  high: 'border-warning',
  medium: 'border-accent',
  low: 'border-mute',
};

/**
 * Completion checkbox. The ring colour shows priority (or is neutral where a priority column sits beside it);
 * dashed means perpetual or blocked.
 */
export function CompleteToggle({ task, onToggle, blocked, neutral = false }: { task: Task; onToggle: () => void; blocked?: boolean; neutral?: boolean }) {
  const done = task.status === 'done';
  const perpetual = task.type === 'perpetual';
  const label = perpetual ? `Log completion of “${task.title}”` : done ? `Reopen “${task.title}”` : `Complete “${task.title}”`;
  return (
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: role is checkbox whenever aria-checked is set.
    <button
      type="button"
      role={perpetual ? undefined : 'checkbox'}
      aria-checked={perpetual ? undefined : done}
      aria-label={label}
      title={blocked ? 'Blocked by a dependency' : label}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      class={`group/check relative inline-flex size-5 shrink-0 items-center justify-center rounded-full border-2 transition-[background-color,border-color,transform] duration-150 active:scale-90 ${
        done ? 'border-brand bg-brand text-on-inverse' : `${neutral ? 'border-secondary' : RING[task.priority]} ${blocked || perpetual ? 'border-dashed' : ''} hover:bg-hover`
      }`}
    >
      <Icon name="check" size={13} class={done ? '' : 'opacity-0 transition-opacity group-hover/check:opacity-50'} />
    </button>
  );
}

export function ProgressBar({ percent, label }: { percent: number; label: string }) {
  return (
    <div class="flex items-center gap-2">
      <div class="h-1.5 w-20 overflow-hidden rounded-full bg-hover" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
        <div class="h-full rounded-full bg-brand transition-[width] duration-300" style={{ width: `${percent}%` }} />
      </div>
      <span class="text-xs tabular-nums text-mute">{percent}%</span>
    </div>
  );
}

/* ---------------- Layout bits ---------------- */

export function EmptyState({ icon, title, body, action }: { icon: IconName; title: string; body: string; action?: ComponentChildren }) {
  return (
    <div class="flex flex-col items-center justify-center gap-3 px-6 py-12 text-center">
      <span class="inline-flex size-11 items-center justify-center rounded-full bg-accent-soft text-accent">
        <Icon name={icon} size={18} />
      </span>
      <div>
        <p class="text-sm font-medium">{title}</p>
        <p class="mt-1 max-w-sm text-sm text-secondary text-pretty">{body}</p>
      </div>
      {action}
    </div>
  );
}

export function Card({ children, class: cls = '' }: { children: ComponentChildren; class?: string }) {
  return <section class={`rounded-lg border border-divider bg-elevated ${cls}`}>{children}</section>;
}

export function CardHeader({ title, action, eyebrow }: { title: string; action?: ComponentChildren; eyebrow?: string }) {
  return (
    <div class="flex items-center justify-between gap-3 border-b border-divider px-5 py-4">
      <div class="min-w-0">
        {eyebrow && <p class="eyebrow">{eyebrow}</p>}
        <h2 class="truncate text-[17px] font-bold tracking-[-0.02em]">{title}</h2>
      </div>
      {action}
    </div>
  );
}

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: ComponentChildren }) {
  return (
    <div class="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div class="min-w-0">
        <h1 class="text-[26px] font-bold tracking-[-0.03em] sm:text-[30px]">{title}</h1>
        {description && <p class="mt-1 text-sm text-secondary">{description}</p>}
      </div>
      {actions && <div class="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  className = '',
  optionClassName = '',
}: {
  value: T;
  options: { value: T; label: string; icon?: IconName }[];
  onChange: (v: T) => void;
  label: string;
  className?: string;
  optionClassName?: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} class={`inline-flex h-10 items-center rounded-sm border border-divider bg-elevated p-1 ${className}`}>
      {options.map((o) => (
        // biome-ignore lint/a11y/useSemanticElements: styled segmented control implementing the ARIA radio pattern with roving focus.
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
            e.preventDefault();
            const i = options.findIndex((x) => x.value === value);
            const n = options[(i + (e.key === 'ArrowRight' ? 1 : -1) + options.length) % options.length];
            if (n) onChange(n.value);
            const group = (e.currentTarget as HTMLElement).parentElement;
            requestAnimationFrame(() => group?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus());
          }}
          tabIndex={value === o.value ? 0 : -1}
          class={`inline-flex h-full items-center gap-1.5 rounded-[7px] px-3 text-[13px] font-medium transition-colors ${optionClassName} ${
            value === o.value ? 'bg-accent-soft text-accent' : 'text-secondary hover:text-ink'
          }`}
        >
          {o.icon && <Icon name={o.icon} size={14} />}
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Switch({ checked, onChange, label, description }: { checked: boolean; onChange: (v: boolean) => void; label: string; description?: string }) {
  const id = useId();
  return (
    <label for={id} class="flex cursor-pointer items-start justify-between gap-4 py-3">
      <span class="min-w-0">
        <span class="block text-sm font-medium">{label}</span>
        {description && <span class="mt-0.5 block text-sm text-secondary">{description}</span>}
      </span>
      <span class="relative mt-0.5 inline-flex shrink-0">
        <input id={id} type="checkbox" role="switch" aria-checked={checked} class="peer sr-only" checked={checked} onChange={(e) => onChange(e.currentTarget.checked)} />
        <span class="h-5 w-9 rounded-full bg-divider transition-colors peer-checked:bg-brand peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring" />
        <span class="absolute top-0.5 left-0.5 size-4 rounded-full bg-elevated shadow transition-transform peer-checked:translate-x-4" />
      </span>
    </label>
  );
}

export function Skeleton({ class: cls = '' }: { class?: string }) {
  return <div class={`animate-shimmer rounded-sm bg-hover ${cls}`} />;
}
