import { describe, expect, it } from 'vitest';
import {
  jobMonitorQuery,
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
});

describe('source crawl monitor window', () => {
  it('counts only current failures, not historical terminal or abandoned rows', async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const { sourceCrawlMonitorParams } = await import(
      './deployment-monitor-query.js'
    );
    const db = new DatabaseSync(':memory:');
    db.exec(
      'CREATE TABLE source_crawls (status TEXT, started_at TEXT, finished_at TEXT)',
    );
    const now = Date.parse('2026-12-06T12:00:00Z');
    const ago = (ms: number) => new Date(now - ms).toISOString();
    const H = 3_600_000;
    const insert = db.prepare('INSERT INTO source_crawls VALUES (?, ?, ?)');
    // Historical: month-old timeout and abandoned running row.
    insert.run('timed_out', ago(30 * 24 * H), ago(30 * 24 * H));
    insert.run('running', ago(30 * 24 * H), null);
    // Healthy: completed, queued, and a fresh active crawl.
    insert.run('completed', ago(H), ago(H));
    insert.run('queued', null, null);
    insert.run('running', ago(60_000), null);
    const run = (params: Date[]) =>
      db
        .prepare(sourceCrawlMonitorQuery)
        .get(...params.map((d) => d.toISOString())) as Record<string, number>;
    const clean = run(sourceCrawlMonitorParams(3 * 60_000, now));
    expect(clean).toMatchObject({
      active: 1,
      queued: 1,
      stale_running: 0,
      timed_out: 0,
    });
    // A recent timeout and a recently stalled crawl are still actionable.
    insert.run('timed_out', ago(2 * H), ago(2 * H));
    insert.run('running', ago(2 * H), null);
    const current = run(sourceCrawlMonitorParams(3 * 60_000, now));
    expect(current).toMatchObject({ stale_running: 1, timed_out: 1 });
  });
});
