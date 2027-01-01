/**
 * A date-only field (`kind: 'date'`) is stored as midnight UTC, so it is a
 * calendar date, not an instant: format it in UTC or it reads a day early for
 * every viewer west of UTC. Timestamps keep the viewer's own time zone.
 */
export function formatAdminDate(
  value: string | Date,
  options: { dateOnly?: boolean } = {},
): string {
  const date =
    value instanceof Date
      ? value
      : new Date(options.dateOnly ? asUtcText(value) : value);
  if (Number.isNaN(date.getTime())) return String(value);
  if (options.dateOnly) {
    return new Intl.DateTimeFormat('en', {
      day: 'numeric',
      month: 'short',
      timeZone: 'UTC',
      year: 'numeric',
    }).format(date);
  }
  return new Intl.DateTimeFormat('en', {
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

/**
 * Text with a time but no zone is read as UTC, so a stored day is never
 * re-read as local time. A two-digit offset (`+00`) is completed to `+00:00`.
 */
function asUtcText(value: string): string {
  const text = value.trim().replace(' ', 'T');
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(text))
    return `${text}Z`;
  if (/T\d{2}:\d{2}.*[+-]\d{2}$/.test(text)) return `${text}:00`;
  return text;
}
