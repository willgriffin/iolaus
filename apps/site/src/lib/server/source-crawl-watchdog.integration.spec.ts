import { randomUUID } from 'node:crypto';
import { resolveDatabase } from '@happyvertical/smrt-core';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { getDbConfig } from './db.js';
import {
  sourceCrawlMonitorParameters,
  sourceCrawlMonitorQuery,
} from './deployment-monitor-query.js';
import { ensureSourceCrawlAccountingSchema } from './source-crawl-accounting.js';
import { ensureSourceCrawlOpportunityGuard } from './source-crawl-opportunity-integrity.js';
import { SourceCrawlTimeLimitError } from './source-crawl-time-limit.js';
import {
  failSourceCrawl,
  reapStaleSourceCrawls,
  SOURCE_CRAWL_TIMEOUT_ERROR,
} from './source-crawl-watchdog.js';
import {
  SOURCE_CRAWL_METHOD,
  SOURCE_CRAWL_QUEUE,
  SOURCE_CRAWL_TIMEOUT_MS,
  SOURCE_JOB_OBJECT_TYPE,
} from './source-schedules.js';

// Runs with the other PostgreSQL crawl accounting coverage:
// SOURCE_CRAWL_ACCOUNTING_DB=1 DATABASE_URL=... vitest run <this file>
const runPostgresCoverage = process.env.SOURCE_CRAWL_ACCOUNTING_DB === '1';
const schema = `source_crawl_watchdog_${randomUUID().replaceAll('-', '')}`;
type SmrtDatabase = Awaited<ReturnType<typeof resolveDatabase>>;
type DbSession = Awaited<
  ReturnType<NonNullable<SmrtDatabase['acquireSession']>>
>;

function transactionalSession(session: DbSession): SmrtDatabase {
  return {
    query: session.query.bind(session),
    transaction: async <T>(work: (db: DbSession) => Promise<T>) => {
      await session.query('BEGIN');
      try {
        const result = await work(session);
        await session.query('COMMIT');
        return result;
      } catch (error) {
        await session.query('ROLLBACK');
        throw error;
      }
    },
  } as unknown as SmrtDatabase;
}

const SOURCE_ID = 'source-1';
const now = new Date('2026-06-01T12:00:00.000Z');
const longAgo = new Date('2026-04-02T09:30:00.000Z');

