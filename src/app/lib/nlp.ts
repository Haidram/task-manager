import * as chrono from 'chrono-node';
import { startOfDay } from './dates';
import type { Category, Member, Priority } from './types';
import { SELF_ID } from './types';

export interface ParsedTask {
  title: string;
  priority: Priority | null;
  categoryId: string | null;
  newCategoryName: string | null;
  assigneeId: string | null;
  startAt: number | null;
  dueAt: number | null;
  allDay: boolean;
  /** Human-readable pieces that were recognised, for the live preview. */
  tokens: QuickAddToken[];
}

export interface QuickAddToken {
  kind: 'date' | 'priority' | 'category' | 'assignee';
  text: string;
  /** Exact source text, and its [start, end) offsets in the original input. */
  raw: string;
  start: number;
  end: number;
}

interface Context {
  categories: Category[];
  members: Member[];
  now?: number;
}

const PRIORITY_WORDS: Record<string, Priority> = {
  p1: 'urgent',
  urgent: 'urgent',
  p2: 'high',
  high: 'high',
  p3: 'medium',
  medium: 'medium',
  p4: 'low',
  low: 'low',
  '1': 'high',
  '2': 'medium',
  '3': 'low',
};

/** Blank out a matched span with spaces of equal length so later offsets still line up with the input. */
function strip(text: string, at: number, length: number): string {
  return `${text.slice(0, at)}${' '.repeat(length)}${text.slice(at + length)}`;
}

