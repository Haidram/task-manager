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
  tokens: { kind: 'date' | 'priority' | 'category' | 'assignee'; text: string; raw: string }[];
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
  '1': 'urgent',
  '2': 'high',
  '3': 'medium',
};

function strip(text: string, match: string): string {
  return text.replace(match, ' ');
}

export function parseQuickAdd(input: string, ctx: Context): ParsedTask {
  const now = ctx.now ?? Date.now();
  let text = ` ${input} `;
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
      result.tokens.push({ kind: 'priority', text: p, raw: pri[1] });
      text = strip(text, pri[1]);
    }
  }

  // Category: #name
  const cat = text.match(/\s#([\p{L}\p{N}_-]+)/u);
  if (cat?.[1]) {
    const name = cat[1];
    const existing = ctx.categories.find((c) => c.name.toLowerCase() === name.toLowerCase());
    if (existing) result.categoryId = existing.id;
    else result.newCategoryName = name.charAt(0).toUpperCase() + name.slice(1);
    result.tokens.push({ kind: 'category', text: existing?.name ?? result.newCategoryName ?? name, raw: `#${name}` });
    text = strip(text, `#${name}`);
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
      result.tokens.push({ kind: 'assignee', text: member.id === SELF_ID ? 'Me' : member.name, raw: `@${who[1]}` });
      text = strip(text, `@${who[1]}`);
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
    result.tokens.push({ kind: 'date', text: first.text, raw: first.text });
    text = strip(text, first.text);
  }

  result.title = text.replace(/\s+/g, ' ').trim();
  return result;
}

/** Remove one detected source token while preserving the rest of the user's text. */
export function removeQuickAddToken(input: string, raw: string): string {
  const index = input.toLowerCase().indexOf(raw.toLowerCase());
  if (index < 0) return input;
  return `${input.slice(0, index)}${input.slice(index + raw.length)}`.replace(/\s{2,}/g, ' ').replace(/^\s+/, '');
}