describe.runIf(runPostgresCoverage)(
  'source crawl watchdog on PostgreSQL',
  () => {
    let database: SmrtDatabase;
    let session: DbSession | undefined;
    let db: SmrtDatabase;

    beforeAll(async () => {
      database = await resolveDatabase(getDbConfig(), {
        dbid: `source-crawl-watchdog-test-${randomUUID()}`,
      });
      if (typeof database.acquireSession !== 'function') {
        throw new Error('PostgreSQL integration coverage requires sessions.');
      }
      session = await database.acquireSession();
      await session.query(`CREATE SCHEMA ${schema}`);
      await session.query(`SET search_path TO ${schema}, public`);
      db = transactionalSession(session);
    });

    beforeEach(async () => {
      if (!session) throw new Error('Missing PostgreSQL session.');
      for (const table of [
        'source_crawl_items',
        'opportunities',
        'source_crawls',
        '_smrt_jobs',
      ]) {
        await session.query(`DROP TABLE IF EXISTS ${schema}.${table}`);
      }
      await session.query(`
        CREATE TABLE ${schema}.source_crawls (
          id UUID PRIMARY KEY,
          source_id TEXT,
          status TEXT,
          job_id TEXT,
          job_attempt BIGINT,
          started_at TIMESTAMPTZ,
          finished_at TIMESTAMPTZ,
          error TEXT,
          result_count INTEGER,
          new_opportunity_count INTEGER,
          duplicate_count INTEGER,
          skipped_count INTEGER,
          attempt_count INTEGER NOT NULL DEFAULT 0,
          terminal_count INTEGER NOT NULL DEFAULT 0,
          pending_count INTEGER NOT NULL DEFAULT 0,
          reused_count INTEGER NOT NULL DEFAULT 0,
          relisted_count INTEGER NOT NULL DEFAULT 0,
          failed_persistence_count INTEGER NOT NULL DEFAULT 0,
          intelligence_enqueued_count INTEGER NOT NULL DEFAULT 0,
          intelligence_duplicate_count INTEGER NOT NULL DEFAULT 0,
          intelligence_skipped_count INTEGER NOT NULL DEFAULT 0,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
      `);
      await session.query(`
        CREATE TABLE ${schema}._smrt_jobs (
          id UUID PRIMARY KEY,
          queue TEXT NOT NULL,
          object_type TEXT NOT NULL,
          object_id TEXT,
          method TEXT NOT NULL,
          status TEXT NOT NULL,
          attempts BIGINT NOT NULL DEFAULT 0,
          completed_at TIMESTAMPTZ,
          last_error TEXT,
          worker_id TEXT,
          worker_heartbeat TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
      `);
      await session.query(`
        CREATE TABLE ${schema}.opportunities (
          id UUID PRIMARY KEY,
          source_id TEXT NOT NULL DEFAULT '${SOURCE_ID}',
          external_id TEXT NOT NULL DEFAULT '',
          posting_url TEXT NOT NULL DEFAULT '',
          canonical_url TEXT NOT NULL DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
      `);
      await session.query(`
        CREATE TABLE ${schema}.source_crawl_items (
          id UUID PRIMARY KEY,
          slug TEXT NOT NULL,
          context TEXT NOT NULL DEFAULT '',
          source_crawl_id TEXT,
          attempt_key TEXT,
          outcome TEXT,
          terminal_at TIMESTAMPTZ,
          opportunity_id TEXT,
          duplicate_of_source_crawl_item_id TEXT,
          external_id TEXT,
          posting_url TEXT,
          canonical_url TEXT,
          title TEXT,
          company_name TEXT,
          status TEXT,
          content_fingerprint TEXT,
          content_version INTEGER,
          intelligence_enqueue_status TEXT,
          reason TEXT,
          raw_json TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
      `);
      await ensureSourceCrawlAccountingSchema(session as never);
      await ensureSourceCrawlOpportunityGuard(session as never);
      vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    afterAll(async () => {
      if (!session) return;
      try {
        await session.query('SET search_path TO public');
        await session.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      } finally {
        await session.release();
      }
    });

    /**
     * A job-bound crawl left running by a worker: every posting it reached is
     * terminal and counted, and one further item is still pending without the
     * crawl's own counters knowing about it.
     */
    async function insertInterruptedJobCrawl(
      options: {
        jobAttempt?: number;
        pendingAttemptKey?: string | null;
        startedAt?: Date;
      } = {},
    ): Promise<{ crawlId: string; jobId: string; pendingItemId: string }> {
      if (!session) throw new Error('Missing PostgreSQL session.');
      const crawlId = randomUUID();
      const jobId = randomUUID();
      const startedAt = options.startedAt ?? longAgo;
      await session.query(
        `INSERT INTO source_crawls (
           id, source_id, status, job_id, job_attempt, started_at, finished_at,
           result_count, new_opportunity_count, attempt_count, terminal_count,
           pending_count, reused_count, created_at, updated_at
         ) VALUES (?, ?, 'running', ?, ?, ?, NULL, 3, 1, 3, 3, 0, 2, ?, ?)`,
        [
          crawlId,
          SOURCE_ID,
          jobId,
          options.jobAttempt ?? 1,
          startedAt,
          startedAt,
          startedAt,
        ],
      );
      const terminal: Array<[string, string]> = [
        ['created', 'created_opportunity'],
        ['reused', 'duplicate'],
        ['reused', 'updated_opportunity'],
      ];
      for (const [index, [outcome, status]] of terminal.entries()) {
        const opportunityId = randomUUID();
        await session.query(
          'INSERT INTO opportunities (id, external_id) VALUES (?, ?)',
          [opportunityId, `posting-${index}-${crawlId}`],
        );
        await session.query(
          `INSERT INTO source_crawl_items (
             id, slug, source_crawl_id, attempt_key, outcome, status,
             terminal_at, external_id, opportunity_id
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            randomUUID(),
            `item-${index}-${crawlId}`,
            crawlId,
            `attempt-${index}`,
            outcome,
            status,
            startedAt,
            `posting-${index}-${crawlId}`,
            opportunityId,
          ],
        );
      }
      const pendingItemId = randomUUID();
      // The pending posting was ingested by a later crawl, so an Opportunity
      // with its identity already exists; the interrupted attempt recorded no
      // intent and must not be credited with it.
      await session.query(
        'INSERT INTO opportunities (id, external_id) VALUES (?, ?)',
        [randomUUID(), `posting-pending-${crawlId}`],
      );
      await session.query(
        `INSERT INTO source_crawl_items (
           id, slug, source_crawl_id, attempt_key, outcome, status, external_id,
           raw_json
         ) VALUES (?, ?, ?, ?, 'pending', 'pending', ?, ?)`,
        [
          pendingItemId,
          `item-pending-${crawlId}`,
          crawlId,
          options.pendingAttemptKey === undefined
            ? 'attempt-pending'
            : options.pendingAttemptKey,
          `posting-pending-${crawlId}`,
          JSON.stringify({ id: `posting-pending-${crawlId}` }),
        ],
      );
      return { crawlId, jobId, pendingItemId };
    }

    async function insertJob(
      jobId: string,
      values: { attempts?: number; objectId?: string; status: string },
    ): Promise<void> {
      await session?.query(
        `INSERT INTO _smrt_jobs (
           id, queue, object_type, object_id, method, status, attempts
         ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          jobId,
          SOURCE_CRAWL_QUEUE,
          SOURCE_JOB_OBJECT_TYPE,
          values.objectId ?? SOURCE_ID,
          SOURCE_CRAWL_METHOD,
          values.status,
          values.attempts ?? 1,
        ],
      );
    }

    async function crawlRow(crawlId: string) {
      const result = await session?.query(
        `SELECT status, error, started_at AS "startedAt",
                finished_at AS "finishedAt", attempt_count AS "attemptCount",
                terminal_count AS "terminalCount",
                pending_count AS "pendingCount",
                failed_persistence_count AS "failedPersistenceCount"
         FROM source_crawls WHERE id = ?`,
        [crawlId],
      );
      return result?.rows[0] as Record<string, unknown>;
    }

    async function monitorCounts(at = now) {
      const result = await session?.query(
        sourceCrawlMonitorQuery,
        sourceCrawlMonitorParameters(at, SOURCE_CRAWL_TIMEOUT_MS),
      );
      const row = result?.rows[0] as Record<string, unknown>;
      return {
        staleRunning: Number(row.stale_running),
        timedOut: Number(row.timed_out),
        timedOutRecent: Number(row.timed_out_recent),
      };
    }

    it.each([
      { counted: 3, name: 'without an attempt key', pendingAttemptKey: null },
      {
        counted: 4,
        name: 'with an attempt key',
        pendingAttemptKey: 'attempt-pending',
      },
    ])('ends a stale job-bound crawl whose job row is gone, pending item $name', async ({
      counted,
      pendingAttemptKey,
    }) => {
      const { crawlId, pendingItemId } = await insertInterruptedJobCrawl({
        pendingAttemptKey,
      });
      expect(await monitorCounts()).toEqual({
        staleRunning: 1,
        timedOut: 0,
        timedOutRecent: 0,
      });

      await expect(reapStaleSourceCrawls(db, now)).resolves.toEqual({
        timedOut: 1,
      });

      // Ended, not skipped and reported as irrecoverable.
      expect(console.error).not.toHaveBeenCalled();
      const crawl = await crawlRow(crawlId);
      expect(crawl.status).toBe('timed_out');
      expect(crawl.error).toBe(SOURCE_CRAWL_TIMEOUT_ERROR);
      expect(new Date(String(crawl.finishedAt)).getTime()).toBe(now.getTime());
      expect(new Date(String(crawl.startedAt)).getTime()).toBe(
        longAgo.getTime(),
      );
      expect(Number(crawl.pendingCount)).toBe(0);
      expect(Number(crawl.attemptCount)).toBe(counted);
      expect(Number(crawl.terminalCount)).toBe(counted);
      expect(Number(crawl.failedPersistenceCount)).toBe(counted - 3);
      const pending = await session?.query(
        `SELECT outcome, status, opportunity_id AS "opportunityId"
         FROM source_crawl_items WHERE id = ?`,
        [pendingItemId],
      );
      expect(pending?.rows[0]).toEqual({
        opportunityId: null,
        outcome: 'failed_persistence',
        status: 'persistence_error',
      });

      // Dated by its start, so an old crawl is history, not a fresh timeout.
      expect(await monitorCounts()).toEqual({
        staleRunning: 0,
        timedOut: 1,
        timedOutRecent: 0,
      });
      await expect(reapStaleSourceCrawls(db, now)).resolves.toEqual({
        timedOut: 0,
      });
    });

    it('leaves a job-bound crawl alone while its job row exists but does not match', async () => {
      const pendingJob = await insertInterruptedJobCrawl();
      await insertJob(pendingJob.jobId, { status: 'pending' });
      const newerAttempt = await insertInterruptedJobCrawl();
      await insertJob(newerAttempt.jobId, { attempts: 2, status: 'running' });
      const otherSource = await insertInterruptedJobCrawl();
      await insertJob(otherSource.jobId, {
        objectId: 'source-2',
        status: 'failed',
      });

      await expect(reapStaleSourceCrawls(db, now)).resolves.toEqual({
        timedOut: 0,
      });

      expect((await crawlRow(pendingJob.crawlId)).status).toBe('running');
      expect((await crawlRow(newerAttempt.crawlId)).status).toBe('running');
      expect((await crawlRow(otherSource.crawlId)).status).toBe('running');
    });

    it('still ends a stale crawl whose matching job row exists', async () => {
      const { crawlId, jobId } = await insertInterruptedJobCrawl();
      await insertJob(jobId, { status: 'running' });

      await expect(reapStaleSourceCrawls(db, now)).resolves.toEqual({
        timedOut: 1,
      });

      expect((await crawlRow(crawlId)).status).toBe('timed_out');
      const job = await session?.query(
        'SELECT status FROM _smrt_jobs WHERE id = ?',
        [jobId],
      );
      expect(job?.rows[0]).toEqual({ status: 'failed' });
    });

    it('does not end an orphaned crawl before the stale deadline or without a positive attempt', async () => {
      const recent = await insertInterruptedJobCrawl({
        startedAt: new Date(now.getTime() - SOURCE_CRAWL_TIMEOUT_MS + 1_000),
      });
      const noAttempt = await insertInterruptedJobCrawl({ jobAttempt: 0 });

      await expect(reapStaleSourceCrawls(db, now)).resolves.toEqual({
        timedOut: 0,
      });

      expect((await crawlRow(recent.crawlId)).status).toBe('running');
      expect((await crawlRow(noAttempt.crawlId)).status).toBe('running');
    });

    it('records an unbound crawl stopped at its time limit as a recent timeout', async () => {
      const crawlId = randomUUID();
      const startedAt = new Date(Date.now() - SOURCE_CRAWL_TIMEOUT_MS);
      await session?.query(
        `INSERT INTO source_crawls (
           id, source_id, status, job_id, job_attempt, started_at
         ) VALUES (?, ?, 'running', '', 0, ?)`,
        [crawlId, SOURCE_ID, startedAt],
      );
      const pendingItemId = randomUUID();
      await session?.query(
        `INSERT INTO source_crawl_items (
           id, slug, source_crawl_id, attempt_key, outcome, status
         ) VALUES (?, ?, ?, 'attempt-pending', 'pending', 'pending')`,
        [pendingItemId, `item-pending-${crawlId}`, crawlId],
      );
      const crawl = {
        finishedAt: null,
        id: crawlId,
        jobAttempt: 0,
        jobId: '',
        status: 'running',
      };

      await expect(
        failSourceCrawl(crawl as never, new SourceCrawlTimeLimitError(), db),
      ).resolves.toBe(true);

      const stored = await crawlRow(crawlId);
      expect(stored.status).toBe('timed_out');
      expect(String(stored.error)).toContain('reached its time limit');
      expect(Number(stored.failedPersistenceCount)).toBe(1);
      expect(await monitorCounts(new Date())).toEqual({
        staleRunning: 0,
        timedOut: 1,
        timedOutRecent: 1,
      });
    });
  },
);
