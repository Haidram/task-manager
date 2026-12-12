import { DAY, HOUR, MINUTE, addDays, startOfDay } from './dates';
import type { AppState, Category, InboxItem, Member, Priority, Profile, Recurrence, Status, Task } from './types';
import { SELF_ID } from './types';

export function uid(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  return Math.random().toString(36).slice(2, 18);
}

export const DEFAULT_SETTINGS: AppState['settings'] = {
  theme: 'dark',
  weekStart: 1,
  defaultReminder: 30,
  dailyCapacityMin: 360,
  notify: { reminders: true, overdue: true, unblocked: true, browser: false },
  sidebarCollapsed: false,
};

const CATEGORIES: Category[] = [
  { id: 'cat-work', name: 'Work', color: 'blue' },
  { id: 'cat-product', name: 'Product', color: 'violet' },
  { id: 'cat-marketing', name: 'Marketing', color: 'pink' },
  { id: 'cat-personal', name: 'Personal', color: 'teal' },
  { id: 'cat-health', name: 'Health', color: 'amber' },
];

const TEAM: Member[] = [
  { id: 'm-aisha', name: 'Aisha Khan', email: 'aisha@example.com' },
  { id: 'm-diego', name: 'Diego Ramos', email: 'diego@example.com' },
  { id: 'm-mei', name: 'Mei Lin', email: 'mei@example.com' },
  { id: 'm-tom', name: 'Tom Becker', email: 'tom@example.com' },
];

interface Draft {
  title: string;
  description?: string;
  status?: Status;
  priority?: Priority;
  category?: string | null;
  assignee?: string;
  /** Days from today; fractional values add hours. */
  due?: number;
  dueHour?: number;
  start?: number;
  startHour?: number;
  allDay?: boolean;
  subtasks?: [string, boolean][];
  recurrence?: Recurrence;
  type?: 'one_time' | 'perpetual';
  estimate?: number;
  deps?: number[];
  createdDaysAgo?: number;
  completedDaysAgo?: number;
  reminder?: number | null;
}

