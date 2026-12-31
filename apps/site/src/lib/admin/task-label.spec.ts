import { describe, expect, it } from 'vitest';
import { taskLabel, untitledTaskLabel } from './task-label';

describe('task labels', () => {
  it('prefers the resolved title, then the stored one', () => {
    expect(taskLabel({ displayTitle: 'Named', title: 'Stored' })).toBe('Named');
    expect(taskLabel({ displayTitle: '', title: ' Stored ' })).toBe('Stored');
  });

  it('labels a task with no title from the first line of its description', () => {
    expect(
      taskLabel({ description: '\n  Fictional first line.\nSecond line.' }),
    ).toBe('Fictional first line.');
    const long = untitledTaskLabel({ description: 'x'.repeat(200) });
    expect(long).toHaveLength(80);
    expect(long.endsWith('…')).toBe(true);
  });

  it('falls back to the day the task was added', () => {
    expect(
      taskLabel({ title: '', created_at: '2026-11-02T15:12:00.000Z' }),
    ).toBe('Untitled task added 2026-11-02');
    expect(taskLabel({ createdAt: new Date('2026-11-03T01:00:00.000Z') })).toBe(
      'Untitled task added 2026-11-03',
    );
  });

  it('says only that it is untitled when the task holds nothing else', () => {
    expect(taskLabel({})).toBe('Untitled task');
    expect(taskLabel({ created_at: 'not a date' })).toBe('Untitled task');
  });
});
