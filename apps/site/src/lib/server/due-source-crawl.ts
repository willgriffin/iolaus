import { SourceCrawlTimeLimitError } from './source-crawl-time-limit.js';
import {
  createSourceCrawlTimer,
  type SourceCrawlTimer,
  type SourceCrawlTimingSnapshot,
} from './source-crawl-timing.js';
import { cronForSourceCadence, nextRunForCron } from './source-schedules.js';

/**
 * Operator-run recurring crawl for shared hosted deployments.
 *
 * Shared mode refuses unbound `Source.crawl` jobs (they need an explicit operator
 * dispatch) and no hosted runner dispatches the bound ones, so scheduled crawls
 * never run there. This selects the sources whose own cadence says they are due
 * so a Kubernetes CronJob (an explicit operator action) can crawl them in
 * bounded batches with the existing crawler, then advance each source's
 * `nextCheckAt` itself.
 */

export interface DueSourceCandidate {
  id?: string | null;
  isActive?: boolean | null;
  lastCheckedAt?: Date | string | null;
  name?: string | null;
  nextCheckAt?: Date | string | null;
  parentSourceId?: string | null;
  refreshCadence?: string | null;
  sourceRole?: string | null;
}

/** Cooldown after a failed crawl so a broken source is not retried every tick. */
export const FAILED_CRAWL_COOLDOWN_MS = 6 * 60 * 60 * 1000;

