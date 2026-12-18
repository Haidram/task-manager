import { describe, expect, test } from 'vitest';
import { agendaSummary, agendaTitle, dayAgenda, durationLabel } from '../../src/app/lib/agenda';
import { MINUTE } from '../../src/app/lib/dates';
import type { Task } from '../../src/app/lib/types';

const DAY = new Date(2027, 0, 7).getTime(); // Thursday
const at = (h: number, m = 0, day = DAY) => day + (h * 60 + m) * MINUTE;
const task = (id: string, over: Partial<Task>) => ({ id, title: id, allDay: false, startAt: null, dueAt: null, estimateMin: null, ...over }) as Task;

describe('dayAgenda', () => {
  test('lists timed blocks on the day in time order and skips all-day and other days', () => {
    const items = dayAgenda(
      [
        task('late', { startAt: at(14), dueAt: at(15, 30) }),
        task('early', { dueAt: at(9), estimateMin: 45 }),
        task('allday', { dueAt: DAY, allDay: true }),
        task('tomorrow', { startAt: at(10, 0, DAY + 86_400_000), dueAt: at(11, 0, DAY + 86_400_000) }),
        task('undated', {}),
      ],
      DAY,
    );
    expect(items.map((i) => [i.task.id, i.minutes])).toEqual([
      ['early', 45],
      ['late', 90],
    ]);
  });

  test('clips a block that starts the evening before to this day', () => {
    const [item] = dayAgenda([task('overnight', { startAt: at(23, 0, DAY - 86_400_000), dueAt: at(1) })], DAY);
    expect(item?.start).toBe(DAY);
    expect(item?.minutes).toBe(60);
  });
});

describe('agenda labels', () => {
  test('summary counts blocks and hours', () => {
    const items = dayAgenda([task('a', { startAt: at(9), dueAt: at(10) }), task('b', { startAt: at(11), dueAt: at(12, 30) })], DAY);
    expect(agendaSummary(items)).toBe('2 blocks · 2.5 hours scheduled');
    expect(agendaSummary(items.slice(0, 1))).toBe('1 block · 1 hour scheduled');
    expect(agendaSummary([])).toBe('0 blocks · 0 hours scheduled');
  });

  test('title names the day unless it is today', () => {
    expect(agendaTitle(DAY, at(12))).toBe('Today’s agenda');
    expect(agendaTitle(DAY + 86_400_000, at(12))).toBe('Friday’s agenda');
  });

  test('duration is in minutes', () => {
    expect(durationLabel(60)).toBe('60 min');
  });
});
