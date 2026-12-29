import { beforeEach, describe, expect, it, vi } from 'vitest';

const analysisHooks = vi.hoisted(() => ({
  ensure: vi.fn(async () => undefined),
  enqueue: vi.fn(async () => undefined),
}));
vi.mock('./opportunity-analysis.js', () => ({
  ensureOpportunityAnalysis: analysisHooks.ensure,
}));
vi.mock('./opportunity-analysis-job.js', () => ({
  enqueueOpportunityAnalysis: analysisHooks.enqueue,
}));

const getCollection = vi.hoisted(() => vi.fn());
const databaseUpdate = vi.hoisted(() => vi.fn(async () => ({ affected: 1 })));
const databaseQuery = vi.hoisted(() =>
  vi.fn(async (..._args: unknown[]) => ({ rowCount: 1, rows: [] })),
);

vi.mock('@happyvertical/smrt-core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@happyvertical/smrt-core')>()),
  resolveDatabase: vi.fn(async () => ({
    query: databaseQuery,
    update: databaseUpdate,
  })),
}));
vi.mock('./smrt.js', () => ({ getCollection }));
vi.mock('./application-workflow.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./application-workflow.js')>()),
  cancelStaleOpportunityIntelligenceTasks: vi.fn(async () => 0),
  syncRecommendedOpportunityDecisionTasks: vi.fn(async () => ({})),
}));

import { crawlOpportunitySource as crawlOpportunitySourceWithGuard } from './opportunity-source-crawler';
import { SourceCrawlTimeLimitError } from './source-crawl-time-limit.js';
import {
  createSourceCrawlTimer,
  SOURCE_CRAWL_TIMING_PHASES,
} from './source-crawl-timing.js';

type Row = Record<string, unknown>;

function recordCollection(records: Row[] = []) {
  const matchesWhere = (record: Row, where?: Row) =>
    !where ||
    Object.entries(where).every(([key, value]) => record[key] === value);
  return {
    create: vi.fn(async (values: Row) => {
      const record = {
        id: values.id ?? `record-${records.length + 1}`,
        save: vi.fn(async () => {}),
        ...values,
      };
      records.push(record);
      return record;
    }),
    get: vi.fn(async (id: string) =>
      records.find((record) => record.id === id),
    ),
    list: vi.fn(async (options?: { where?: Row }) =>
      records.filter((record) => matchesWhere(record, options?.where)),
    ),
    records,
  };
}

function collections(companyRecords: Row[] = []) {
  const all = {
    companies: recordCollection(
      companyRecords.map((record) => ({
        save: vi.fn(async () => {}),
        ...record,
      })),
    ),
    opportunities: recordCollection(),
    sourceCrawlItems: recordCollection(),
    sourceCrawls: recordCollection(),
    sources: recordCollection(),
  };
  getCollection.mockImplementation(async (name: string) => {
    if (name === 'Company') return all.companies;
    if (name === 'Opportunity') return all.opportunities;
    if (name === 'Source') return all.sources;
    if (name === 'SourceCrawl') return all.sourceCrawls;
    if (name === 'SourceCrawlItem') return all.sourceCrawlItems;
    throw new Error(`Unexpected collection ${name}`);
  });
  return all;
}

const BOARD = 'exampleworks';
const boardSource = {
  id: 'source-1',
  isActive: true,
  name: 'Example board',
  parentSourceId: null,
  sourceRole: 'root',
  url: `https://boards.greenhouse.io/${BOARD}`,
};

function boardJob(id: number, companyName?: string) {
  return {
    absolute_url: `https://boards.greenhouse.io/${BOARD}/jobs/${id}`,
    ...(companyName ? { company_name: companyName } : {}),
    content: `<p>Build platform systems, role ${id}.</p>`,
    id,
    location: { name: 'Remote' },
    title: `Platform Engineer ${id}`,
  };
}

/**
 * A board whose listing names one company, and whose posting pages link to
 * that company's site. `pageRequests` is every posting-page request made,
 * which is what company discovery costs.
 */
function boardFetch(
  jobs: Array<ReturnType<typeof boardJob>>,
  options: { postingPage?: (url: string) => Response } = {},
) {
  const pageRequests: string[] = [];
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), {
      headers: { 'content-type': 'application/json' },
      status: 200,
    });
  const fetchImpl = vi.fn(async (input: string | URL) => {
    const url = String(input);
    if (url.endsWith(`/v1/boards/${BOARD}/jobs?content=true`)) {
      return json({ jobs });
    }
    if (url.endsWith(`/v1/boards/${BOARD}`)) {
      return json({ name: 'Example Works' });
    }
    if (url.startsWith(`https://boards.greenhouse.io/${BOARD}/jobs/`)) {
      pageRequests.push(url);
      return (
        options.postingPage?.(url) ??
        new Response(
          '<a href="https://exampleworks.example/">Example Works</a>',
          {
            headers: { 'content-type': 'text/html' },
            status: 200,
          },
        )
      );
    }
    return new Response('not found', { status: 404 });
  });
  return { fetchImpl, pageRequests };
}