function instant(value: Date | string | null | undefined): number | null {
  if (value == null || value === '') return null;
  const time = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

/**
 * Active root sources with a cadence whose `nextCheckAt` has passed (or was
 * never set), most overdue first, at most `max`.
 */
export function selectDueSources<T extends DueSourceCandidate>(
  sources: readonly T[],
  now: Date,
  max: number,
): T[] {
  const limit = Math.max(0, Math.floor(max));
  const due = sources
    .filter((source) => {
      if (source.isActive !== true) return false;
      if (source.sourceRole !== 'root') return false;
      if (source.parentSourceId) return false;
      if (!cronForSourceCadence(source.refreshCadence, source)) return false;
      const next = instant(source.nextCheckAt);
      return next === null || next <= now.getTime();
    })
    .map((source) => ({
      source,
      next: instant(source.nextCheckAt) ?? Number.NEGATIVE_INFINITY,
    }));
  due.sort(
    (a, b) =>
      a.next - b.next ||
      String(a.source.id ?? '').localeCompare(String(b.source.id ?? '')),
  );
  return due.slice(0, limit).map((entry) => entry.source);
}

/** The next time a source is due after a crawl finished at `now`. */
export function nextCheckAfter(
  source: DueSourceCandidate,
  now: Date,
  failed: boolean,
): Date {
  if (failed) return new Date(now.getTime() + FAILED_CRAWL_COOLDOWN_MS);
  const cron = cronForSourceCadence(source.refreshCadence, source);
  return cron
    ? nextRunForCron(cron, now)
    : new Date(now.getTime() + FAILED_CRAWL_COOLDOWN_MS);
}

export interface CrawlableDueSource extends DueSourceCandidate {
  lastCheckedAt?: Date | string | null;
  nextCheckAt?: Date | string | null;
  save?: () => Promise<unknown>;
}

const DEFAULT_ABORT_GRACE_MS = 15_000;

interface CrawlSummary {
  candidates: number;
  created: number;
  errors: string[];
}

export interface CrawlDueSourceDependencies<S extends CrawlableDueSource> {
  /**
   * Runs the crawl. It should hand `timer` to the crawler, which fills it as
   * it goes, so that a crawl cut off at the limit is still measured.
   */
  crawl: (
    source: S,
    signal: AbortSignal,
    timer: SourceCrawlTimer,
  ) => Promise<{ candidates: number; created: number; errors: string[] }>;
  /** Fresh read of one source; the startup snapshot is never trusted. */
  get: (id: string) => Promise<S | null | undefined>;
  now?: () => Date;
  timeoutMs: number;
  /**
   * How long to wait, after a timed-out crawl is aborted, for it to stop and
   * record its own terminal state. Defaults to 15 seconds. A crawl that is
   * still hung after that is left to the stale-crawl watchdog.
   */
  abortGraceMs?: number;
}

export interface CrawlDueSourceResult {
  candidates: number;
  created: number;
  outcome: 'crawled' | 'failed' | 'skipped' | 'timed-out';
  /**
   * Set on a timed-out crawl only. True when the crawl ended after the abort,
   * so nothing of it is still running and the caller can carry on. False when
   * it was still going after the grace period: a request that cannot be
   * cancelled keeps the process busy, so the caller should stop.
   */
  stopped?: boolean;
  /**
   * Where the crawl spent its time, on every result but a skipped one. It is
   * read from the timer, not from the crawl's return value, so a crawl that
   * was cut off, or is still hung, reports what it had done so far.
   */
  timing?: SourceCrawlTimingSnapshot;
}

/**
 * Exit code for one due-source run. A run in which any crawl timed out, or in
 * which every attempted crawl failed, must not look healthy.
 */
export function dueSourceRunExitCode(totals: {
  attempted: number;
  failed: number;
  timedOut: number;
}): 0 | 1 {
  if (totals.timedOut > 0) return 1;
  return totals.attempted > 0 && totals.failed === totals.attempted ? 1 : 0;
}

export type DueSourceCrawlLogEntry = SourceCrawlTimingSnapshot & {
  outcome: CrawlDueSourceResult['outcome'];
  stopped?: boolean;
};

/**
 * One crawl's line in the run's log: its outcome and its timing. Counts and
 * durations only. A source that was skipped ran no crawl and has no entry.
 */
export function dueSourceCrawlLogEntry(
  result: CrawlDueSourceResult,
): DueSourceCrawlLogEntry | null {
  if (result.outcome === 'skipped' || !result.timing) return null;
  return {
    outcome: result.outcome,
    ...(result.stopped === undefined ? {} : { stopped: result.stopped }),
    ...result.timing,
  };
}

function stillDue(source: DueSourceCandidate | null | undefined): boolean {
  return (
    Boolean(source) &&
    source?.isActive === true &&
    source.sourceRole === 'root' &&
    !source.parentSourceId
  );
}

function crawledResult(summary: CrawlSummary): CrawlDueSourceResult {
  // Board reconciliation needs a verified workspace subject in shared mode and
  // is reported as an error; a crawl that still saw postings is a success.
  const failed = summary.candidates === 0 && summary.errors.length > 0;
  return {
    candidates: summary.candidates,
    created: summary.created,
    outcome: failed ? 'failed' : 'crawled',
  };
}

/**
 * Crawl one due source. The source is re-read right before the crawl and again
 * before bookkeeping so an operator edit made during a long run (deactivating a
 * source, changing its cadence) is respected and never overwritten; only
 * `lastCheckedAt` and `nextCheckAt` are written.
 */
export async function crawlDueSource<S extends CrawlableDueSource>(
  id: string,
  dependencies: CrawlDueSourceDependencies<S>,
): Promise<CrawlDueSourceResult> {
  const now = dependencies.now ?? (() => new Date());
  const source = await dependencies.get(id);
  if (!source || !stillDue(source)) {
    return { candidates: 0, created: 0, outcome: 'skipped' };
  }
  let result: CrawlDueSourceResult;
  const timer = createSourceCrawlTimer();
  const controller = new AbortController();
  let crawl: Promise<CrawlSummary> | undefined;
  let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_resolve, reject) => {
      timeoutTimer = setTimeout(() => {
        // Settle the race as a timeout before aborting, or the abort's own
        // rejection would win and be misreported as an ordinary failure.
        reject(new Error('timed out'));
        controller.abort(new SourceCrawlTimeLimitError());
      }, dependencies.timeoutMs);
    });
    crawl = dependencies.crawl(source, controller.signal, timer);
    const summary = await Promise.race([crawl, timeout]);
    result = crawledResult(summary);
  } catch (error) {
    const timedOut = error instanceof Error && error.message === 'timed out';
    let late: CrawlSummary | undefined;
    let stopped = false;
    if (timedOut && crawl) {
      // The abort only asks the crawl to stop. Give it a bounded moment to
      // finish or fail its own crawl record, so the caller does not exit and
      // leave that record running for the watchdog to find.
      let grace: ReturnType<typeof setTimeout> | undefined;
      late = await Promise.race([
        crawl.then(
          (summary) => summary,
          () => {
            // The crawl gave up after the abort, so nothing of it is still
            // running. It normally records itself as timed out on the way
            // out; if that write failed, the watchdog ends the row later.
            stopped = true;
            return undefined;
          },
        ),
        new Promise<undefined>((resolve) => {
          grace = setTimeout(
            () => resolve(undefined),
            dependencies.abortGraceMs ?? DEFAULT_ABORT_GRACE_MS,
          );
        }),
      ]);
      if (grace) clearTimeout(grace);
    }
    // A crawl that was already past its last abort check can still complete
    // inside the grace period. That is a finished crawl, not a timeout.
    result = late
      ? crawledResult(late)
      : timedOut
        ? { candidates: 0, created: 0, outcome: 'timed-out', stopped }
        : { candidates: 0, created: 0, outcome: 'failed' };
  } finally {
    if (timeoutTimer) clearTimeout(timeoutTimer);
  }
  result.timing = timer.snapshot();
  const latest = await dependencies.get(id);
  if (latest && stillDue(latest)) {
    const finished = now();
    latest.lastCheckedAt = finished;
    latest.nextCheckAt = nextCheckAfter(
      latest,
      finished,
      result.outcome === 'failed' || result.outcome === 'timed-out',
    );
    await latest.save?.();
  }
  return result;
}
