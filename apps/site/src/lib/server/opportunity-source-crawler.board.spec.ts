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
  opportunityCompanyIds = () =>
    all.opportunities.records.map((opportunity) => opportunity.companyId);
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

let opportunityCompanyIds: () => unknown[] = () => [];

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

describe('accounting round trips within one crawl', () => {
  /**
   * A writer that stores the resolved identities with the intent, as the SQL
   * writer does, and records every call the crawl makes on it.
   */
  function recordingWriter(
    options: { failIntentFor?: string; onFinalize?: () => void } = {},
  ) {
    const calls: { attemptKey: string; method: string; detail?: unknown }[] =
      [];
    const outcomes = new Map<string, string>();
    const note = (method: string, attemptKey: string, detail?: unknown) =>
      calls.push({ attemptKey, detail, method });
    const item = (attemptKey: string) => ({
      id: `item-${attemptKey}`,
      save: vi.fn(async () => {}),
    });
    const writer = {
      createAttempt: async (input: { attemptKey: string }) => {
        note('createAttempt', input.attemptKey);
        outcomes.set(input.attemptKey, 'pending');
        return item(input.attemptKey);
      },
      finalizeAttempt: async (
        input: { attemptKey: string; outcome: string },
        finalizeOptions?: { recount?: boolean },
      ) => {
        note('finalizeAttempt', input.attemptKey, {
          outcome: input.outcome,
          recount: finalizeOptions?.recount,
        });
        outcomes.set(input.attemptKey, input.outcome);
        options.onFinalize?.();
        return item(input.attemptKey);
      },
      prepareAttempt: async (input: { attemptKey: string }) => {
        note('prepareAttempt', input.attemptKey);
        return item(input.attemptKey);
      },
      preparesWithIntent: true,
      reconcile: async () => {
        const count = (outcome: string) =>
          [...outcomes.values()].filter((value) => value === outcome).length;
        return {
          attemptCount: outcomes.size,
          createdCount: count('created'),
          duplicateCount: count('duplicate'),
          failedPersistenceCount: count('failed_persistence'),
          pendingCount: count('pending'),
          relistedCount: count('relisted'),
          reusedCount: count('reused'),
          skippedCount: count('skipped'),
          terminalCount: outcomes.size - count('pending'),
        };
      },
      recordPersistenceIntent: async (input: {
        attemptKey: string;
        intent: string;
        prepared?: { detail?: { status?: string } };
      }) => {
        note('recordPersistenceIntent', input.attemptKey, {
          intent: input.intent,
          prepared: input.prepared?.detail?.status,
        });
        if (input.attemptKey === options.failIntentFor) {
          throw new Error('intent write failed');
        }
        return item(input.attemptKey);
      },
      recordTerminalIntent: async (input: { attemptKey: string }) => {
        note('recordTerminalIntent', input.attemptKey);
        return item(input.attemptKey);
      },
      recoverAttempt: async (input: { attemptKey: string }) => {
        note('recoverAttempt', input.attemptKey);
        return null;
      },
    };
    const methodsFor = (attemptKey: string) =>
      calls
        .filter((call) => call.attemptKey === attemptKey)
        .map((call) => call.method);
    const finalizes = () =>
      calls
        .filter((call) => call.method === 'finalizeAttempt')
        .map((call) => call.detail as { outcome: string; recount?: boolean });
    return { calls, finalizes, methodsFor, writer };
  }

  it('stores the resolved identities with the intent and does not prepare a posting separately', async () => {
    collections();
    const jobs = [1, 2].map((id) => boardJob(id));
    const first = recordingWriter();
    await crawl(boardFetch(jobs).fetchImpl, {
      reconcileSourceBoard: (async () => undefined) as never,
      sourceCrawlAccounting: first.writer as never,
    });
    // A second crawl of the same board finds both postings stored.
    const second = recordingWriter();

    const summary = await crawl(boardFetch(jobs).fetchImpl, {
      reconcileSourceBoard: (async () => undefined) as never,
      sourceCrawlAccounting: second.writer as never,
    });

    expect(summary).toMatchObject({ candidates: 2, errors: [], reused: 2 });
    for (const attemptKey of ['1', '2']) {
      expect(second.methodsFor(attemptKey)).toEqual([
        'createAttempt',
        'recordPersistenceIntent',
        'finalizeAttempt',
      ]);
    }
    expect(
      second.calls
        .filter((call) => call.method === 'recordPersistenceIntent')
        .map((call) => call.detail),
    ).toEqual([
      { intent: 'reused', prepared: 'resolved' },
      { intent: 'reused', prepared: 'resolved' },
    ]);
  });

  it('still stores the resolved identities before an in-crawl duplicate', async () => {
    collections();
    const recording = recordingWriter();

    const summary = await crawl(
      boardFetch([boardJob(1), boardJob(1)]).fetchImpl,
      { sourceCrawlAccounting: recording.writer as never },
    );

    expect(summary).toMatchObject({ candidates: 2, duplicates: 1 });
    expect(recording.methodsFor('2')).toEqual([
      'createAttempt',
      'prepareAttempt',
      'recordTerminalIntent',
      'finalizeAttempt',
    ]);
  });

  it('recounts on the first posting and then once per interval', async () => {
    collections();
    let clock = 0;
    // Each posting takes one second of crawl time, and the interval runs
    // from the end of the last recount.
    const recording = recordingWriter({
      onFinalize: () => {
        clock += 1_000;
      },
    });

    await crawl(
      boardFetch([1, 2, 3, 4, 5, 6, 7].map((id) => boardJob(id))).fetchImpl,
      {
        accountingRecountClock: () => clock,
        sourceCrawlAccounting: recording.writer as never,
      },
    );

    expect(recording.finalizes().map((call) => call.recount)).toEqual([
      true,
      false,
      false,
      false,
      true,
      false,
      false,
    ]);
  });

  it('recounts at once when a posting fails, whatever the interval', async () => {
    collections();
    const recording = recordingWriter({ failIntentFor: '2' });

    const summary = await crawl(
      boardFetch([1, 2, 3].map((id) => boardJob(id))).fetchImpl,
      {
        // The clock never moves, so only the first posting is due a recount.
        accountingRecountClock: () => 0,
        sourceCrawlAccounting: recording.writer as never,
      },
    );

    expect(summary).toMatchObject({ candidates: 3, failedPersistence: 1 });
    expect(recording.methodsFor('2')).toEqual([
      'createAttempt',
      'recordPersistenceIntent',
      'recoverAttempt',
      'finalizeAttempt',
    ]);
    expect(recording.finalizes()).toEqual([
      { outcome: 'created', recount: true },
      { outcome: 'failed_persistence', recount: true },
      { outcome: 'created', recount: false },
    ]);
  });
});

