const MAX_LABEL_LENGTH = 80;

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function day(value: unknown): string {
  if (!(value instanceof Date) && typeof value !== 'string') return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
}

/**
 * A label for a task stored without a title, from the fields it does have:
 * the first line of its description, else the day it was added.
 */
export function untitledTaskLabel(task: Record<string, unknown>): string {
  const firstLine = text(task.description).split('\n')[0]?.trim() ?? '';
  if (firstLine) {
    return firstLine.length > MAX_LABEL_LENGTH
      ? `${firstLine.slice(0, MAX_LABEL_LENGTH - 1).trimEnd()}…`
      : firstLine;
  }
  const added = day(task.created_at ?? task.createdAt);
  return added ? `Untitled task added ${added}` : 'Untitled task';
}

/** The title to show for a task: resolved, stored, or a fallback label. */
export function taskLabel(task: Record<string, unknown>): string {
  return text(task.displayTitle) || text(task.title) || untitledTaskLabel(task);
}
