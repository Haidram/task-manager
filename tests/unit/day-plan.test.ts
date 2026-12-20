import { describe, expect, test } from 'vitest';
import { suggestDayPlan } from '../../src/app/lib/day-plan';
import { makeSeed } from '../../src/app/lib/seed';
import type { Task } from '../../src/app/lib/types';

const NOW = new Date(2026, 5, 10, 9, 7).getTime();
const seed = makeSeed({ id: 'me', name: 'Test User', email: 'test@example.com', title: '' }, NOW);

function task(id: string, title: string, dueAt: number | null, priority: Task['priority'] = 'medium', estimateMin: number | null = 45): Task {
  const template = seed.tasks.at(0);
  if (!template) throw new Error('Seed task required');
  return {
    ...template,
    id,
    title,
    dueAt,
    startAt: null,
    allDay: false,
    priority,
    estimateMin,
    plannedFor: '2026-06-10',
    dependsOn: [],
    status: 'todo',
    deletedAt: null,
    type: 'one_time',
  };
}

describe('suggestDayPlan', () => {
  test('a saved range stays editable and reserves its slot until regeneration', () => {
    const startAt = new Date(2026, 5, 10, 9, 30).getTime();
    const endAt = new Date(2026, 5, 10, 10, 30).getTime();
    const saved = { ...task('saved', 'Saved', endAt, 'low', 60), startAt };
    const other = task('early', 'Earlier deadline', startAt);
    const settings = { preservePlannedTimes: true };
    const result = suggestDayPlan([other, saved], [], NOW, settings);
    expect(result.blocks[0]).toMatchObject({ kind: 'task', taskId: 'saved', startAt, endAt });
    expect(result.blocks[1]?.startAt).toBe(endAt);
    const fresh = suggestDayPlan([other, saved], [], NOW, settings, true);
    expect(fresh.blocks[0]?.startAt).toBe(fresh.startAt);
  });

  test('rounds start time up, places tasks around events, and honors due order', () => {
    const dueSoon = task('a', 'Due soon', new Date(2026, 5, 10, 11).getTime(), 'low');
    const dueLater = task('b', 'Due later', new Date(2026, 5, 10, 14).getTime(), 'high');
    const plan = suggestDayPlan([dueLater, dueSoon], [{ id: 'event-1', title: 'Stand-up', startAt: new Date(2026, 5, 10, 10).getTime(), endAt: new Date(2026, 5, 10, 10, 30).getTime(), categoryId: null }], NOW);
    expect(new Date(plan.startAt).getMinutes()).toBe(15);
    expect(plan.blocks.map((block) => [block.title, new Date(block.startAt as number).getHours(), new Date(block.startAt as number).getMinutes()])).toEqual([
      ['Due soon', 9, 15],
      ['Stand-up', 10, 0],
      ['Due later', 10, 30],
    ]);
    expect(plan.unscheduled).toHaveLength(0);
  });

  test('marks an assigned task late when it cannot finish by its due time', () => {
    const taskDueSoon = task('late', 'Too close', new Date(2026, 5, 10, 9, 20).getTime(), 'high', 60);
    const plan = suggestDayPlan([taskDueSoon], [], NOW);
    expect(plan.blocks[0]?.mightBeLate).toBe(true);
  });

  test('keeps tasks that do not fit in the unscheduled list', () => {
    const lateNow = new Date(2026, 5, 10, 17, 30).getTime();
    const taskTooLong = task('long', 'Too long', null, 'medium', 60);
    const plan = suggestDayPlan([taskTooLong], [], lateNow);
    expect(plan.blocks).toHaveLength(0);
    expect(plan.unscheduled.map((block) => block.title)).toEqual(['Too long']);
  });

  test('regeneration prioritizes priority before due time', () => {
    const soonLow = task('a', 'Due first', new Date(2026, 5, 10, 11).getTime(), 'low');
    const laterHigh = task('b', 'High priority', new Date(2026, 5, 10, 16).getTime(), 'high');
    const plan = suggestDayPlan([soonLow, laterHigh], [], NOW, {}, true);
    expect(plan.blocks.map((block) => block.title)).toEqual(['High priority', 'Due first']);
  });
});
