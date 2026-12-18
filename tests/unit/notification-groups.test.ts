import { describe, expect, test } from 'vitest';
import { groupNotifications, splitByDay, titleFromNote } from '../../src/app/lib/notification-groups';
import { makeSeed } from '../../src/app/lib/seed';
import type { AppNotification, Task } from '../../src/app/lib/types';

const NOW = new Date(2026, 11, 18, 15, 0, 0).getTime();
const MIN = 60_000;
const seed = makeSeed({ id: 'me', name: 'Test User', email: 'test@example.com', title: '' }, NOW);

function task(over: Partial<Task>): Task {
  return { ...seed.tasks[0], dependsOn: [], subtasks: [], recurrence: null, status: 'todo', type: 'one_time', allDay: false, deletedAt: null, completedAt: null, ...over } as Task;
}
let n = 0;
function note(over: Partial<AppNotification>): AppNotification {
  n += 1;
  return { id: `n${n}`, kind: 'reminder', taskId: null, title: 'Note', body: 'Starts in 5 minutes.', createdAt: NOW, readAt: null, ...over };
}
const byId = (ts: Task[]) => new Map(ts.map((t) => [t.id, t]));

describe('groupNotifications', () => {
  const overdueTask = task({ id: 'a', title: 'Send resume', dueAt: NOW - 10 * MIN });
  const reminder = note({ taskId: 'a', kind: 'reminder', title: 'Send resume', createdAt: NOW - 20 * MIN });
  const overdue = note({ taskId: 'a', kind: 'overdue', title: 'Send resume is overdue', createdAt: NOW - 7 * MIN });

  test('groups a task’s notifications and puts the overdue alert first, reminders in history', () => {
    const [g, ...rest] = groupNotifications([reminder, overdue], byId([overdueTask]), NOW);
    expect(rest).toEqual([]);
    expect(g?.primary).toBe(overdue);
    expect(g?.history).toEqual([reminder]);
    expect(g?.status).toBe('overdue');
    expect(g?.actionable).toBe(true);
    expect(g?.unread).toBe(2);
    expect(g?.title).toBe('Send resume');
  });

  test('overdue still leads when a newer reminder arrives while the task is overdue', () => {
    const later = note({ taskId: 'a', kind: 'reminder', createdAt: NOW - MIN });
    const [g] = groupNotifications([later, overdue, reminder], byId([overdueTask]), NOW);
    expect(g?.primary).toBe(overdue);
    expect(g?.history).toEqual([later, reminder]);
  });

  test('completed, rescheduled and deleted tasks are not actionable', () => {
    const done = groupNotifications([overdue], byId([{ ...overdueTask, status: 'done' }]), NOW)[0];
    expect(done?.status).toBe('done');
    expect(done?.actionable).toBe(false);
    const moved = groupNotifications([overdue], byId([{ ...overdueTask, dueAt: NOW + 60 * MIN }]), NOW)[0];
    expect(moved?.status).toBe('rescheduled');
    const gone = groupNotifications([overdue], byId([{ ...overdueTask, deletedAt: NOW }]), NOW)[0];
    expect(gone?.status).toBe('deleted');
    expect(gone?.title).toBe('Send resume');
  });

  test('notifications without a task stay separate, newest group first', () => {
    const s1 = note({ kind: 'system', title: 'Welcome', createdAt: NOW - 5 * MIN });
    const s2 = note({ kind: 'system', title: 'Tip', createdAt: NOW - MIN, readAt: NOW });
    const groups = groupNotifications([s1, s2, overdue], byId([overdueTask]), NOW);
    expect(groups.map((g) => g.primary)).toEqual([s2, s1, overdue]);
    expect(groups[0]?.unread).toBe(0);
  });

  test('splitByDay moves groups from before today under Earlier', () => {
    const old = note({ taskId: 'b', createdAt: new Date(2026, 11, 17, 23, 0).getTime() });
    const groups = groupNotifications([overdue, old], byId([overdueTask, task({ id: 'b', title: 'Wrap up' })]), NOW);
    const { recent, earlier } = splitByDay(groups, NOW);
    expect(recent.map((g) => g.key)).toEqual(['a']);
    expect(earlier.map((g) => g.key)).toEqual(['b']);
  });
});

test('titleFromNote recovers task titles from store-written titles', () => {
  expect(titleFromNote(note({ kind: 'overdue', title: 'Cut nails is overdue' }))).toBe('Cut nails');
  expect(titleFromNote(note({ kind: 'unblocked', title: '“Ship it” is ready to start' }))).toBe('Ship it');
});
