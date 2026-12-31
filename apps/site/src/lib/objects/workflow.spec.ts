import { describe, expect, it } from 'vitest';
import {
  taskKanbanColumnDefinitions,
  taskKanbanLaneDefinitions,
} from './workflow';

describe('task workflow board lanes', () => {
  it('groups every detailed kanban column into fewer display lanes', () => {
    const detailedColumns = taskKanbanColumnDefinitions.map(
      (definition) => definition.value,
    );
    const laneColumns = taskKanbanLaneDefinitions.flatMap((lane) => [
      ...lane.columns,
    ]);

    expect(taskKanbanLaneDefinitions.map((lane) => lane.label)).toEqual([
      'Shortlist',
      'Applying',
      'Applied',
    ]);
    expect(laneColumns).toHaveLength(new Set(laneColumns).size);
    expect([...laneColumns].sort()).toEqual([...detailedColumns].sort());
  });
});

describe('task status filter', () => {
  it('lists only active statuses when no status is chosen', async () => {
    const { openWorkTaskStatusFilter, taskStatusMatchesFilter } = await import(
      './workflow'
    );
    for (const filter of [undefined, null, '', openWorkTaskStatusFilter]) {
      expect(taskStatusMatchesFilter('open', filter)).toBe(true);
      expect(taskStatusMatchesFilter('in_progress', filter)).toBe(true);
      expect(taskStatusMatchesFilter('blocked', filter)).toBe(true);
      expect(taskStatusMatchesFilter('done', filter)).toBe(false);
      expect(taskStatusMatchesFilter('canceled', filter)).toBe(false);
    }
  });

  it('lists everything under "all" and one status under its own value', async () => {
    const { taskStatusMatchesFilter } = await import('./workflow');
    expect(taskStatusMatchesFilter('done', 'all')).toBe(true);
    expect(taskStatusMatchesFilter('done', 'done')).toBe(true);
    expect(taskStatusMatchesFilter('open', 'done')).toBe(false);
    // A task stored with no status is open.
    expect(taskStatusMatchesFilter('', 'open')).toBe(true);
  });
});
