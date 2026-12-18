import { describe, expect, test } from 'vitest';
import { deadlineGroups, knownMinutes, matchesInsightFilter, NO_FILTER, overdueNow, summarize, upcomingWorkload } from '../../src/app/lib/insights-local';
import { makeSeed } from '../../src/app/lib/seed';
import type { Task } from '../../src/app/lib/types';

const NOW = new Date(2026, 11, 18, 15, 0).getTime(); // Fri 18 Dec, 15:00 local
const day = (d: number, h = 9, m = 0) => new Date(2026, 11, d, h, m).getTime();
const seed = makeSeed({ id: 'me', name: 'Test User', email: 'test@example.com', title: '' }, NOW);
let n = 0;
function task(over: Partial<Task>): Task {
  n += 1;
  return {
    ...seed.tasks[0],
    id: `t${n}`,
    title: `Task ${n}`,
    dependsOn: [],
    subtasks: [],
    recurrence: null,
    status: 'todo',
    type: 'one_time',
    priority: 'medium',
    categoryId: null,
    assigneeId: 'me',
    dueAt: null,
    startAt: null,
    allDay: false,
    plannedFor: null,
    estimateMin: null,
    deletedAt: null,
    completedAt: null,
    ...over,
  } as Task;
}

describe('deadlineGroups', () => {
  const start = day(12, 0);
  const end = day(19, 0);
  const onTime = task({ dueAt: day(14, 12), status: 'done', completedAt: day(14, 11) });
  const late = task({ dueAt: day(14, 12), status: 'done', completedAt: day(15, 9) });
  const overdue = task({ dueAt: day(16, 9) });
  const allDayToday = task({ dueAt: day(18, 0), allDay: true }); // lasts until tonight: not passed yet
  const allDayDoneSameDay = task({ dueAt: day(13, 0), allDay: true, status: 'done', completedAt: day(13, 22) });
  const later = task({ dueAt: day(18, 17) }); // still ahead today
  const before = task({ dueAt: day(10, 9) });
  const trashed = task({ dueAt: day(15, 9), deletedAt: day(15, 10) });
  const perpetual = task({ dueAt: day(15, 9), type: 'perpetual' });
  const all = [onTime, late, overdue, allDayToday, allDayDoneSameDay, later, before, trashed, perpetual];

  test('splits passed deadlines in the period by outcome', () => {
    const g = deadlineGroups(all, start, end, NOW);
    expect(g.passed).toBe(4);
    expect(g.onTime.map((t) => t.id)).toEqual([onTime.id, allDayDoneSameDay.id]);
    expect(g.late.map((t) => t.id)).toEqual([late.id]);
    expect(g.overdue.map((t) => t.id)).toEqual([overdue.id]);
  });

  test('respects filters', () => {
    const work = task({ dueAt: day(15, 9), categoryId: 'work', priority: 'high' });
    expect(deadlineGroups([...all, work], start, end, NOW, { ...NO_FILTER, category: 'work' }).passed).toBe(1);
    expect(deadlineGroups([...all, work], start, end, NOW, { ...NO_FILTER, category: 'none' }).passed).toBe(4);
    expect(deadlineGroups([...all, work], start, end, NOW, { ...NO_FILTER, priority: 'high' }).overdue).toEqual([work]);
  });

  test('overdueNow ignores done, future and perpetual tasks', () => {
    expect(overdueNow(all, NOW).map((t) => t.id).sort()).toEqual([overdue.id, before.id].sort());
  });
});

test('matchesInsightFilter matches assignee', () => {
  expect(matchesInsightFilter(task({ assigneeId: 'ada' }), { ...NO_FILTER, assignee: 'me' })).toBe(false);
});

describe('upcomingWorkload', () => {
  test('counts open tasks for the next seven days and flags a day that stands out', () => {
    const tasks = [
      ...Array.from({ length: 6 }, () => task({ dueAt: day(22, 10) })), // Tue
      task({ dueAt: day(19, 10) }),
      task({ plannedFor: '2026-12-21', dueAt: day(30) }), // planned day wins
      task({ dueAt: day(22, 10), status: 'done', completedAt: day(18) }),
      task({ dueAt: day(26, 10) }), // the 8th day: outside
      task({ dueAt: day(18, 16) }), // today: not upcoming
    ];
    const w = upcomingWorkload(tasks, NOW, 0);
    expect(w.map((d) => d.key)).toEqual(['2026-12-19', '2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25']);
    expect(w.map((d) => d.count)).toEqual([1, 0, 1, 6, 0, 0, 0]);
    expect(w.map((d) => d.busy)).toEqual([false, false, false, true, false, false, false]);
  });

  test('shows minutes only when every task that day has a duration, and flags days over capacity', () => {
    const w = upcomingWorkload(
      [task({ dueAt: day(19, 10), estimateMin: 240 }), task({ startAt: day(19, 13), dueAt: day(19, 16) }), task({ dueAt: day(20, 10), estimateMin: 30 }), task({ dueAt: day(20, 11) })],
      NOW,
      360,
    );
    expect(w[0]).toMatchObject({ count: 2, minutes: 420, busy: true });
    expect(w[1]).toMatchObject({ count: 2, minutes: null, busy: false });
    expect(knownMinutes(task({ allDay: true, startAt: day(19), dueAt: day(20) }))).toBeNull();
  });
});

describe('summarize', () => {
  const base = {
    overdue: 0,
    completed: 0,
    previousCompleted: 0,
    comparable: true,
    previousWords: 'last week',
    reschedules: 0,
    rescheduledTasks: 0,
    postponed: 0,
    workload: upcomingWorkload([], NOW, 0),
    overdueHref: '/app/tasks?due=overdue',
    planHref: '/app/calendar?view=week&date=2026-12-21',
  };

  test('leads with overdue work and mentions schedule changes', () => {
    const s = summarize({ ...base, overdue: 3, reschedules: 9, rescheduledTasks: 3 });
    expect(s).toMatchObject({ title: '3 tasks are overdue', action: { label: 'Review 3 overdue tasks', href: '/app/tasks?due=overdue' }, tone: 'warning' });
    expect(s?.body).toBe('You made 9 schedule changes across 3 tasks. Check which deadlines still work.');
  });

  test('then frequent postponing, then the completion trend', () => {
    expect(summarize({ ...base, postponed: 4, rescheduledTasks: 2 })?.action?.label).toBe('Review postponed tasks');
    expect(summarize({ ...base, completed: 24, previousCompleted: 18 })).toMatchObject({ title: 'You finished 6 more tasks than last week', action: { label: 'Plan next week' }, tone: 'positive' });
    expect(summarize({ ...base, completed: 2, previousCompleted: 3 })?.title).toBe('You finished 1 fewer task than last week');
  });

  test('no comparison without a previous period, and no banner without anything to say', () => {
    expect(summarize({ ...base, completed: 5, previousCompleted: 0, comparable: false })?.title).toBe('You finished 5 tasks');
    expect(summarize(base)).toBeNull();
  });

  test('describes a busy upcoming day', () => {
    const workload = upcomingWorkload(Array.from({ length: 6 }, () => task({ dueAt: day(22, 10) })), NOW, 0);
    expect(summarize({ ...base, completed: 3, previousCompleted: 1, workload })?.body).toBe('Tuesday has 6 tasks scheduled, more than any other day. Review your workload.');
  });
});
