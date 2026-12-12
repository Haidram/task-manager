export type Status = 'todo' | 'in_progress' | 'done';
export type Priority = 'low' | 'medium' | 'high' | 'urgent';
export type TaskType = 'one_time' | 'perpetual';
export type Frequency = 'daily' | 'weekly' | 'monthly' | 'yearly';
export type ThemePref = 'system' | 'light' | 'dark';

export interface Recurrence {
  freq: Frequency;
  interval: number;
  /** 0 = Sunday … 6 = Saturday. Only used when freq is weekly. */
  byWeekday?: number[];
}

export interface Subtask {
  id: string;
  title: string;
  done: boolean;
  completedAt: number | null;
}

export interface Task {
  id: string;
  seq: number;
  title: string;
  description: string;
  status: Status;
  priority: Priority;
  type: TaskType;
  categoryId: string | null;
  assigneeId: string;
  creatorId: string;
  startAt: number | null;
  dueAt: number | null;
  allDay: boolean;
  /** Minutes before the start (or due) time. null = no reminder. */
  reminderMinutes: number | null;
  recurrence: Recurrence | null;
  dependsOn: string[];
  subtasks: Subtask[];
  /** Local date key (YYYY-MM-DD) the task is planned for. */
  plannedFor: string | null;
  estimateMin: number | null;
  position: number;
  createdAt: number;
  updatedAt: number;
  completedAt: number | null;
  deletedAt: number | null;
  /** Log of completions for perpetual tasks. */
  completions: number[];
  source: string | null;
}

export interface Category {
  id: string;
  name: string;
  color: CategoryColor;
}

export type CategoryColor = 'blue' | 'violet' | 'teal' | 'pink' | 'amber' | 'gray';

export interface Member {
  id: string;
  name: string;
  email: string;
}

export type InboxSource = 'email' | 'github' | 'slack' | 'calendar';

export interface InboxItem {
  id: string;
  source: InboxSource;
  from: string;
  title: string;
  body: string;
  receivedAt: number;
  status: 'new' | 'converted' | 'archived';
  taskId: string | null;
}

export interface AppNotification {
  id: string;
  kind: 'reminder' | 'overdue' | 'unblocked' | 'assigned' | 'system';
  taskId: string | null;
  title: string;
  body: string;
  createdAt: number;
  readAt: number | null;
}

export interface Settings {
  theme: ThemePref;
  weekStart: 0 | 1;
  defaultReminder: number;
  dailyCapacityMin: number;
  notify: {
    reminders: boolean;
    overdue: boolean;
    unblocked: boolean;
    browser: boolean;
  };
  sidebarCollapsed: boolean;
}

export interface Profile {
  id: string;
  name: string;
  email: string;
  title: string;
}

export interface AppState {
  version: 1;
  seq: number;
  tasks: Task[];
  categories: Category[];
  members: Member[];
  inbox: InboxItem[];
  notifications: AppNotification[];
  settings: Settings;
  profile: Profile;
  /** taskId → anchor timestamp already notified, so reminders fire once. */
  sentReminders: Record<string, number>;
  sentOverdue: Record<string, number>;
}

export const STATUSES: Status[] = ['todo', 'in_progress', 'done'];
export const PRIORITIES: Priority[] = ['urgent', 'high', 'medium', 'low'];

export const STATUS_LABEL: Record<Status, string> = {
  todo: 'To Do',
  in_progress: 'In Progress',
  done: 'Done',
};

export const PRIORITY_LABEL: Record<Priority, string> = {
  urgent: 'Urgent',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
};

export const PRIORITY_RANK: Record<Priority, number> = { urgent: 0, high: 1, medium: 2, low: 3 };

export const TYPE_LABEL: Record<TaskType, string> = {
  one_time: 'One-time',
  perpetual: 'Perpetual',
};

export const SELF_ID = 'me';
