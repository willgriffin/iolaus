/**
 * SQL contract for the monitor's PostgreSQL role. It deliberately names only
 * aggregate-safe columns; operators may grant these columns directly or expose
 * equivalent aggregate views to the monitor role.
 */
export const SOURCE_CRAWL_MONITOR_LOOKBACK_MS = 24 * 60 * 60 * 1000;

/**
 * Only current failures are actionable. Terminal history (timed-out rows) and
 * long-abandoned running rows older than the lookback never fail the monitor;
 * they would otherwise keep every run red forever after one old incident.
 * Parameters, in order: see {@link sourceCrawlMonitorParams}.
 */
export const sourceCrawlMonitorQuery = `SELECT
  COUNT(*) FILTER (WHERE status IN ('queued', 'pending')) AS queued,
  COUNT(*) FILTER (
    WHERE status = 'running' AND finished_at IS NULL AND started_at > ?
  ) AS active,
  COUNT(*) FILTER (
    WHERE status = 'running' AND finished_at IS NULL
      AND started_at <= ? AND started_at > ?
  ) AS stale_running,
  COUNT(*) FILTER (
    WHERE status = 'timed_out' AND COALESCE(finished_at, started_at) > ?
  ) AS timed_out
FROM source_crawls`;

export function sourceCrawlMonitorParams(
  crawlTimeoutMs: number,
  now: number = Date.now(),
): Date[] {
  const deadline = new Date(now - crawlTimeoutMs);
  const lookback = new Date(now - SOURCE_CRAWL_MONITOR_LOOKBACK_MS);
  return [deadline, deadline, lookback, lookback];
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
