import { startOfDay } from './dates';
import { isDone, isOverdue, live } from './tasks';
import type { AppNotification, Task } from './types';

/** What the person should know about a group right now, derived from the newest notification and the live task. */
export type GroupStatus = 'overdue' | 'reminder' | 'unblocked' | 'assigned' | 'system' | 'done' | 'rescheduled' | 'deleted';

export interface NotificationGroup {
  /** The task id, or the notification id for notifications without a task. */
  key: string;
  task: Task | null;
  taskId: string | null;
  /** The notification shown on the row: the latest actionable one. */
  primary: AppNotification;
  /** Older or superseded notifications for the same task, newest first. */
  history: AppNotification[];
  /** Every notification in the group, newest first. */
  notes: AppNotification[];
  unread: number;
  latestAt: number;
  status: GroupStatus;
  /** The task is open and overdue: offer Mark done and Reschedule. */
  actionable: boolean;
  title: string;
}

/** Task title from a notification title written by the store ("X is overdue", "“X” is ready to start"). */
export function titleFromNote(n: AppNotification): string {
  if (n.kind === 'overdue') return n.title.replace(/ is overdue$/, '');
  if (n.kind === 'unblocked') return n.title.replace(/^“(.*)” is ready to start$/, '$1');
  return n.title;
}

/**
 * Group notifications by task. When a task is overdue, its overdue alert becomes the row and earlier start
 * reminders move into history. Groups are ordered by their newest notification.
 */
export function groupNotifications(notes: readonly AppNotification[], tasksById: ReadonlyMap<string, Task>, now = Date.now()): NotificationGroup[] {
  const byKey = new Map<string, AppNotification[]>();
  for (const n of notes) {
    const key = n.taskId ?? `note:${n.id}`;
    const list = byKey.get(key);
    if (list) list.push(n);
    else byKey.set(key, [n]);
  }
  const groups: NotificationGroup[] = [];
  for (const [key, list] of byKey) {
    list.sort((a, b) => b.createdAt - a.createdAt);
    const newest = list[0] as AppNotification;
    const taskId = newest.taskId;
    const found = taskId ? tasksById.get(taskId) : undefined;
    const task = found && live(found) ? found : null;
    const overdueNote = list.find((n) => n.kind === 'overdue');
    const stillOverdue = !!task && !isDone(task) && isOverdue(task, now);
    // Overdue outranks reminders sent before it; otherwise the newest notification leads.
    const primary = overdueNote && (stillOverdue || overdueNote === newest) ? overdueNote : newest;
    let status: GroupStatus;
    if (taskId && !task) status = 'deleted';
    else if (task && isDone(task)) status = 'done';
    else if (primary.kind === 'overdue') status = stillOverdue ? 'overdue' : 'rescheduled';
    else status = primary.kind;
    groups.push({
      key,
      task,
      taskId,
      primary,
      history: list.filter((n) => n !== primary),
      notes: list,
      unread: list.filter((n) => !n.readAt).length,
      latestAt: newest.createdAt,
      status,
      actionable: status === 'overdue',
      title: task?.title ?? titleFromNote(primary),
    });
  }
  return groups.sort((a, b) => b.latestAt - a.latestAt);
}

/** Groups with activity today come first; the rest go under "Earlier". */
export function splitByDay(groups: readonly NotificationGroup[], now = Date.now()): { recent: NotificationGroup[]; earlier: NotificationGroup[] } {
  const cutoff = startOfDay(now).getTime();
  return { recent: groups.filter((g) => g.latestAt >= cutoff), earlier: groups.filter((g) => g.latestAt < cutoff) };
}

export const STATUS_LABEL: Record<GroupStatus, string> = {
  overdue: 'Overdue',
  reminder: 'Reminder',
  unblocked: 'Ready to start',
  assigned: 'Assigned to you',
  system: 'Update',
  done: 'Completed',
  rescheduled: 'Rescheduled',
  deleted: 'Task deleted',
};
