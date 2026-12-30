/**
 * Where one source crawl spends its time.
 *
 * The caller owns the timer and hands it to the crawl, which fills it as it
 * goes. That is what makes a crawl cut off at its time limit measurable: the
 * crawl rejects, or never settles, and the caller still reads the timer.
 *
 * Phases are exclusive. Time spent in a phase started inside another one is
 * counted once, in the inner phase, so the phases plus `other` add up to the
 * crawl's wall time. A crawl processes one posting at a time, which is what
 * lets nested phases be told apart; fetches can overlap and are therefore
 * counted separately, not as a phase.
 *
 * A snapshot holds counts and durations only. It never carries a URL, a
 * company or a posting title, so it is safe to log.
 */

export const SOURCE_CRAWL_TIMING_PHASES = [
  /** Fetching and parsing the board's listing. */
  'listing',
  /** Resolving a posting's root URL and its detail. */
  'resolve',
  /** Crawl-item accounting writes. */
  'accounting',
  /** Looking a posting up among stored opportunities. */
  'identityLookup',
  /** Taking and releasing the per-posting identity locks. */
  'identityLocks',
  /** Fetching public pages to find a company's website and careers URL. */
  'companyDiscovery',
  /** Reading and writing the company record. */
  'companyRecord',
  /** Writing the opportunity. */
  'opportunityWrite',
  /** Ensuring the posting's analysis record and job. */
  'analysis',
  /** Per-posting follow-up after the terminal write. */
  'followUp',
  /** End-of-crawl accounting and board reconciliation. */
  'reconcile',
] as const;

export type SourceCrawlTimingPhase =
  (typeof SOURCE_CRAWL_TIMING_PHASES)[number];

export const SOURCE_CRAWL_TIMING_COUNTERS = [
  /** Company discoveries that fetched pages. */
  'companyDiscoveries',
  /** Postings that reused a discovery made earlier in the same crawl. */
  'companyDiscoveriesReused',
  /** Postings whose stored company already had what discovery looks for. */
  'companyDiscoveriesSkipped',
  /** Postings that took a complete company's id from earlier in the crawl. */
  'companyRecordsReused',
] as const;

export type SourceCrawlTimingCounter =
  (typeof SOURCE_CRAWL_TIMING_COUNTERS)[number];

export interface SourceCrawlTimingSnapshot {
  /** Postings the listing returned, known before the first one is processed. */
  listed: number;
  /** Postings the crawl started to process. */
  processed: number;
  /** Wall time from the start of the crawl to its end, or to now. */
  totalMs: number;
  phaseMs: Record<SourceCrawlTimingPhase, number>;
  /** Wall time not inside any phase. */
  otherMs: number;
  /** Per-posting requests made through the crawl's fetch. */
  fetches: number;
  /**
   * Time from each of those requests to its response headers, summed.
   * Requests can overlap, and they run inside phases, so this is not a share
   * of `totalMs`.
   */
  fetchMs: number;
  counts: Record<SourceCrawlTimingCounter, number>;
}

type FetchFunction = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Response>;

interface Frame {
  began: number;
  childMs: number;
  parent: Frame | null;
  phase: SourceCrawlTimingPhase;
}

export interface SourceCrawlTimer {
  /** Mark the crawl as started. Later calls are ignored. */
  start(): void;
  /** Mark the crawl as ended. Later calls are ignored. */
  finish(): void;
  /** Run `work` and add its own time, less nested phases, to `phase`. */
  time<T>(phase: SourceCrawlTimingPhase, work: () => Promise<T>): Promise<T>;
  count(counter: SourceCrawlTimingCounter, by?: number): void;
  setListed(listed: number): void;
  addProcessed(): void;
  /** A fetch that counts its calls and the time to their response headers. */
  wrapFetch<F extends FetchFunction>(fetchImpl: F): F;
  snapshot(): SourceCrawlTimingSnapshot;
}

function zeroed<K extends string>(keys: readonly K[]): Record<K, number> {
  return Object.fromEntries(keys.map((key) => [key, 0])) as Record<K, number>;
}

export function createSourceCrawlTimer(
  now: () => number = () => performance.now(),
): SourceCrawlTimer {
  const phaseMs = zeroed(SOURCE_CRAWL_TIMING_PHASES);
  const counts = zeroed(SOURCE_CRAWL_TIMING_COUNTERS);
  let startedAt: number | null = null;
  let finishedAt: number | null = null;
  let current: Frame | null = null;
  let listed = 0;
  let processed = 0;
  let fetches = 0;
  let fetchMs = 0;

  return {
    start() {
      startedAt ??= now();
    },
    finish() {
      if (startedAt !== null) finishedAt ??= now();
    },
    async time(phase, work) {
      const began = now();
      const frame: Frame = { began, childMs: 0, parent: current, phase };
      current = frame;
      try {
        return await work();
      } finally {
        const elapsed = now() - began;
        phaseMs[phase] += Math.max(0, elapsed - frame.childMs);
        if (frame.parent) frame.parent.childMs += elapsed;
        current = frame.parent;
      }
    },
    count(counter, by = 1) {
      counts[counter] += by;
    },
    setListed(value) {
      listed = value;
    },
    addProcessed() {
      processed += 1;
    },
    wrapFetch<F extends FetchFunction>(fetchImpl: F): F {
      const timed = async (input: string | URL, init?: RequestInit) => {
        const began = now();
        fetches += 1;
        try {
          return await fetchImpl(input, init);
        } finally {
          fetchMs += now() - began;
        }
      };
      return timed as unknown as F;
    },
    snapshot() {
      const totalMs =
        startedAt === null ? 0 : (finishedAt ?? now()) - startedAt;
      // A phase still open (a crawl read while it runs, or one hung in a
      // request that never returned) is credited up to now, so the phase a
      // crawl is stuck in shows as that phase and not as unexplained time.
      const at = finishedAt ?? now();
      const open = zeroed(SOURCE_CRAWL_TIMING_PHASES);
      let innerElapsed = 0;
      for (let frame = current; frame; frame = frame.parent) {
        const elapsed = Math.max(0, at - frame.began);
        open[frame.phase] += Math.max(
          0,
          elapsed - frame.childMs - innerElapsed,
        );
        innerElapsed = elapsed;
      }
      const phaseTotal = (phase: SourceCrawlTimingPhase) =>
        phaseMs[phase] + open[phase];
      const inPhases = SOURCE_CRAWL_TIMING_PHASES.reduce(
        (sum, phase) => sum + phaseTotal(phase),
        0,
      );
      const round = (value: number) => Math.round(value);
      return {
        counts: { ...counts },
        fetchMs: round(fetchMs),
        fetches,
        listed,
        otherMs: round(Math.max(0, totalMs - inPhases)),
        phaseMs: Object.fromEntries(
          SOURCE_CRAWL_TIMING_PHASES.map((phase) => [
            phase,
            round(phaseTotal(phase)),
          ]),
        ) as Record<SourceCrawlTimingPhase, number>,
        processed,
        totalMs: round(totalMs),
      };
    },
  };
}

/** One line for a crawl's `notes`: counts and durations, nothing else. */
export function sourceCrawlTimingNote(
  snapshot: SourceCrawlTimingSnapshot,
): string {
  return `timing ${JSON.stringify(snapshot)}`;
}