export function parseQuickAdd(input: string, ctx: Context): ParsedTask {
  const now = ctx.now ?? Date.now();
  // Padded so every token is preceded by whitespace; offsets into `text` are input offsets + 1.
  let text = ` ${input} `;
  const span = (at: number, raw: string) => ({ raw, start: at - 1, end: at - 1 + raw.length });
  const result: ParsedTask = {
    title: '',
    priority: null,
    categoryId: null,
    newCategoryName: null,
    assigneeId: null,
    startAt: null,
    dueAt: null,
    allDay: false,
    tokens: [],
  };

  // Priority: !p1, p1, !urgent, !high …
  const pri = text.match(/\s(!(?:p[1-4]|[1-3]|urgent|high|medium|low)|p[1-4])(?=\s)/i);
  if (pri?.[1]) {
    const word = pri[1].replace('!', '').toLowerCase();
    const p = PRIORITY_WORDS[word];
    if (p) {
      result.priority = p;
      const at = (pri.index ?? 0) + 1;
      result.tokens.push({ kind: 'priority', text: p, ...span(at, pri[1]) });
      text = strip(text, at, pri[1].length);
    }
  }

  // Category: #name
  const cat = text.match(/\s#([\p{L}\p{N}_-]+)/u);
  if (cat?.[1]) {
    const name = cat[1];
    const existing = ctx.categories.find((c) => c.name.toLowerCase() === name.toLowerCase() || categorySlug(c.name) === name.toLowerCase());
    if (existing) result.categoryId = existing.id;
    else result.newCategoryName = name.charAt(0).toUpperCase() + name.slice(1);
    const at = (cat.index ?? 0) + 1;
    result.tokens.push({ kind: 'category', text: existing?.name ?? result.newCategoryName ?? name, ...span(at, `#${name}`) });
    text = strip(text, at, name.length + 1);
  }

  // Assignee: @name
  const who = text.match(/\s@([\p{L}\p{N}_.-]+)/u);
  if (who?.[1]) {
    const q = who[1].toLowerCase();
    const member =
      q === 'me'
        ? ctx.members.find((m) => m.id === SELF_ID)
        : ctx.members.find((m) => {
            const n = m.name.toLowerCase();
            return n.split(' ')[0] === q || n.replace(/\s+/g, '') === q || n.replace(/\s+/g, '.') === q;
          });
    if (member) {
      result.assigneeId = member.id;
      const at = (who.index ?? 0) + 1;
      result.tokens.push({ kind: 'assignee', text: member.id === SELF_ID ? 'Me' : member.name, ...span(at, `@${who[1]}`) });
      text = strip(text, at, who[1].length + 1);
    }
  }

  // Dates and times via chrono.
  const parsed = chrono.parse(text, new Date(now), { forwardDate: true });
  const first = parsed[0];
  if (first) {
    const hasTime = first.start.isCertain('hour');
    const start = first.start.date().getTime();
    if (first.end) {
      result.startAt = start;
      result.dueAt = first.end.date().getTime();
    } else {
      result.dueAt = hasTime ? start : startOfDay(start).getTime();
    }
    result.allDay = !hasTime;
    result.tokens.push({ kind: 'date', text: first.text, ...span(first.index, first.text) });
    text = strip(text, first.index, first.text.length);
  }

  result.title = text.replace(/\s+/g, ' ').trim();
  return result;
}

/**
 * Remove one detected token from the input, leaving the rest of the user's text as typed.
 * Pass the token from `parseQuickAdd` so the exact occurrence is removed; a bare string removes its first match.
 */
export function removeQuickAddToken(input: string, token: string | Pick<QuickAddToken, 'raw' | 'start' | 'end'>): string {
  let start: number;
  let end: number;
  if (typeof token === 'string') {
    start = input.toLowerCase().indexOf(token.toLowerCase());
    end = start + token.length;
  } else if (input.slice(token.start, token.end) === token.raw) {
    ({ start, end } = token);
  } else {
    start = input.indexOf(token.raw);
    end = start + token.raw.length;
  }
  if (start < 0) return input;
  const before = input.slice(0, start).replace(/\s+$/, '');
  const after = input.slice(end).replace(/^\s+/, '');
  return before && after ? `${before} ${after}` : `${before}${after}`;
}

/* ---------------- Autocomplete ---------------- */

export interface QuickAddOption {
  id: string;
  label: string;
  /** Text that replaces the token being typed. */
  insert: string;
  /** Secondary text: the token syntax, or a resolved date timestamp for date options. */
  hint?: string;
  at?: number;
  categoryId?: string;
  priority?: Priority;
  create?: boolean;
}

export interface QuickAddSuggestions {
  kind: QuickAddToken['kind'];
  /** Span of the token under the caret, replaced when an option is accepted. */
  start: number;
  end: number;
  query: string;
  options: QuickAddOption[];
}

/** Category names are matched as slugs so multi-word names can be typed after "#". */
export const categorySlug = (name: string) => name.trim().toLowerCase().replace(/\s+/g, '-');

const PRIORITY_OPTIONS: { priority: Priority; label: string; aliases: string[] }[] = [
  { priority: 'urgent', label: 'Urgent', aliases: ['urgent', 'p1'] },
  { priority: 'high', label: 'High', aliases: ['high', '1', 'p2'] },
  { priority: 'medium', label: 'Medium', aliases: ['medium', '2', 'p3'] },
  { priority: 'low', label: 'Low', aliases: ['low', '3', 'p4'] },
];

const DATE_WORDS = ['today', 'tomorrow', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'next week'];
const DATE_LABEL: Record<string, string> = { 'next week': 'Next week' };

/** Rank: prefix matches before substring matches, otherwise keep the given order. */
function rank<T>(items: T[], keys: (item: T) => string[], query: string): T[] {
  const q = query.toLowerCase();
  const score = (item: T) => {
    const ks = keys(item).map((k) => k.toLowerCase());
    if (!q) return 1;
    if (ks.some((k) => k.startsWith(q))) return 2;
    if (ks.some((k) => k.includes(q))) return 1;
    return 0;
  };
  return items.map((item, i) => ({ item, i, s: score(item) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s || a.i - b.i).map((x) => x.item);
}

/**
 * Suggestions for the token under the caret: `#category`, `!priority`, `@assignee`,
 * or a plain word (3+ letters) that starts a date keyword when no date has been detected yet.
 * Returns null when there is nothing useful to suggest.
 */
export function quickAddSuggestions(input: string, caret: number, ctx: Context, limit = 5): QuickAddSuggestions | null {
  const before = input.slice(0, caret);
  const start = before.search(/\S+$/);
  if (start < 0) return null;
  const tail = input.slice(caret).match(/^\S*/)?.[0] ?? '';
  const end = caret + tail.length;
  const word = input.slice(start, end);
  const sigil = word[0];
  const query = word.slice(1);

  if (sigil === '#') {
    if (!/^[\p{L}\p{N}_-]*$/u.test(query)) return null;
    const matches = rank(ctx.categories, (c) => [c.name, categorySlug(c.name)], query);
    const options: QuickAddOption[] = matches.map((c) => ({ id: `cat-${c.id}`, label: c.name, insert: `#${categorySlug(c.name)}`, hint: `#${categorySlug(c.name)}`, categoryId: c.id }));
    if (query && !ctx.categories.some((c) => categorySlug(c.name) === query.toLowerCase())) {
      options.push({ id: 'cat-new', label: `Create “${query.charAt(0).toUpperCase()}${query.slice(1)}”`, insert: `#${query}`, hint: 'New category', create: true });
    }
    return options.length ? { kind: 'category', start, end, query, options: options.slice(0, limit) } : null;
  }

  if (sigil === '!') {
    const q = query.toLowerCase();
    const options = PRIORITY_OPTIONS.filter((p) => p.aliases.some((alias) => alias.startsWith(q))).map((p) => ({ id: `pri-${p.priority}`, label: p.label, insert: `!${p.priority}`, hint: `!${p.priority}`, priority: p.priority }));
    return options.length ? { kind: 'priority', start, end, query, options } : null;
  }

  if (sigil === '@') {
    const self = ctx.members.find((m) => m.id === SELF_ID);
    const others = ctx.members.filter((m) => m.id !== SELF_ID);
    const handle = (m: Member) => {
      const first = m.name.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
      const unique = others.filter((o) => o.name.trim().split(/\s+/)[0]?.toLowerCase() === first).length === 1;
      return unique ? first : m.name.trim().toLowerCase().replace(/\s+/g, '.');
    };
    const people: { id: string; label: string; handle: string; keys: string[] }[] = [
      ...(self ? [{ id: self.id, label: 'Me', handle: 'me', keys: ['me', self.name] }] : []),
      ...others.map((m) => ({ id: m.id, label: m.name, handle: handle(m), keys: [m.name, ...m.name.split(/\s+/), handle(m)] })),
    ];
    const options = rank(people, (p) => p.keys, query).map((p) => ({ id: `who-${p.id}`, label: p.label, insert: `@${p.handle}`, hint: `@${p.handle}` }));
    return options.length ? { kind: 'assignee', start, end, query, options: options.slice(0, limit) } : null;
  }

  // Plain word: offer dates only once it clearly starts a date keyword, and only if no date is set yet.
  const lower = word.toLowerCase();
  if (lower.length < 3 || !/^[a-z]+$/.test(lower)) return null;
  const others = `${input.slice(0, start)} ${input.slice(end)}`;
  if (parseQuickAdd(others, ctx).dueAt != null) return null;
  const words = DATE_WORDS.filter((w) => w.startsWith(lower) && w !== lower);
  if (!words.length) return null;
  const now = new Date(ctx.now ?? Date.now());
  const options = words.map((w) => {
    const at = chrono.parseDate(w, now, { forwardDate: true });
    return { id: `date-${w}`, label: DATE_LABEL[w] ?? w.charAt(0).toUpperCase() + w.slice(1), insert: w, at: at ? startOfDay(at.getTime()).getTime() : undefined };
  });
  return { kind: 'date', start, end, query: word, options: options.slice(0, limit) };
}

/** Replace the token under the caret with the chosen option; returns the new text and caret position. */
export function applyQuickAddSuggestion(input: string, s: Pick<QuickAddSuggestions, 'start' | 'end'>, option: Pick<QuickAddOption, 'insert'>): { text: string; caret: number } {
  const before = input.slice(0, s.start);
  const after = input.slice(s.end).replace(/^\s+/, '');
  const text = `${before}${option.insert} ${after}`;
  return { text, caret: before.length + option.insert.length + 1 };
}

const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Words the parser reads back as `at`: "today", "tomorrow at 3pm", "Dec 23 at 10:15am", "Jan 4 2027",
 * or with `endAt` a range: "tomorrow from 3pm to 3:45pm".
 * The year is added only when the parser's forward-dating would otherwise pick a different one.
 */
export function quickAddDatePhrase(at: number, withTime: boolean, now = Date.now(), endAt: number | null = null): string {
  const d = new Date(at);
  const today = startOfDay(now).getTime();
  const day = startOfDay(at).getTime();
  const tomorrow = startOfDay(today + 36 * 3_600_000).getTime();
  let phrase: string;
  if (day === today) phrase = 'today';
  else if (day === tomorrow) phrase = 'tomorrow';
  else {
    phrase = `${MONTH_ABBR[d.getMonth()]} ${d.getDate()}`;
    if (d.getFullYear() !== new Date(now).getFullYear() || day < today) phrase += ` ${d.getFullYear()}`;
  }
  if (!withTime) return phrase;
  const clock = (t: number) => {
    const c = new Date(t);
    const h = c.getHours();
    const m = c.getMinutes();
    return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''}${h < 12 ? 'am' : 'pm'}`;
  };
  return endAt != null && endAt > at ? `${phrase} from ${clock(at)} to ${clock(endAt)}` : `${phrase} at ${clock(at)}`;
}

/** Replace the date in quick-add text (or add one at the end) so it parses as `at`. */
export function setQuickAddDate(input: string, dateToken: QuickAddToken | undefined, at: number, withTime: boolean, now = Date.now(), endAt: number | null = null): string {
  const rest = dateToken ? removeQuickAddToken(input, dateToken) : input;
  const trimmed = rest.trimEnd();
  return `${trimmed}${trimmed ? ' ' : ''}${quickAddDatePhrase(at, withTime, now, endAt)}`;
}