describe('company discovery within one crawl', () => {
  const discoveryCounts = (summary: { timing?: { counts: unknown } }) =>
    summary.timing?.counts;

  it('discovers one company once, however many postings it has', async () => {
    const { companies, sources } = collections();
    const jobs = [1, 2, 3, 4, 5].map((id) => boardJob(id));
    const { fetchImpl, pageRequests } = boardFetch(jobs);

    const summary = await crawl(fetchImpl);

    expect(summary).toMatchObject({ candidates: 5, created: 5, errors: [] });
    // Discovery reads the first posting's page twice; later postings add none.
    expect(new Set(pageRequests)).toEqual(new Set([jobs[0].absolute_url]));
    expect(discoveryCounts(summary)).toEqual({
      companyDiscoveries: 1,
      companyDiscoveriesReused: 0,
      companyDiscoveriesSkipped: 0,
      // Postings 2 to 5 take the company the first one completed.
      companyRecordsReused: 4,
      lockSessionsOpened: 0,
      lockSessionsReplaced: 0,
    });
    expect(companies.records).toHaveLength(1);
    expect(companies.records[0]).toMatchObject({
      careersUrl: jobs[0].absolute_url,
      companyKey: 'example-works',
      name: 'Example Works',
      websiteUrl: 'https://exampleworks.example/',
    });
    // Every posting is still attached to the company.
    expect(new Set(companies.records.map((company) => company.id))).toEqual(
      new Set(opportunityCompanyIds()),
    );
    expect(sources.records).toHaveLength(1);
  });

  it('discovers each company on a board that lists more than one', async () => {
    const { companies } = collections();
    const jobs = [
      boardJob(1, 'First Example'),
      boardJob(2, 'Second Example'),
      boardJob(3, 'First Example'),
      boardJob(4, 'Second Example'),
    ];
    const { fetchImpl, pageRequests } = boardFetch(jobs, {
      postingPage: (url) =>
        new Response(
          url.endsWith('/1') || url.endsWith('/3')
            ? '<a href="https://first.example/">First Example</a>'
            : '<a href="https://second.example/">Second Example</a>',
          { headers: { 'content-type': 'text/html' }, status: 200 },
        ),
    });

    const summary = await crawl(fetchImpl);

    expect(new Set(pageRequests)).toEqual(
      new Set([jobs[0].absolute_url, jobs[1].absolute_url]),
    );
    expect(discoveryCounts(summary)).toEqual({
      companyDiscoveries: 2,
      companyDiscoveriesReused: 0,
      companyDiscoveriesSkipped: 0,
      companyRecordsReused: 2,
      lockSessionsOpened: 0,
      lockSessionsReplaced: 0,
    });
    expect(
      companies.records.map((company) => [company.name, company.websiteUrl]),
    ).toEqual([
      ['First Example', 'https://first.example/'],
      ['Second Example', 'https://second.example/'],
    ]);
    // Each posting belongs to its own company; nothing was shared.
    const byName = new Map(
      companies.records.map((company) => [company.name, company.id]),
    );
    expect(opportunityCompanyIds()).toEqual([
      byName.get('First Example'),
      byName.get('Second Example'),
      byName.get('First Example'),
      byName.get('Second Example'),
    ]);
  });

  it('makes no discovery for a stored company that already has both URLs', async () => {
    const { companies, sources } = collections([
      {
        careersUrl: 'https://exampleworks.example/careers',
        companyKey: 'example-works',
        id: 'company-1',
        name: 'Example Works',
        websiteUrl: 'https://exampleworks.example/',
      },
    ]);
    const { fetchImpl, pageRequests } = boardFetch([boardJob(1), boardJob(2)]);

    const summary = await crawl(fetchImpl);

    expect(pageRequests).toEqual([]);
    expect(discoveryCounts(summary)).toEqual({
      companyDiscoveries: 0,
      companyDiscoveriesReused: 0,
      companyDiscoveriesSkipped: 1,
      companyRecordsReused: 1,
      lockSessionsOpened: 0,
      lockSessionsReplaced: 0,
    });
    expect(companies.records).toHaveLength(1);
    expect(companies.records[0].save).not.toHaveBeenCalled();
    expect(opportunityCompanyIds()).toEqual(['company-1', 'company-1']);
    // The careers source is still ensured from the stored URL.
    expect(sources.list).toHaveBeenCalledWith({
      limit: 1,
      where: { url: 'https://exampleworks.example/careers' },
    });
  });

  it('looks a complete company up once and ensures its careers source once, however many postings it has', async () => {
    const stored = {
      careersUrl: 'https://exampleworks.example/careers',
      companyKey: 'example-works',
      id: 'company-1',
      name: 'Example Works',
      websiteUrl: 'https://exampleworks.example/',
    };
    const one = collections([{ ...stored }]);
    await crawl(boardFetch([boardJob(1)]).fetchImpl);
    const lookupsForOnePosting = one.companies.list.mock.calls.length;
    expect(lookupsForOnePosting).toBeGreaterThan(0);

    const many = collections([{ ...stored }]);
    const jobs = [1, 2, 3, 4, 5, 6].map((id) => boardJob(id));
    const summary = await crawl(boardFetch(jobs).fetchImpl);

    expect(summary).toMatchObject({ candidates: 6, created: 6, errors: [] });
    // Six postings cost what one does: the lookup before the fence, the
    // re-read inside it, and one careers-source ensure.
    expect(many.companies.list).toHaveBeenCalledTimes(lookupsForOnePosting);
    expect(many.sources.list).toHaveBeenCalledTimes(1);
    expect(many.companies.records).toHaveLength(1);
    expect(many.companies.records[0].save).not.toHaveBeenCalled();
    expect(opportunityCompanyIds()).toEqual(
      Array.from({ length: 6 }, () => 'company-1'),
    );
    expect(summary.timing?.counts).toMatchObject({
      companyDiscoveriesSkipped: 1,
      companyRecordsReused: 5,
      lockSessionsOpened: 0,
      lockSessionsReplaced: 0,
    });
  });

  it('keeps the full path for a company that is not complete', async () => {
    const one = collections();
    const unavailable = () => new Response('unavailable', { status: 503 });
    await crawl(
      boardFetch([boardJob(1)], { postingPage: unavailable }).fetchImpl,
    );
    const lookupsForFirstPosting = one.companies.list.mock.calls.length;

    const many = collections();
    const jobs = [1, 2, 3, 4].map((id) => boardJob(id));
    const summary = await crawl(
      boardFetch(jobs, { postingPage: unavailable }).fetchImpl,
    );

    expect(summary).toMatchObject({ candidates: 4, created: 4 });
    expect(summary.timing?.counts).toMatchObject({ companyRecordsReused: 0 });
    // Every posting still reads the company before and inside the fence.
    expect(many.companies.list.mock.calls.length).toBeGreaterThanOrEqual(
      lookupsForFirstPosting + 3 * 2,
    );
    expect(many.companies.records).toHaveLength(1);
    const [company] = many.companies.records;
    expect(opportunityCompanyIds()).toEqual(
      Array.from({ length: 4 }, () => company.id),
    );
  });

  it('does not remember a company it reached by name under a different key', async () => {
    const { companies } = collections([
      {
        careersUrl: 'https://exampleworks.example/careers',
        // Stored under another key, so the lookup falls back to the name.
        companyKey: 'example-works-inc',
        id: 'company-1',
        name: 'Example Works',
        websiteUrl: 'https://exampleworks.example/',
      },
    ]);
    const jobs = [1, 2, 3].map((id) => boardJob(id));

    const summary = await crawl(boardFetch(jobs).fetchImpl);

    expect(opportunityCompanyIds()).toEqual([
      'company-1',
      'company-1',
      'company-1',
    ]);
    // Every posting takes the full path, as before.
    expect(summary.timing?.counts).toMatchObject({
      companyDiscoveriesSkipped: 3,
      companyRecordsReused: 0,
      lockSessionsOpened: 0,
      lockSessionsReplaced: 0,
    });
    expect(companies.records).toHaveLength(1);
  });

  it('never gives one complete company’s id to a posting of another', async () => {
    const { companies } = collections([
      {
        careersUrl: 'https://first.example/careers',
        companyKey: 'first-example',
        id: 'company-first',
        name: 'First Example',
        websiteUrl: 'https://first.example/',
      },
      {
        careersUrl: 'https://second.example/careers',
        companyKey: 'second-example',
        id: 'company-second',
        name: 'Second Example',
        websiteUrl: 'https://second.example/',
      },
    ]);
    const jobs = [
      boardJob(1, 'First Example'),
      boardJob(2, 'Second Example'),
      boardJob(3, 'Second Example'),
      boardJob(4, 'First Example'),
      boardJob(5, 'First Example'),
    ];

    const summary = await crawl(boardFetch(jobs).fetchImpl);

    expect(opportunityCompanyIds()).toEqual([
      'company-first',
      'company-second',
      'company-second',
      'company-first',
      'company-first',
    ]);
    expect(summary.timing?.counts).toMatchObject({
      companyDiscoveriesSkipped: 2,
      companyRecordsReused: 3,
      lockSessionsOpened: 0,
      lockSessionsReplaced: 0,
    });
    expect(companies.records).toHaveLength(2);
  });

  it('still fills a stored company that is missing a URL', async () => {
    const { companies } = collections([
      {
        careersUrl: '',
        companyKey: 'example-works',
        id: 'company-1',
        name: 'Example Works',
        websiteUrl: 'https://exampleworks.example/',
      },
    ]);
    const jobs = [boardJob(1), boardJob(2), boardJob(3)];
    const { fetchImpl, pageRequests } = boardFetch(jobs);

    const summary = await crawl(fetchImpl);

    expect(new Set(pageRequests)).toEqual(new Set([jobs[0].absolute_url]));
    expect(discoveryCounts(summary)).toEqual({
      companyDiscoveries: 1,
      companyDiscoveriesReused: 0,
      companyDiscoveriesSkipped: 0,
      companyRecordsReused: 2,
      lockSessionsOpened: 0,
      lockSessionsReplaced: 0,
    });
    expect(companies.records[0]).toMatchObject({
      careersUrl: jobs[0].absolute_url,
      id: 'company-1',
      websiteUrl: 'https://exampleworks.example/',
    });
  });

  it('retries a discovery that came back incomplete, but only three times', async () => {
    const { companies } = collections();
    const jobs = [1, 2, 3, 4, 5, 6].map((id) => boardJob(id));
    // No posting page loads, so no careers URL is ever confirmed.
    const { fetchImpl, pageRequests } = boardFetch(jobs, {
      postingPage: () => new Response('unavailable', { status: 503 }),
    });

    const summary = await crawl(fetchImpl);

    expect(summary).toMatchObject({ candidates: 6, created: 6 });
    expect(new Set(pageRequests)).toEqual(
      new Set(jobs.slice(0, 3).map((job) => job.absolute_url)),
    );
    expect(discoveryCounts(summary)).toEqual({
      companyDiscoveries: 3,
      companyDiscoveriesReused: 3,
      companyDiscoveriesSkipped: 0,
      // The company never became complete, so no posting skipped its record.
      companyRecordsReused: 0,
      lockSessionsOpened: 0,
      lockSessionsReplaced: 0,
    });
    expect(companies.records).toHaveLength(1);
    expect(opportunityCompanyIds()).toEqual(
      jobs.map(() => companies.records[0].id),
    );
  });

  it('stops retrying once a later posting completes the discovery', async () => {
    const { companies } = collections();
    const jobs = [1, 2, 3, 4].map((id) => boardJob(id));
    const { fetchImpl, pageRequests } = boardFetch(jobs, {
      postingPage: (url) =>
        url.endsWith('/1')
          ? new Response('unavailable', { status: 503 })
          : new Response('<a href="https://exampleworks.example/">Site</a>', {
              headers: { 'content-type': 'text/html' },
              status: 200,
            }),
    });

    const summary = await crawl(fetchImpl);

    expect(new Set(pageRequests)).toEqual(
      new Set([jobs[0].absolute_url, jobs[1].absolute_url]),
    );
    expect(discoveryCounts(summary)).toEqual({
      companyDiscoveries: 2,
      companyDiscoveriesReused: 0,
      companyDiscoveriesSkipped: 0,
      companyRecordsReused: 2,
      lockSessionsOpened: 0,
      lockSessionsReplaced: 0,
    });
    expect(companies.records[0]).toMatchObject({
      careersUrl: jobs[1].absolute_url,
    });
  });

  it('does not hand one company’s reused discovery to another company', async () => {
    const { companies } = collections();
    // The first company's pages never load, so its result is reused from the
    // memo; the second company's postings arrive in between.
    const jobs = [
      boardJob(1, 'First Example'),
      boardJob(2, 'First Example'),
      boardJob(3, 'First Example'),
      boardJob(4, 'First Example'),
      boardJob(5, 'Second Example'),
      boardJob(6, 'First Example'),
      boardJob(7, 'Second Example'),
    ];
    const { fetchImpl } = boardFetch(jobs, {
      postingPage: (url) =>
        url.endsWith('/5') || url.endsWith('/7')
          ? new Response('<a href="https://second.example/">Second</a>', {
              headers: { 'content-type': 'text/html' },
              status: 200,
            })
          : new Response('unavailable', { status: 503 }),
    });

    const summary = await crawl(fetchImpl);

    expect(summary).toMatchObject({ candidates: 7, created: 7 });
    expect(discoveryCounts(summary)).toEqual({
      // Three tries for the first company, one for the second.
      companyDiscoveries: 4,
      // Postings 4 and 6 reuse the first company's incomplete result.
      companyDiscoveriesReused: 2,
      companyDiscoveriesSkipped: 0,
      // Posting 7 takes the second company, completed by posting 5.
      companyRecordsReused: 1,
      lockSessionsOpened: 0,
      lockSessionsReplaced: 0,
    });
    const first = companies.records.find(
      (company) => company.name === 'First Example',
    );
    const second = companies.records.find(
      (company) => company.name === 'Second Example',
    );
    expect(companies.records).toHaveLength(2);
    expect(second).toMatchObject({
      careersUrl: jobs[4].absolute_url,
      websiteUrl: 'https://second.example/',
    });
    // Nothing of the second company reached the first, before or after.
    expect(String(first?.websiteUrl ?? '')).not.toContain('second.example');
    expect(first?.careersUrl || '').not.toBe(jobs[4].absolute_url);
    expect(opportunityCompanyIds()).toEqual([
      first?.id,
      first?.id,
      first?.id,
      first?.id,
      second?.id,
      first?.id,
      second?.id,
    ]);
  });

  it('keeps companies on a relisting board apart by the company each posting links to', async () => {
    const { companies } = collections();
    // Three postings: two link to one company, the third to another.
    const postings = [
      { company: 'alpha', id: 9000000001, name: 'Alpha Example' },
      { company: 'beta', id: 9000000002, name: 'Beta Example' },
      { company: 'alpha', id: 9000000003, name: 'Alpha Example' },
    ];
    const html = (body: string) =>
      new Response(body, {
        headers: { 'content-type': 'text/html' },
        status: 200,
      });
    const viewUrl = (id: number) =>
      `https://www.linkedin.com/jobs/view/platform-engineer-${id}`;
    const rootUrl = (posting: (typeof postings)[number]) =>
      `https://${posting.company}.example/careers/role-${posting.id}`;
    const companyPage = (company: string) =>
      `https://www.linkedin.com/company/${company}-example/`;
    const requests: string[] = [];
    const fetchImpl = vi.fn(async (input: string | URL) => {
      const url = String(input);
      requests.push(url);
      if (url.startsWith('https://www.linkedin.com/jobs/search/')) {
        return html(
          `<ul>${postings
            .map(
              (posting) => `
                <li><div class="base-card job-search-card">
                  <a href="${viewUrl(posting.id)}"></a>
                  <h3 class="base-search-card__title">Platform Engineer ${posting.id}</h3>
                  <h4 class="base-search-card__subtitle">
                    <a href="${companyPage(posting.company)}">${posting.name}</a>
                  </h4>
                  <span class="job-search-card__location">Remote</span>
                </div></li>`,
            )
            .join('')}</ul>`,
        );
      }
      for (const posting of postings) {
        if (url.startsWith(viewUrl(posting.id))) {
          return html(
            `<a href="${rootUrl(posting)}">Apply on company site</a>
             <a href="${companyPage(posting.company)}">${posting.name}</a>`,
          );
        }
        if (url === rootUrl(posting)) {
          return html(`<html><head>
            <link rel="canonical" href="${rootUrl(posting)}">
            <script type="application/ld+json">${JSON.stringify({
              '@context': 'https://schema.org',
              '@type': 'JobPosting',
              datePosted: '2026-06-29',
              description: `Build platform systems, role ${posting.id}.`,
              hiringOrganization: { name: posting.name },
              jobLocationType: 'TELECOMMUTE',
              title: `Platform Engineer ${posting.id}`,
            })}</script></head><body><main>Role</main></body></html>`);
        }
        if (url === companyPage(posting.company)) {
          return html(
            `<a href="https://${posting.company}.example/">Company website</a>`,
          );
        }
        if (url === `https://${posting.company}.example/`) {
          return html('<a href="/careers">Careers</a>');
        }
        if (url === `https://${posting.company}.example/careers`) {
          return html('<main><h1>Careers</h1><p>Open positions.</p></main>');
        }
      }
      return new Response('not found', { status: 404 });
    });

    const summary = await crawlOpportunitySourceWithGuard(
      {
        id: 'source-1',
        isActive: true,
        name: 'Relisting board',
        parentSourceId: null,
        searchQuery: 'platform engineer remote',
        sourceRole: 'root',
        url: 'https://www.linkedin.com/jobs/',
      },
      { fetchImpl, intelligenceEnqueueCap: 0 },
    );

    expect(summary).toMatchObject({ candidates: 3, created: 3, errors: [] });
    // One discovery per company: each company page is read once, not once
    // per posting.
    expect(discoveryCounts(summary)).toEqual({
      companyDiscoveries: 2,
      companyDiscoveriesReused: 0,
      companyDiscoveriesSkipped: 0,
      companyRecordsReused: 1,
      lockSessionsOpened: 0,
      lockSessionsReplaced: 0,
    });
    for (const company of ['alpha', 'beta']) {
      expect(
        requests.filter((url) => url === companyPage(company)),
      ).toHaveLength(1);
    }
    expect(
      companies.records.map((company) => [
        company.name,
        company.linkedinUrl,
        company.websiteUrl,
      ]),
    ).toEqual([
      ['Alpha Example', companyPage('alpha'), 'https://alpha.example/'],
      ['Beta Example', companyPage('beta'), 'https://beta.example/'],
    ]);
    const [alpha, beta] = companies.records.map((company) => company.id);
    expect(opportunityCompanyIds()).toEqual([alpha, beta, alpha]);
  });

  it('starts again on the next crawl: nothing is remembered between crawls', async () => {
    collections();
    const jobs = [boardJob(1), boardJob(2)];
    const failing = () =>
      boardFetch(jobs, {
        postingPage: () => new Response('unavailable', { status: 503 }),
      });

    const first = failing();
    await crawl(first.fetchImpl);
    const second = failing();
    const summary = await crawl(second.fetchImpl);

    expect(first.pageRequests.length).toBeGreaterThan(0);
    expect(second.pageRequests.length).toBe(first.pageRequests.length);
    expect(discoveryCounts(summary)).toMatchObject({ companyDiscoveries: 2 });
  });
});
