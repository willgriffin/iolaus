import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  jobMonitorQuery,
  SOURCE_CRAWL_TIMEOUT_ALERT_WINDOW_MS,
  sourceCrawlMonitorParameters,
  sourceCrawlMonitorQuery,
} from './deployment-monitor-query.js';

describe('restricted monitor database contract', () => {
  it('uses only aggregate-safe monitor columns and never projects records', () => {
    const sql =
      `${sourceCrawlMonitorQuery}\n${jobMonitorQuery('?, ?, ?, ?')}`.toLowerCase();
    expect(sql).toContain('count(*)');
    expect(sql).toContain('from source_crawls');
    expect(sql).toContain('from _smrt_jobs');
    for (const forbidden of [
      ' id',
      ' url',
      ' error',
      ' payload',
      ' args',
      ' result',
    ]) {
      expect(sql).not.toContain(forbidden);
    }
  });

  it('reads only the source-crawl columns granted to the monitor role', () => {
    // Everything left after removing literals, output aliases, the table name
    // and SQL keywords is a column reference the monitor role must be granted.
    const keywords = new Set([
      'select',
      'count',
      'filter',
      'where',
      'in',
      'and',
      'or',
      'is',
      'null',
      'coalesce',
      'from',
    ]);
    const columns = new Set(
      sourceCrawlMonitorQuery
        .toLowerCase()
        .replace(/'[^']*'/g, '')
        .replace(/\bas\s+[a-z_]+/g, '')
        .replace(/\bfrom\s+source_crawls\b/, '')
        .match(/[a-z_]+/g)
        ?.filter((word) => !keywords.has(word)),
    );
    expect([...columns].sort()).toEqual([
      'finished_at',
      'started_at',
      'status',
    ]);
  });
});

describe('source crawl monitor counts', () => {
  const now = new Date('2026-12-27T21:00:00.000Z');
  const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
  const minute = 60_000;
  const hour = 60 * minute;
  const staleAfterMs = 3 * minute;

  function count(
    rows: ReadonlyArray<{
      status: string;
      startedAt?: string | null;
      finishedAt?: string | null;
    }>,
  ) {
    const database = new DatabaseSync(':memory:');
    database.exec(
      'CREATE TABLE source_crawls (status TEXT, started_at TEXT, finished_at TEXT)',
    );
    const insert = database.prepare(
      'INSERT INTO source_crawls (status, started_at, finished_at) VALUES (?, ?, ?)',
    );
    for (const row of rows)
      insert.run(row.status, row.startedAt ?? null, row.finishedAt ?? null);
    const result = database
      .prepare(sourceCrawlMonitorQuery)
      .get(
        ...sourceCrawlMonitorParameters(now, staleAfterMs).map((value) =>
          value.toISOString(),
        ),
      ) as Record<string, number>;
    database.close();
    return result;
  }

  it('counts a crawl that started inside the window and timed out as recent', () => {
    expect(
      count([
        {
          status: 'timed_out',
          startedAt: ago(20 * minute),
          finishedAt: ago(17 * minute),
        },
      ]),
    ).toMatchObject({ timed_out: 1, timed_out_recent: 1 });
  });

  it('keeps a recovered backlog crawl in the total but not in the recent count', () => {
    // The watchdog stamps finished_at when it reaps a crawl, so a crawl that
    // started weeks ago and was recovered a minute ago is history, not a new
    // provider fault.
    expect(
      count([
        {
          status: 'timed_out',
          startedAt: ago(30 * 24 * hour),
          finishedAt: ago(minute),
        },
      ]),
    ).toMatchObject({ timed_out: 1, timed_out_recent: 0 });
  });

  it('lets a timeout age out of the window', () => {
    const startedAt = ago(SOURCE_CRAWL_TIMEOUT_ALERT_WINDOW_MS + minute);
    expect(
      count([{ status: 'timed_out', startedAt, finishedAt: startedAt }]),
    ).toMatchObject({ timed_out: 1, timed_out_recent: 0 });
    expect(
      count([
        {
          status: 'timed_out',
          startedAt: ago(SOURCE_CRAWL_TIMEOUT_ALERT_WINDOW_MS - minute),
          finishedAt: ago(SOURCE_CRAWL_TIMEOUT_ALERT_WINDOW_MS - 2 * minute),
        },
      ]),
    ).toMatchObject({ timed_out_recent: 1 });
  });

  it('falls back to the finish time when a timed-out crawl has no start time', () => {
    expect(
      count([
        { status: 'timed_out', startedAt: null, finishedAt: ago(minute) },
        { status: 'timed_out', startedAt: null, finishedAt: ago(48 * hour) },
        { status: 'timed_out', startedAt: null, finishedAt: null },
      ]),
    ).toMatchObject({ timed_out: 3, timed_out_recent: 1 });
  });

  it('still separates active from stale running crawls', () => {
    expect(
      count([
        { status: 'running', startedAt: ago(minute) },
        { status: 'running', startedAt: ago(10 * minute) },
        { status: 'running', startedAt: null },
        { status: 'queued' },
        { status: 'completed', startedAt: ago(hour), finishedAt: ago(hour) },
      ]),
    ).toMatchObject({
      active: 1,
      queued: 1,
      stale_running: 2,
      timed_out: 0,
      timed_out_recent: 0,
    });
  });
});