export function makeSeed(profile: Profile, now = Date.now()): AppState {
  const today = startOfDay(now).getTime();
  const at = (days: number, hour?: number) => {
    const d = addDays(today, days);
    if (hour != null) d.setHours(Math.floor(hour), Math.round((hour % 1) * 60), 0, 0);
    return d.getTime();
  };

  const drafts: Draft[] = [
    { title: 'Finalize Q3 roadmap review deck', description: 'Pull metrics from the dashboard and align with product leads before Thursday.', priority: 'urgent', category: 'cat-product', due: 0, dueHour: 16, start: 0, startHour: 14, status: 'in_progress', estimate: 90, subtasks: [['Collect adoption metrics', true], ['Draft narrative', true], ['Design slides', false], ['Review with Mei', false]], createdDaysAgo: 6 },
    { title: 'Reply to vendor contract questions', priority: 'high', category: 'cat-work', due: -2, dueHour: 12, estimate: 30, createdDaysAgo: 9 },
    { title: 'Ship onboarding checklist v2', description: 'New users see a 4-step checklist after signup. Track completion in analytics.', priority: 'high', category: 'cat-product', assignee: 'm-diego', due: 3, dueHour: 17, status: 'in_progress', estimate: 240, subtasks: [['Write copy', true], ['Build checklist component', true], ['Analytics events', false], ['QA on mobile', false]], createdDaysAgo: 12 },
    { title: 'QA pass for onboarding checklist', priority: 'medium', category: 'cat-product', assignee: 'm-mei', due: 4, dueHour: 15, estimate: 60, deps: [2], createdDaysAgo: 4 },
    { title: 'Publish launch blog post', priority: 'medium', category: 'cat-marketing', assignee: 'm-aisha', due: 5, dueHour: 10, estimate: 45, deps: [2], createdDaysAgo: 5, subtasks: [['Outline', true], ['First draft', false], ['Screenshots', false]] },
    { title: 'Weekly team sync', priority: 'medium', category: 'cat-work', due: 1, dueHour: 10.5, start: 1, startHour: 10, recurrence: { freq: 'weekly', interval: 1, byWeekday: [new Date(at(1)).getDay()] }, estimate: 30, createdDaysAgo: 30 },
    { title: 'Inbox zero', description: 'Clear email and Slack at the end of the day.', type: 'perpetual', priority: 'low', category: 'cat-work', recurrence: { freq: 'daily', interval: 1 }, due: 0, dueHour: 17.5, estimate: 20, createdDaysAgo: 40 },
    { title: 'Book dentist appointment', priority: 'medium', category: 'cat-health', due: -1, allDay: true, estimate: 10, createdDaysAgo: 8 },
    { title: 'Renew passport', description: 'Photos are in the documents folder.', priority: 'high', category: 'cat-personal', due: 10, allDay: true, estimate: 45, createdDaysAgo: 3, subtasks: [['Get new photos', false], ['Fill out form', false]] },
    { title: 'Prepare investor update email', priority: 'high', category: 'cat-work', due: 2, dueHour: 9, estimate: 60, createdDaysAgo: 2 },
    { title: 'Fix flaky checkout test', priority: 'urgent', category: 'cat-product', assignee: 'm-tom', due: -3, dueHour: 18, status: 'in_progress', estimate: 120, createdDaysAgo: 7 },
    { title: 'Design system: audit button variants', priority: 'low', category: 'cat-product', assignee: 'm-mei', due: 14, allDay: true, estimate: 90, createdDaysAgo: 10 },
    { title: '30-minute run', type: 'perpetual', priority: 'medium', category: 'cat-health', recurrence: { freq: 'weekly', interval: 1, byWeekday: [1, 3, 5] }, due: 0, dueHour: 7, start: 0, startHour: 6.5, estimate: 30, createdDaysAgo: 50 },
    { title: 'Plan team offsite agenda', priority: 'medium', category: 'cat-work', assignee: 'm-aisha', due: 8, allDay: true, estimate: 60, createdDaysAgo: 1 },
    { title: 'Customer interview: Northwind', priority: 'high', category: 'cat-product', due: 1, dueHour: 15, start: 1, startHour: 14, estimate: 60, createdDaysAgo: 4, subtasks: [['Prepare questions', false], ['Send calendar invite', true]] },
    { title: 'Update pricing page copy', priority: 'medium', category: 'cat-marketing', due: 6, dueHour: 12, estimate: 45, createdDaysAgo: 2 },
    { title: 'Pay electricity bill', priority: 'high', category: 'cat-personal', due: 2, allDay: true, estimate: 5, recurrence: { freq: 'monthly', interval: 1 }, createdDaysAgo: 28 },
    { title: 'Read “Shape Up” chapter 4', priority: 'low', category: 'cat-personal', estimate: 30, createdDaysAgo: 15 },
    { title: 'Organize shared drive folders', priority: 'low', category: null, estimate: 45, createdDaysAgo: 20 },
    { title: 'Write performance self-review', priority: 'medium', category: 'cat-work', due: 12, allDay: true, estimate: 120, createdDaysAgo: 3 },
    { title: 'Grocery run', priority: 'low', category: 'cat-personal', due: 0, dueHour: 19, estimate: 40, createdDaysAgo: 1, subtasks: [['Vegetables', false], ['Coffee beans', false], ['Oat milk', false]] },
    { title: 'Set up error alerts for payments', priority: 'high', category: 'cat-product', assignee: 'm-tom', due: 2, dueHour: 17, estimate: 60, deps: [10], createdDaysAgo: 3 },
    { title: 'Draft social posts for launch week', priority: 'medium', category: 'cat-marketing', assignee: 'm-aisha', due: 7, allDay: true, estimate: 60, deps: [4], createdDaysAgo: 2 },
    { title: 'Clean up stale feature flags', priority: 'low', category: 'cat-product', status: 'todo', estimate: 60, createdDaysAgo: 11 },
  ];

  // History for Insights: completed tasks over the past 8 weeks.
  const historyTitles = [
    'Review pull requests', 'Send weekly report', 'Update project board', 'Sprint planning notes', 'Fix login redirect bug',
    'Call with design agency', 'Refactor settings page', 'Write release notes', 'Expense report', 'Prepare demo environment',
    'Respond to support escalations', 'Interview candidate', 'Update docs for API v2', 'Backlog grooming', 'Order office supplies',
    'Migrate analytics events', 'Plan newsletter', 'Dentist follow-up', 'Car service', 'Tax documents',
  ];
  const cats = ['cat-work', 'cat-product', 'cat-marketing', 'cat-personal', 'cat-health', null];
  const pris: Priority[] = ['high', 'medium', 'medium', 'low', 'urgent', 'medium'];
  let rnd = 7;
  const rand = () => {
    rnd = (rnd * 9301 + 49297) % 233280;
    return rnd / 233280;
  };
  for (let i = 0; i < 64; i++) {
    const completedDaysAgo = Math.floor(rand() * 56);
    const lead = 1 + Math.floor(rand() * 6);
    const late = rand() < 0.22;
    drafts.push({
      title: historyTitles[i % historyTitles.length] ?? 'Task',
      status: 'done',
      priority: pris[i % pris.length],
      category: cats[i % cats.length],
      assignee: rand() < 0.75 ? SELF_ID : (TEAM[i % TEAM.length]?.id ?? SELF_ID),
      createdDaysAgo: completedDaysAgo + lead,
      completedDaysAgo,
      due: late ? -completedDaysAgo - 1 : -completedDaysAgo + 1,
      allDay: true,
      estimate: 30,
    });
  }
  // A few things finished today so the dashboard has momentum.
  drafts.push(
    { title: 'Approve design for empty states', status: 'done', priority: 'medium', category: 'cat-product', completedDaysAgo: 0, createdDaysAgo: 2, due: 0, allDay: true },
    { title: 'Morning planning', status: 'done', priority: 'low', category: 'cat-work', completedDaysAgo: 0, createdDaysAgo: 1 },
  );

  const tasks: Task[] = drafts.map((d, i) => {
    const createdAt = now - (d.createdDaysAgo ?? 1) * DAY - i * 7 * MINUTE;
    const status = d.status ?? 'todo';
    const completedAt = status === 'done' ? now - (d.completedDaysAgo ?? 0) * DAY - (i % 5) * HOUR : null;
    const allDay = d.allDay ?? (d.due != null && d.dueHour == null);
    const dueAt = d.due != null ? at(d.due, allDay ? undefined : d.dueHour) : null;
    const startAt = d.start != null ? at(d.start, d.startHour) : null;
    return {
      id: `t${i + 1}`,
      seq: i + 1,
      title: d.title,
      description: d.description ?? '',
      status,
      priority: d.priority ?? 'medium',
      type: d.type ?? 'one_time',
      categoryId: d.category === undefined ? null : d.category,
      assigneeId: d.assignee ?? SELF_ID,
      creatorId: SELF_ID,
      startAt,
      dueAt,
      allDay,
      reminderMinutes: d.reminder !== undefined ? d.reminder : startAt != null ? 30 : null,
      recurrence: d.recurrence ?? null,
      dependsOn: (d.deps ?? []).map((n) => `t${n + 1}`),
      subtasks: (d.subtasks ?? []).map(([title, done], j) => ({
        id: `t${i + 1}s${j}`,
        title,
        done,
        completedAt: done ? createdAt + HOUR : null,
      })),
      plannedFor: null,
      estimateMin: d.estimate ?? null,
      position: i * 1024,
      createdAt: Math.min(createdAt, completedAt ?? createdAt),
      updatedAt: completedAt ?? createdAt,
      completedAt,
      deletedAt: null,
      completions: d.type === 'perpetual' ? [now - DAY, now - 2 * DAY, now - 3 * DAY] : [],
      source: null,
    };
  });

  const inbox: InboxItem[] = [
    { id: uid(), source: 'email', from: 'Priya at Northwind', title: 'Can we move the interview to Thursday?', body: 'Hi! Something came up on our side. Would Thursday at 2pm work instead? Happy to adjust.', receivedAt: now - 25 * MINUTE, status: 'new', taskId: null },
    { id: uid(), source: 'github', from: 'acme/web · Issue #482', title: 'Checkout button unresponsive on Safari 17', body: 'Steps to reproduce: add an item, open the cart on Safari 17.4, press Checkout. Nothing happens. Console shows a TypeError in payment.js.', receivedAt: now - 2 * HOUR, status: 'new', taskId: null },
    { id: uid(), source: 'slack', from: '#marketing · Aisha Khan', title: 'Need final screenshots for the launch post by Friday', body: 'Could you export the onboarding screens in both themes? Dropbox folder is fine.', receivedAt: now - 5 * HOUR, status: 'new', taskId: null },
    { id: uid(), source: 'calendar', from: 'Calendar', title: 'Quarterly planning — prep required', body: 'Event on Monday 10:00. Agenda asks each lead to bring three priorities.', receivedAt: now - 22 * HOUR, status: 'new', taskId: null },
    { id: uid(), source: 'email', from: 'Finance', title: 'Submit September expenses', body: 'Reminder: expense reports are due by the 5th. Attach receipts in the portal.', receivedAt: now - 2 * DAY, status: 'archived', taskId: null },
    { id: uid(), source: 'github', from: 'acme/api · PR #1290', title: 'Review requested: rate limiter for public API', body: 'Adds token bucket rate limiting per API key. Please review the config defaults.', receivedAt: now - 3 * DAY, status: 'new', taskId: null },
  ];

  return {
    version: 1,
    seq: tasks.length,
    tasks,
    categories: CATEGORIES,
    members: [{ id: SELF_ID, name: profile.name, email: profile.email }, ...TEAM],
    inbox,
    notifications: [
      { id: uid(), kind: 'system', taskId: null, title: 'Welcome to Task Manager', body: 'Press ⌘K or Ctrl+K to open the command palette. Press ? for shortcuts.', createdAt: now - 3 * MINUTE, readAt: null },
      { id: uid(), kind: 'overdue', taskId: 't11', title: 'Fix flaky checkout test is overdue', body: 'It was due 3 days ago.', createdAt: now - 30 * MINUTE, readAt: null },
    ],
    settings: DEFAULT_SETTINGS,
    profile,
    sentReminders: {},
    sentOverdue: { t11: 1 },
  };
}
