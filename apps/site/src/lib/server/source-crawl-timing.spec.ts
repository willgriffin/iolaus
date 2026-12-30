import { describe, expect, it } from 'vitest';
import {
  createSourceCrawlTimer,
  SOURCE_CRAWL_TIMING_PHASES,
  sourceCrawlTimingNote,
} from './source-crawl-timing.js';

function clock() {
  let value = 0;
  return {
    advance: (ms: number) => {
      value += ms;
    },
    now: () => value,
  };
}

describe('source crawl timer', () => {
  it('counts nested time once, in the inner phase, and the rest as other', async () => {
    const time = clock();
    const timer = createSourceCrawlTimer(time.now);
    timer.start();
    time.advance(5);
    await timer.time('identityLocks', async () => {
      time.advance(10);
      await timer.time('companyDiscovery', async () => {
        time.advance(100);
      });
      await timer.time('opportunityWrite', async () => {
        time.advance(20);
        await timer.time('identityLookup', async () => {
          time.advance(7);
        });
      });
      time.advance(3);
    });
    time.advance(2);
    timer.finish();
    time.advance(1000);

    const snapshot = timer.snapshot();
    expect(snapshot.phaseMs).toMatchObject({
      companyDiscovery: 100,
      identityLocks: 13,
      identityLookup: 7,
      opportunityWrite: 20,
    });
    expect(snapshot.otherMs).toBe(7);
    expect(snapshot.totalMs).toBe(147);
    const inPhases = SOURCE_CRAWL_TIMING_PHASES.reduce(
      (sum, phase) => sum + snapshot.phaseMs[phase],
      0,
    );
    expect(inPhases + snapshot.otherMs).toBe(snapshot.totalMs);
  });

  it('closes a phase whose work throws', async () => {
    const time = clock();
    const timer = createSourceCrawlTimer(time.now);
    timer.start();
    await expect(
      timer.time('resolve', async () => {
        time.advance(40);
        throw new Error('stopped');
      }),
    ).rejects.toThrow('stopped');
    await timer.time('accounting', async () => {
      time.advance(4);
    });

    expect(timer.snapshot().phaseMs).toMatchObject({
      accounting: 4,
      resolve: 40,
    });
  });

  it('reports a crawl that has not ended up to now', async () => {
    const time = clock();
    const timer = createSourceCrawlTimer(time.now);
    expect(timer.snapshot().totalMs).toBe(0);
    timer.start();
    timer.setListed(12);
    timer.addProcessed();
    time.advance(10);
    // A request that never settles leaves its phases open; the time goes to
    // the innermost one, where the crawl is stuck.
    void timer.time('identityLocks', async () => {
      time.advance(5);
      await timer.time('companyDiscovery', () => new Promise(() => {}));
    });
    time.advance(250);

    const running = timer.snapshot();
    expect(running).toMatchObject({
      listed: 12,
      otherMs: 10,
      processed: 1,
      totalMs: 265,
    });
    expect(running.phaseMs).toMatchObject({
      companyDiscovery: 250,
      identityLocks: 5,
    });
    // Once the caller ends the crawl, the open phases stop growing too.
    timer.finish();
    time.advance(1000);
    expect(timer.snapshot()).toEqual(running);
  });

  it('counts fetches and the time to their responses', async () => {
    const time = clock();
    const timer = createSourceCrawlTimer(time.now);
    const calls: string[] = [];
    const fetchImpl = timer.wrapFetch(async (input: string | URL) => {
      calls.push(String(input));
      time.advance(30);
      if (String(input).endsWith('/fail')) throw new Error('offline');
      return new Response('ok');
    });

    await fetchImpl('https://example.com/a');
    await expect(fetchImpl('https://example.com/fail')).rejects.toThrow(
      'offline',
    );

    expect(calls).toEqual([
      'https://example.com/a',
      'https://example.com/fail',
    ]);
    expect(timer.snapshot()).toMatchObject({ fetchMs: 60, fetches: 2 });
  });

  it('holds numbers only, so a snapshot is safe to log', async () => {
    const timer = createSourceCrawlTimer();
    timer.start();
    timer.count('companyDiscoveries');
    timer.count('companyDiscoveriesReused', 2);
    await timer.wrapFetch(async (_input: string | URL) => new Response('ok'))(
      'https://example.com/jobs/1',
    );
    timer.finish();

    const snapshot = timer.snapshot();
    const leaves = (value: unknown): unknown[] =>
      value && typeof value === 'object'
        ? Object.values(value).flatMap(leaves)
        : [value];
    expect(leaves(snapshot).every((leaf) => typeof leaf === 'number')).toBe(
      true,
    );
    expect(snapshot.counts).toEqual({
      companyDiscoveries: 1,
      companyDiscoveriesReused: 2,
      companyDiscoveriesSkipped: 0,
      companyRecordsReused: 0,
      lockSessionsOpened: 0,
      lockSessionsReplaced: 0,
    });
    expect(sourceCrawlTimingNote(snapshot)).toBe(
      `timing ${JSON.stringify(snapshot)}`,
    );
    expect(sourceCrawlTimingNote(snapshot)).not.toContain('example.com');
  });

  it('adds each accounting transaction to its step', () => {
    const timer = createSourceCrawlTimer();
    timer.recordAccounting('create', {
      ms: 4.4,
      statementMs: 2.2,
      statements: 2,
    });
    timer.recordAccounting('create', {
      ms: 3.4,
      statementMs: 1.2,
      statements: 2,
    });
    timer.recordAccounting('finalizeRecount', {
      ms: 6,
      statementMs: 5,
      statements: 4,
    });

    const { accounting } = timer.snapshot();

    expect(accounting.create).toEqual({
      ms: 8,
      statementMs: 3,
      statements: 4,
      transactions: 2,
    });
    expect(accounting.finalizeRecount).toEqual({
      ms: 6,
      statementMs: 5,
      statements: 4,
      transactions: 1,
    });
    expect(accounting.finalize).toEqual({
      ms: 0,
      statementMs: 0,
      statements: 0,
      transactions: 0,
    });
  });
});