function crawl(
  fetchImpl: ReturnType<typeof boardFetch>['fetchImpl'],
  options: Parameters<typeof crawlOpportunitySourceWithGuard>[1] = {},
) {
  return crawlOpportunitySourceWithGuard(boardSource, {
    fetchImpl,
    intelligenceEnqueueCap: 0,
    ...options,
  });
}

const timingNotes = () =>
  databaseQuery.mock.calls
    .map((call) => call as unknown as [string, unknown[]])
    .filter(([sql]) => /SET notes = \?/.test(sql));

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL) => {
      throw new Error(`Unexpected unmocked fetch: ${String(input)}`);
    }),
  );
  analysisHooks.enqueue.mockReset();
  analysisHooks.enqueue.mockResolvedValue(undefined);
  analysisHooks.ensure.mockReset();
  analysisHooks.ensure.mockResolvedValue(undefined);
  databaseQuery.mockReset();
  databaseQuery.mockResolvedValue({ rowCount: 1, rows: [] });
  databaseUpdate.mockReset();
  databaseUpdate.mockResolvedValue({ affected: 1 });
  getCollection.mockReset();
});

describe('source crawl timing', () => {
  it('returns the timing of a finished crawl and keeps it on the crawl row', async () => {
    const { sourceCrawls } = collections();
    const { fetchImpl } = boardFetch([boardJob(1), boardJob(2), boardJob(3)]);

    const summary = await crawl(fetchImpl);

    expect(summary).toMatchObject({ candidates: 3, created: 3, errors: [] });
    expect(summary.timing).toMatchObject({ listed: 3, processed: 3 });
    expect(summary.timing?.fetches).toBeGreaterThan(0);
    expect(Object.keys(summary.timing?.phaseMs ?? {}).sort()).toEqual(
      [...SOURCE_CRAWL_TIMING_PHASES].sort(),
    );
    const timing = summary.timing;
    if (!timing) throw new Error('expected timing');
    const inPhases = SOURCE_CRAWL_TIMING_PHASES.reduce(
      (sum, phase) => sum + timing.phaseMs[phase],
      0,
    );
    // Rounded per phase, so allow one millisecond of rounding for each.
    expect(
      Math.abs(inPhases + timing.otherMs - timing.totalMs),
    ).toBeLessThanOrEqual(SOURCE_CRAWL_TIMING_PHASES.length + 1);

    const notes = timingNotes();
    expect(notes).toHaveLength(1);
    expect(notes[0][1]).toEqual([
      `timing ${JSON.stringify(summary.timing)}`,
      sourceCrawls.records[0].id,
    ]);
    // Counts and durations only: nothing that identifies a posting.
    expect(String(notes[0][1][0])).not.toMatch(
      /exampleworks|Platform|https?:/i,
    );
  });

  it('fills the caller’s timer when the crawl is cut off at its time limit', async () => {
    const { sourceCrawls } = collections();
    const { fetchImpl } = boardFetch([boardJob(1), boardJob(2), boardJob(3)]);
    const controller = new AbortController();
    // The limit is reached while the first posting is being saved.
    analysisHooks.enqueue.mockImplementationOnce(async () => {
      controller.abort(new SourceCrawlTimeLimitError());
      return undefined;
    });
    const timing = createSourceCrawlTimer();

    await expect(
      crawl(fetchImpl, { signal: controller.signal, timing }),
    ).rejects.toBeInstanceOf(SourceCrawlTimeLimitError);

    expect(sourceCrawls.records[0]).toMatchObject({ status: 'timed_out' });
    const snapshot = timing.snapshot();
    // The board's size is known although only part of it was processed.
    expect(snapshot).toMatchObject({ listed: 3, processed: 2 });
    expect(snapshot.fetches).toBeGreaterThan(0);
    expect(snapshot.totalMs).toBeGreaterThanOrEqual(0);
    // The crawl ended, so the total no longer grows.
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(timing.snapshot().totalMs).toBe(snapshot.totalMs);

    const notes = timingNotes();
    expect(notes).toHaveLength(1);
    expect(notes[0][1]).toEqual([
      `timing ${JSON.stringify(snapshot)}`,
      sourceCrawls.records[0].id,
    ]);
  });

  it('does not let a failed timing note change the crawl’s outcome', async () => {
    collections();
    const { fetchImpl } = boardFetch([boardJob(1)]);
    databaseQuery.mockImplementation(async (sql: unknown) => {
      if (/SET notes = \?/.test(String(sql))) throw new Error('read-only');
      return { rowCount: 1, rows: [] };
    });

    const summary = await crawl(fetchImpl);

    expect(summary).toMatchObject({ candidates: 1, created: 1, errors: [] });
  });

  it('writes no timing note on a dry run', async () => {
    collections();
    const { fetchImpl } = boardFetch([boardJob(1)]);

    const summary = await crawl(fetchImpl, { dryRun: true });

    expect(summary.timing).toMatchObject({ listed: 1, processed: 1 });
    expect(timingNotes()).toHaveLength(0);
  });
});
