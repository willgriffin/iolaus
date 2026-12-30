import type { BoundedReadTiming } from './bounded-reads.js';

const WINDOW_MS = 60_000;

const lastLogged = new Map<string, { at: number; skipped: number }>();

/**
 * Logs how long the opportunity context took to load and where the time went.
 * One line a minute for list pages and one for detail pages; loads in between
 * are counted, not printed. Durations and counts only. A load of exactly one
 * row is reported as a detail page.
 */
export function logOpportunityContextTiming(
  rows: number,
  timing: BoundedReadTiming,
  now: number = Date.now(),
  log: (line: string) => void = console.info,
): void {
  // Timing must never change what a page shows.
  try {
    const page = rows === 1 ? 'detail' : 'list';
    const previous = lastLogged.get(page);
    if (previous && now - previous.at < WINDOW_MS) {
      previous.skipped += 1;
      return;
    }
    lastLogged.set(page, { at: now, skipped: 0 });
    log(
      JSON.stringify({
        event: 'opportunity_context.timing',
        page,
        rows,
        totalMs: timing.totalMs,
        capacity: timing.capacity,
        peakInFlight: timing.peakInFlight,
        reads: timing.reads,
        loadsSinceLastLine: previous?.skipped ?? 0,
      }),
    );
  } catch {
    // A log line that cannot be written is not worth failing a page for.
  }
}

/** Test seam: forget what was logged. */
export function resetOpportunityContextTimingLog(): void {
  lastLogged.clear();
}
