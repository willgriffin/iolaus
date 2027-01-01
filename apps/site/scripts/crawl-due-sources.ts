// Operator-run recurring crawl for shared hosted deployments (run it from a
// CronJob). See src/lib/server/due-source-crawl.ts for why it exists. Prints
// counts only.
import '../src/lib/server/manifest-preload.js';
import '../src/lib/server/smrt.js';
import {
  crawlDueSource,
  type DueSourceCrawlLogEntry,
  dueSourceCrawlLogEntry,
  dueSourceRunExitCode,
  selectDueSources,
} from '../src/lib/server/due-source-crawl.js';
import { crawlOpportunitySource } from '../src/lib/server/opportunity-source-crawler.js';
import { getCollection } from '../src/lib/server/smrt.js';
import { SOURCE_CRAWL_TIMEOUT_MS } from '../src/lib/server/source-schedules.js';

const usage = `Usage: pnpm --filter @willgriffin/iolaus-site sources:crawl-due -- [--max N] [--budget-minutes M] [--dry-run]

Crawls up to N (default 10) active root sources whose own cadence says they are
due, stopping early after M minutes (default 40), then advances each source's
next check. Output is counts only.`;

const args = process.argv.slice(2).filter((arg) => arg !== '--');
function option(name: string, fallback: number): number {
  const index = args.indexOf(name);
  if (index < 0) return fallback;
  const value = Number(args[index + 1]);
  if (!Number.isFinite(value) || value <= 0) {
    console.error(usage);
    process.exit(2);
  }
  return value;
}
for (const arg of args) {
  if (
    arg.startsWith('--') &&
    !['--budget-minutes', '--dry-run', '--max'].includes(arg)
  ) {
    console.error(usage);
    process.exit(2);
  }
}
const max = option('--max', 10);
const budgetMs = option('--budget-minutes', 40) * 60_000;
const dryRun = args.includes('--dry-run');

type SourceRecord = Record<string, unknown> & {
  id?: string;
  save?: () => Promise<unknown>;
};
const sources = (await getCollection('Source')) as unknown as {
  list: (options: { limit: number; offset?: number }) => Promise<SourceRecord[]>;
};
const all: SourceRecord[] = [];
for (let offset = 0; ; offset += 500) {
  const page = await sources.list({ limit: 500, offset });
  all.push(...page);
  if (page.length < 500) break;
}

const started = Date.now();
const due = selectDueSources(all as never[], new Date(), max) as SourceRecord[];
const totals = {
  attempted: 0,
  candidates: 0,
  created: 0,
  due: due.length,
  failed: 0,
  skipped: 0,
  skippedForBudget: 0,
  timedOut: 0,
};
// One entry per crawl, in the order run: its outcome and where its time went.
// Counts and durations only. A crawl cut off at the limit is included, which
// is the case the totals above cannot describe.
const crawls: DueSourceCrawlLogEntry[] = [];
// One limit for every crawl. The stale-crawl watchdog and the deployment
// monitor already treat a crawl older than this as abandoned, so a longer
// limit here would have the watchdog time a crawl out while it still runs.
const PER_SOURCE_TIMEOUT_MS = SOURCE_CRAWL_TIMEOUT_MS;
for (const candidate of due) {
  if (dryRun) continue;
  if (Date.now() - started > budgetMs) {
    totals.skippedForBudget += 1;
    continue;
  }
  totals.attempted += 1;
  const result = await crawlDueSource(String(candidate.id), {
    crawl: async (source, signal, timing) => {
      const summary = await crawlOpportunitySource(source as never, {
        includeGeneric: true,
        signal,
        timing,
      });
      return {
        candidates: summary.candidates,
        created: summary.created,
        errors: summary.errors,
      };
    },
    get: async (id) =>
      (await (sources as unknown as {
        get: (id: string) => Promise<SourceRecord | null>;
      }).get(id)) as never,
    timeoutMs: PER_SOURCE_TIMEOUT_MS,
  });
  totals.candidates += result.candidates;
  totals.created += result.created;
  const entry = dueSourceCrawlLogEntry(result);
  if (entry) crawls.push(entry);
  if (result.outcome === 'skipped') totals.skipped += 1;
  if (result.outcome === 'failed') totals.failed += 1;
  if (result.outcome === 'timed-out') {
    totals.timedOut += 1;
    // A crawl that stopped when it was aborted holds nothing open (and has
    // normally recorded itself as timed out), so the rest of the batch still
    // runs. A hung
    // provider request cannot be cancelled from here: report and exit so the
    // Job ends instead of blocking every later tick.
    if (!result.stopped) {
      console.log(JSON.stringify({ dryRun, ...totals, crawls }));
      process.exit(1);
    }
  }
}
console.log(JSON.stringify({ dryRun, ...totals, crawls }));
// A run with a timeout, or one in which every attempted crawl failed, must not
// look healthy.
process.exit(dueSourceRunExitCode(totals));
