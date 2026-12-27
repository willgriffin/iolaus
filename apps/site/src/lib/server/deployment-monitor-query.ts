/**
 * How long a timed-out crawl counts as an actionable provider fault. Timed-out
 * rows are kept for audit, and recovering a backlog adds one per stale crawl,
 * so the monitor alerts on the crawls that started inside this window rather
 * than on every timeout in history. A day covers a daily operator look; a
 * source that keeps timing out keeps producing fresh rows and stays visible.
 */
export const SOURCE_CRAWL_TIMEOUT_ALERT_WINDOW_MS = 24 * 60 * 60_000;

/**
 * SQL contract for the monitor's PostgreSQL role. It deliberately names only
 * aggregate-safe columns (status, started_at, finished_at); operators may
 * grant these columns directly or expose equivalent aggregate views to the
 * monitor role.
 *
 * A timeout is dated by when the crawl started, not when it was marked: the
 * watchdog stamps finished_at as it reaps, so a crawl recovered today from a
 * weeks-old backlog is history. The finish time is the fallback when no start
 * time was recorded; a row with neither is counted only in the total.
 */
export const sourceCrawlMonitorQuery = `SELECT
  COUNT(*) FILTER (WHERE status IN ('queued', 'pending')) AS queued,
  COUNT(*) FILTER (
    WHERE status = 'running' AND finished_at IS NULL AND started_at > ?
  ) AS active,
  COUNT(*) FILTER (
    WHERE status = 'running' AND finished_at IS NULL
      AND (started_at IS NULL OR started_at <= ?)
  ) AS stale_running,
  COUNT(*) FILTER (WHERE status = 'timed_out') AS timed_out,
  COUNT(*) FILTER (
    WHERE status = 'timed_out' AND COALESCE(started_at, finished_at) > ?
  ) AS timed_out_recent
FROM source_crawls`;

/** Positional parameters for {@link sourceCrawlMonitorQuery}. */
export function sourceCrawlMonitorParameters(
  now: Date,
  staleAfterMs: number,
): [Date, Date, Date] {
  const staleDeadline = new Date(now.getTime() - staleAfterMs);
  return [
    staleDeadline,
    staleDeadline,
    new Date(now.getTime() - SOURCE_CRAWL_TIMEOUT_ALERT_WINDOW_MS),
  ];
}

export function jobMonitorQuery(placeholders: string): string {
  return `SELECT CAST(queue AS TEXT) AS queue,
    CAST(status AS TEXT) AS status,
    COUNT(*) AS count
  FROM _smrt_jobs
  WHERE queue IN (${placeholders})
    AND status IN ('pending', 'running')
  GROUP BY queue, status
  ORDER BY queue, status`;
}
