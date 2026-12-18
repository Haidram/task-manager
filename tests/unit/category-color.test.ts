import { describe, expect, test } from 'vitest';
import { makeStarter } from '../../src/app/lib/seed';
import { newCategoryColor } from '../../src/app/lib/store';
import type { Category } from '../../src/app/lib/types';

describe('newCategoryColor', () => {
  test('Work, Product and Personal get their design colours whatever exists', () => {
    const existing: Category[] = [{ id: 'a', name: 'Errands', color: 'blue' }];
    expect(newCategoryColor('Work', existing)).toBe('blue');
    expect(newCategoryColor(' product ', existing)).toBe('violet');
    expect(newCategoryColor('PERSONAL', existing)).toBe('amber');
  });

  test('other names get the first colour not yet in use', () => {
    const existing: Category[] = [
      { id: 'w', name: 'Work', color: 'blue' },
      { id: 'p', name: 'Personal', color: 'amber' },
    ];
    expect(newCategoryColor('Errands', existing)).toBe('violet');
  });

  test('the starter Personal category is amber, matching the calendar legend', () => {
    const personal = makeStarter({ name: 'Ada', email: 'ada@example.com' } as Parameters<typeof makeStarter>[0]).categories.find((c) => c.name === 'Personal');
    expect(personal?.color).toBe('amber');
  });
});
