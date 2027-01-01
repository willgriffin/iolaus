import { randomUUID } from 'node:crypto';
import { resolveDatabase } from '@happyvertical/smrt-core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getDbConfig } from './db.js';
import {
  findUniqueOpportunityIdentityMatch,
  opportunityIdentityLockKeys,
  withOpportunityIdentityKeyLocks,
} from './opportunity-source-crawler.js';
import { getCollection } from './smrt.js';
import {
  createSourceCrawlAttempt,
  ensureSourceCrawlAccountingSchema,
  finalizeSourceCrawlAttempt,
  getSourceCrawlAccountingSchemaStatus,
  persistCreatedSourceCrawlAttempt,
  prepareSourceCrawlAttempt,
  reconcileSourceCrawlAccounting,
  recordSourceCrawlAttemptIntelligence,
  recordSourceCrawlAttemptPersistenceIntent,
  recordSourceCrawlAttemptTerminalIntent,
  recoverPendingSourceCrawlAttempts,
  recoverSourceCrawlAttempt,
} from './source-crawl-accounting.js';
import { ensureSourceCrawlOpportunityGuard } from './source-crawl-opportunity-integrity.js';
import {
  completeSourceCrawl,
  failSourceCrawl,
} from './source-crawl-watchdog.js';

// Opt-in: needs DATABASE_URL to name a disposable PostgreSQL database that has
// been migrated (`db:migrate -- --maintenance-window` on a fresh one). The
// suite builds its accounting tables in a schema of its own and drops it
// afterwards; the ORM case writes to the migrated `public.opportunities` and
// removes its rows.
const runPostgresCoverage = process.env.SOURCE_CRAWL_ACCOUNTING_DB === '1';
const schema = `source_crawl_accounting_${randomUUID().replaceAll('-', '')}`;
type SmrtDatabase = Awaited<ReturnType<typeof resolveDatabase>>;
type DbSession = Awaited<
  ReturnType<NonNullable<SmrtDatabase['acquireSession']>>
>;

/**
 * A running crawl as the crawler holds it when no job owns it: the owner
 * binding the completion and failure writes check against the stored row.
 */
function manualCrawl(id: string) {
  return {
    finishedAt: null as Date | null,
    id,
    jobAttempt: 0,
    jobId: '',
    status: 'running',
  };
}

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

describe.runIf(runPostgresCoverage)(
  'source crawl accounting on PostgreSQL',
  () => {
    let database: SmrtDatabase;
    let primary: DbSession | undefined;
    let concurrent: DbSession | undefined;

    beforeAll(async () => {
      database = await resolveDatabase(getDbConfig(), {
        dbid: `source-crawl-accounting-test-${randomUUID()}`,
      });
      if (typeof database.acquireSession !== 'function') {
        throw new Error('PostgreSQL integration coverage requires sessions.');
      }
      primary = await database.acquireSession();
      concurrent = await database.acquireSession();
      await primary.query(`CREATE SCHEMA ${schema}`);
      for (const session of [primary, concurrent]) {
        await session.query(`SET search_path TO ${schema}, public`);
      }
    });

    beforeEach(async () => {
      if (!primary) throw new Error('Missing primary PostgreSQL session.');
      await primary.query(`DROP TABLE IF EXISTS ${schema}.source_crawl_items`);
      await primary.query(`DROP TABLE IF EXISTS ${schema}.opportunities`);
      await primary.query(`DROP TABLE IF EXISTS ${schema}.source_crawls`);
      await primary.query(`
        CREATE TABLE ${schema}.source_crawls (
          id UUID PRIMARY KEY,
          source_id TEXT NOT NULL DEFAULT 'source-1',
          job_id TEXT NOT NULL DEFAULT '',
          job_attempt INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'running',
          started_at TIMESTAMP,
          finished_at TIMESTAMP,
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
          created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
      `);
      await primary.query(`
        CREATE TABLE ${schema}.opportunities (
          id UUID PRIMARY KEY,
          source_id TEXT NOT NULL DEFAULT 'source-1',
          external_id TEXT NOT NULL DEFAULT '',
          posting_url TEXT NOT NULL DEFAULT '',
          canonical_url TEXT NOT NULL DEFAULT '',
          created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
      `);
      await primary.query(`
        CREATE TABLE ${schema}.source_crawl_items (
          id UUID PRIMARY KEY,
          slug TEXT NOT NULL,
          context TEXT NOT NULL DEFAULT '',
          source_crawl_id TEXT,
          attempt_key TEXT,
          outcome TEXT,
          terminal_at TIMESTAMP,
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
          intelligence_job_id TEXT,
          reason TEXT,
          raw_json TEXT,
          created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
      `);
      await ensureSourceCrawlAccountingSchema(primary as never);
      await ensureSourceCrawlOpportunityGuard(primary as never);
    });

    afterAll(async () => {
      if (!primary || !concurrent) return;
      try {
        await primary.query('SET search_path TO public');
        await concurrent.query('SET search_path TO public');
        await primary.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      } finally {
        await primary.release();
        await concurrent.release();
      }
    });

    it('persists terminal timestamps with the current PostgreSQL crawl fence', async () => {
      if (!primary) throw new Error('Missing primary session.');
      const database = transactionalSession(primary);
      const completed = {
        finishedAt: null as Date | null,
        id: randomUUID(),
        jobAttempt: 0,
        jobId: '',
        status: 'running',
      };
      const failed = { ...completed, id: randomUUID() };
      await primary.query('INSERT INTO source_crawls (id) VALUES (?), (?)', [
        completed.id,
        failed.id,
      ]);
      await createSourceCrawlAttempt(database, {
        attemptKey: 'skip',
        sourceCrawlId: failed.id,
      });
      await recordSourceCrawlAttemptTerminalIntent(database, {
        attemptKey: 'skip',
        outcome: 'skipped',
        sourceCrawlId: failed.id,
        status: 'filtered',
      });
      await expect(
        completeSourceCrawl(
          completed,
          { error: '', status: 'completed' },
          database,
        ),
      ).resolves.toBe(true);
      await expect(
        failSourceCrawl(failed, 'interrupted', database),
      ).resolves.toBe(true);
      const result = await primary.query(`SELECT
          crawl.id, crawl.status, crawl.finished_at AS "finishedAt",
          item.outcome, item.terminal_at AS "terminalAt"
        FROM source_crawls AS crawl
        LEFT JOIN source_crawl_items AS item ON item.source_crawl_id = CAST(crawl.id AS TEXT)`);
      expect(result.rows).toEqual(
        expect.arrayContaining([
          {
            id: completed.id,
            status: 'completed',
            finishedAt: completed.finishedAt,
            outcome: null,
            terminalAt: null,
          },
          {
            id: failed.id,
            status: 'failed',
            finishedAt: failed.finishedAt,
            outcome: 'skipped',
            terminalAt: failed.finishedAt,
          },
        ]),
      );
    });

    it('deduplicates concurrent attempt creation by crawl and attempt key', async () => {
      if (!primary || !concurrent) throw new Error('Missing sessions.');
      const crawlId = randomUUID();
      await primary.query('INSERT INTO source_crawls (id) VALUES (?)', [
        crawlId,
      ]);

      const [first, second] = await Promise.all([
        createSourceCrawlAttempt(transactionalSession(primary), {
          attemptKey: 'provider:42',
          sourceCrawlId: crawlId,
        }),
        createSourceCrawlAttempt(transactionalSession(concurrent), {
          attemptKey: 'provider:42',
          sourceCrawlId: crawlId,
        }),
      ]);

      expect(first.id).toBe(second.id);
      const count = await primary.query(
        'SELECT COUNT(*)::integer AS count FROM source_crawl_items',
      );
      expect(count.rows[0]?.count).toBe(1);
    });

    it('inserts same-title opportunities with distinct crawler identities through the ORM', async () => {
      if (!database.transaction) {
        throw new Error(
          'PostgreSQL integration coverage requires transactions.',
        );
      }
      const opportunityIds = [randomUUID(), randomUUID()];
      const slugs = opportunityIds.map((id) => `crawl-opportunity-${id}`);

      try {
        await database.transaction(async (transaction) => {
          const opportunities = await getCollection('Opportunity', {
            db: transaction as never,
          });
          for (const [index, id] of opportunityIds.entries()) {
            await opportunities.create({
              _insertOnly: true,
              id,
              postingUrl: `https://example.com/jobs/platform-engineer-${index + 1}`,
              slug: slugs[index],
              title: 'Platform Engineer',
            });
          }
        });

        const persisted = await database.query(
          `SELECT id::text AS id, slug, title
             FROM public.opportunities
            WHERE id IN (?, ?)
            ORDER BY id`,
          opportunityIds,
        );
        expect(persisted.rows).toHaveLength(2);
        expect(new Set(persisted.rows.map((row) => row.id))).toEqual(
          new Set(opportunityIds),
        );
        expect(new Set(persisted.rows.map((row) => row.slug))).toEqual(
          new Set(slugs),
        );
        expect(
          persisted.rows.every((row) => row.title === 'Platform Engineer'),
        ).toBe(true);
      } finally {
        await database.query(
          'DELETE FROM public.opportunities WHERE id IN (?, ?)',
          opportunityIds,
        );
      }
    });

    it('finds an attempt through the attempt index in every statement keyed by crawl and attempt', async () => {
      if (!primary) throw new Error('Missing primary session.');
      const session = primary;
      const crawlId = randomUUID();
      const opportunityId = randomUUID();
      await session.query('INSERT INTO source_crawls (id) VALUES (?)', [
        crawlId,
      ]);
      await session.query('INSERT INTO opportunities (id) VALUES (?)', [
        opportunityId,
      ]);
      const recorded: { parameters?: unknown[]; sql: string }[] = [];
      const recording = () =>
        transactionalSession({
          query: async (sql: string, parameters?: unknown[]) => {
            recorded.push({ parameters, sql });
            return parameters
              ? await session.query(sql, parameters)
              : await session.query(sql);
          },
        } as unknown as DbSession);

      // One posting written through to an opportunity, one skipped: every
      // statement a posting's accounting runs.
      await createSourceCrawlAttempt(recording(), {
        attemptKey: '1',
        sourceCrawlId: crawlId,
      });
      await prepareSourceCrawlAttempt(recording(), {
        attemptKey: '1',
        externalId: 'indexed-1',
        postingUrl: 'https://example.com/indexed-1',
        sourceCrawlId: crawlId,
      });
      await recordSourceCrawlAttemptPersistenceIntent(recording(), {
        attemptKey: '1',
        intent: 'reused',
        opportunityId,
        sourceCrawlId: crawlId,
      });
      await finalizeSourceCrawlAttempt(recording(), {
        attemptKey: '1',
        opportunityId,
        outcome: 'reused',
        sourceCrawlId: crawlId,
        status: 'duplicate',
      });
      // Finalizing again finds nothing pending and reads the attempt back.
      await finalizeSourceCrawlAttempt(recording(), {
        attemptKey: '1',
        opportunityId,
        outcome: 'reused',
        sourceCrawlId: crawlId,
        status: 'duplicate',
      });
      // The intent as a crawl writes it: together with the final identities.
      await createSourceCrawlAttempt(recording(), {
        attemptKey: '3',
        sourceCrawlId: crawlId,
      });
      await recordSourceCrawlAttemptPersistenceIntent(recording(), {
        attemptKey: '3',
        intent: 'reused',
        opportunityId,
        prepared: {
          externalId: 'indexed-3',
          postingUrl: 'https://example.com/indexed-3',
        },
        sourceCrawlId: crawlId,
      });
      await createSourceCrawlAttempt(recording(), {
        attemptKey: '2',
        sourceCrawlId: crawlId,
      });
      await recordSourceCrawlAttemptTerminalIntent(recording(), {
        attemptKey: '2',
        outcome: 'skipped',
        sourceCrawlId: crawlId,
        status: 'skipped_not_relevant',
      });
      await recoverSourceCrawlAttempt(recording(), {
        attemptKey: '2',
        sourceCrawlId: crawlId,
      });

      const byAttempt = recorded.filter(
        ({ sql }) => /attempt_key = \?/.test(sql) && !/^\s*INSERT/i.test(sql),
      );
      // Prepare, the intent with and without the final identities, finalize,
      // terminal intent, and the two reads of an attempt.
      expect(new Set(byAttempt.map(({ sql }) => sql)).size).toBe(7);
      // The table here is a few rows, where the planner would read it whole
      // whatever indexes exist. With that plan priced out, it names the
      // attempt index only if the statement's conditions let it use one.
      await session.query('BEGIN');
      try {
        await session.query('SET LOCAL enable_seqscan = off');
        for (const { parameters, sql } of byAttempt) {
          const plan = await session.query(`EXPLAIN ${sql}`, parameters ?? []);
          const text = (plan.rows as Record<string, unknown>[])
            .map((row) => String(Object.values(row)[0]))
            .join('\n');
          expect(text, sql).toContain(
            'source_crawl_items_source_crawl_attempt_uidx',
          );
        }
      } finally {
        await session.query('ROLLBACK');
      }
    });

    it('fences terminal outcomes and reconciles every committed outcome', async () => {
      if (!primary) throw new Error('Missing primary session.');
      const crawlId = randomUUID();
      await primary.query('INSERT INTO source_crawls (id) VALUES (?)', [
        crawlId,
      ]);
      const outcomes = [
        'created',
        'reused',
        'relisted',
        'duplicate',
        'skipped',
        'failed_persistence',
      ] as const;
      const opportunityIds = new Map<string, string>();
      for (const outcome of outcomes.slice(0, 4)) {
        const opportunityId = randomUUID();
        opportunityIds.set(outcome, opportunityId);
        await primary.query('INSERT INTO opportunities (id) VALUES (?)', [
          opportunityId,
        ]);
      }
      for (const outcome of outcomes) {
        await createSourceCrawlAttempt(transactionalSession(primary), {
          attemptKey: outcome,
          sourceCrawlId: crawlId,
        });
        await finalizeSourceCrawlAttempt(transactionalSession(primary), {
          attemptKey: outcome,
          canonicalUrl:
            outcome === 'created' ? 'https://example.com/resolved' : undefined,
          companyName: outcome === 'created' ? 'Example Co' : undefined,
          opportunityId: opportunityIds.get(outcome),
          outcome,
          postingUrl:
            outcome === 'created'
              ? 'https://example.com/discovered'
              : undefined,
          rawJson: outcome === 'created' ? '{"resolved":true}' : undefined,
          sourceCrawlId: crawlId,
          title: outcome === 'created' ? 'Resolved role' : undefined,
        });
      }

      await expect(
        finalizeSourceCrawlAttempt(transactionalSession(primary), {
          attemptKey: 'created',
          opportunityId: opportunityIds.get('created'),
          outcome: 'created',
          sourceCrawlId: crawlId,
        }),
      ).resolves.toMatchObject({ outcome: 'created' });
      await expect(
        finalizeSourceCrawlAttempt(transactionalSession(primary), {
          attemptKey: 'created',
          outcome: 'skipped',
          sourceCrawlId: crawlId,
        }),
      ).rejects.toThrow('already terminal with outcome created');

      const accounting = await reconcileSourceCrawlAccounting(
        transactionalSession(primary),
        crawlId,
        { requireTerminal: true },
      );
      expect(accounting).toEqual({
        attemptCount: 6,
        createdCount: 1,
        duplicateCount: 1,
        failedPersistenceCount: 1,
        pendingCount: 0,
        relistedCount: 1,
        reusedCount: 1,
        skippedCount: 1,
        terminalCount: 6,
      });
      const crawl = await primary.query(
        `SELECT result_count AS "resultCount",
                new_opportunity_count AS "createdCount",
                terminal_count AS "terminalCount"
         FROM source_crawls WHERE id = ?`,
        [crawlId],
      );
      expect(crawl.rows[0]).toEqual({
        createdCount: 1,
        resultCount: 6,
        terminalCount: 6,
      });
      const createdItem = await primary.query(
        `SELECT canonical_url AS "canonicalUrl",
                posting_url AS "postingUrl",
                company_name AS "companyName",
                title,
                raw_json AS "rawJson"
         FROM source_crawl_items
         WHERE source_crawl_id = ? AND attempt_key = 'created'`,
        [crawlId],
      );
      expect(createdItem.rows[0]).toEqual({
        canonicalUrl: 'https://example.com/resolved',
        companyName: 'Example Co',
        postingUrl: 'https://example.com/discovered',
        rawJson: '{"resolved":true}',
        title: 'Resolved role',
      });
    });

    it('retains the opportunity foreign key and rejects unfinished crawls', async () => {
      if (!primary) throw new Error('Missing primary session.');
      const crawlId = randomUUID();
      await primary.query('INSERT INTO source_crawls (id) VALUES (?)', [
        crawlId,
      ]);
      await createSourceCrawlAttempt(transactionalSession(primary), {
        attemptKey: 'pending',
        sourceCrawlId: crawlId,
      });
      await expect(
        reconcileSourceCrawlAccounting(transactionalSession(primary), crawlId, {
          requireTerminal: true,
        }),
      ).rejects.toThrow('non-terminal attempts');
      await expect(
        primary.query(
          'UPDATE source_crawl_items SET opportunity_id = ? WHERE source_crawl_id = ?',
          [randomUUID(), crawlId],
        ),
      ).rejects.toMatchObject({ code: 'DATABASE_ERROR' });
      expect(
        await getSourceCrawlAccountingSchemaStatus(primary as never),
      ).toEqual({
        attemptIndexPresent: true,
        outcomeConstraintPresent: true,
        requiredColumnsPresent: 3,
        requiredColumnsTotal: 3,
      });
      await expect(
        primary.query(
          `INSERT INTO source_crawl_items (
             id, slug, context, source_crawl_id, attempt_key, outcome
           ) VALUES (?, ?, '', ?, ?, NULL)`,
          [
            randomUUID(),
            `null-outcome-${randomUUID()}`,
            crawlId,
            'null-outcome',
          ],
        ),
      ).rejects.toMatchObject({ code: 'DATABASE_ERROR' });
      const durableOpportunityId = randomUUID();
      await primary.query('INSERT INTO opportunities (id) VALUES (?)', [
        durableOpportunityId,
      ]);
      await expect(
        primary.query(
          `UPDATE source_crawl_items
           SET outcome = 'failed_persistence', opportunity_id = ?
           WHERE source_crawl_id = ? AND attempt_key = 'pending'`,
          [durableOpportunityId, crawlId],
        ),
      ).rejects.toMatchObject({ code: 'DATABASE_ERROR' });
      await expect(
        primary.query(
          `UPDATE source_crawl_items
           SET outcome = 'created', opportunity_id = NULL
           WHERE source_crawl_id = ? AND attempt_key = 'pending'`,
          [crawlId],
        ),
      ).rejects.toMatchObject({ code: 'DATABASE_ERROR' });
    });

    it('rejects an attempt that loses the race with terminal crawl fencing', async () => {
      if (!primary || !concurrent) throw new Error('Missing sessions.');
      const crawlId = randomUUID();
      await primary.query('INSERT INTO source_crawls (id) VALUES (?)', [
        crawlId,
      ]);
      await primary.query('BEGIN');
      await primary.query(
        'SELECT id FROM source_crawls WHERE id = ? FOR UPDATE',
        [crawlId],
      );

      let transactionStarted: (() => void) | undefined;
      const started = new Promise<void>((resolve) => {
        transactionStarted = resolve;
      });
      const concurrentDatabase = {
        query: concurrent.query.bind(concurrent),
        transaction: async <T>(work: (db: DbSession) => Promise<T>) => {
          await concurrent?.query('BEGIN');
          transactionStarted?.();
          try {
            const result = await work(concurrent as DbSession);
            await concurrent?.query('COMMIT');
            return result;
          } catch (error) {
            await concurrent?.query('ROLLBACK');
            throw error;
          }
        },
      } as unknown as SmrtDatabase;
      const lateAttempt = createSourceCrawlAttempt(concurrentDatabase, {
        attemptKey: 'late',
        sourceCrawlId: crawlId,
      });
      await started;
      await primary.query(
        `UPDATE source_crawls
         SET status = 'timed_out', finished_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [crawlId],
      );
      await primary.query('COMMIT');

      await expect(lateAttempt).rejects.toThrow('is no longer running');
      const attempts = await primary.query(
        'SELECT COUNT(*)::integer AS count FROM source_crawl_items WHERE source_crawl_id = ?',
        [crawlId],
      );
      expect(attempts.rows[0]?.count).toBe(0);
    });

    it('holds the parent fence from success reconciliation through terminalization', async () => {
      if (!primary || !concurrent) throw new Error('Missing sessions.');
      const crawlId = randomUUID();
      await primary.query('INSERT INTO source_crawls (id) VALUES (?)', [
        crawlId,
      ]);
      await createSourceCrawlAttempt(transactionalSession(primary), {
        attemptKey: 'finished',
        sourceCrawlId: crawlId,
      });
      await finalizeSourceCrawlAttempt(transactionalSession(primary), {
        attemptKey: 'finished',
        outcome: 'skipped',
        sourceCrawlId: crawlId,
        status: 'skipped_not_relevant',
      });

      let terminalUpdateReached: (() => void) | undefined;
      const terminalUpdateStarted = new Promise<void>((resolve) => {
        terminalUpdateReached = resolve;
      });
      let releaseTerminalUpdate: (() => void) | undefined;
      const terminalUpdateReleased = new Promise<void>((resolve) => {
        releaseTerminalUpdate = resolve;
      });
      const completionDatabase = {
        query: primary.query.bind(primary),
        transaction: async <T>(work: (db: DbSession) => Promise<T>) => {
          await primary?.query('BEGIN');
          const transaction = {
            query: async (sql: string, parameters?: unknown[]) => {
              if (sql.includes('SET status = ?, finished_at = ?')) {
                terminalUpdateReached?.();
                await terminalUpdateReleased;
              }
              return await primary?.query(sql, parameters);
            },
          } as DbSession;
          try {
            const result = await work(transaction);
            await primary?.query('COMMIT');
            return result;
          } catch (error) {
            await primary?.query('ROLLBACK');
            throw error;
          }
        },
      } as unknown as SmrtDatabase;
      const completion = completeSourceCrawl(
        manualCrawl(crawlId),
        { error: '', status: 'completed' },
        completionDatabase,
      );
      await terminalUpdateStarted;

      let lateTransactionStarted: (() => void) | undefined;
      const lateStarted = new Promise<void>((resolve) => {
        lateTransactionStarted = resolve;
      });
      const concurrentDatabase = {
        query: concurrent.query.bind(concurrent),
        transaction: async <T>(work: (db: DbSession) => Promise<T>) => {
          await concurrent?.query('BEGIN');
          lateTransactionStarted?.();
          try {
            const result = await work(concurrent as DbSession);
            await concurrent?.query('COMMIT');
            return result;
          } catch (error) {
            await concurrent?.query('ROLLBACK');
            throw error;
          }
        },
      } as unknown as SmrtDatabase;
      const lateAttempt = createSourceCrawlAttempt(concurrentDatabase, {
        attemptKey: 'late-after-reconcile',
        sourceCrawlId: crawlId,
      });
      await lateStarted;
      releaseTerminalUpdate?.();

      await expect(completion).resolves.toBe(true);
      await expect(lateAttempt).rejects.toThrow('is no longer running');
      const state = await primary.query(
        `SELECT status, pending_count AS "pendingCount",
                (SELECT COUNT(*)::integer FROM source_crawl_items
                 WHERE source_crawl_id = ? AND outcome = 'pending') AS "pendingItems"
         FROM source_crawls WHERE id = ?`,
        [crawlId, crawlId],
      );
      expect(state.rows[0]).toEqual({
        pendingCount: 0,
        pendingItems: 0,
        status: 'completed',
      });
    });

    it('recovers created, reused, and relisted outcomes after post-save process loss', async () => {
      if (!primary) throw new Error('Missing primary session.');
      const crawlId = randomUUID();
      const startedAt = new Date(Date.now() - 60_000);
      await primary.query(
        'INSERT INTO source_crawls (id, source_id, started_at) VALUES (?, ?, ?)',
        [crawlId, 'source-recovery', startedAt],
      );
      const createdId = randomUUID();
      const reusedId = randomUUID();
      const relistedId = randomUUID();
      const attempts = [
        {
          attemptKey: 'created-loss',
          externalId: 'created-identity',
          opportunityId: createdId,
          relisted: false,
        },
        {
          attemptKey: 'reused-loss',
          externalId: 'reused-identity',
          opportunityId: reusedId,
          relisted: false,
        },
        {
          attemptKey: 'relisted-loss',
          externalId: 'relisted-identity',
          opportunityId: relistedId,
          relisted: true,
        },
      ];
      for (const attempt of attempts) {
        await createSourceCrawlAttempt(transactionalSession(primary), {
          attemptKey: attempt.attemptKey,
          sourceCrawlId: crawlId,
        });
        await prepareSourceCrawlAttempt(transactionalSession(primary), {
          ...attempt,
          postingUrl: `https://example.com/${attempt.attemptKey}`,
          sourceCrawlId: crawlId,
        });
        await recordSourceCrawlAttemptPersistenceIntent(
          transactionalSession(primary),
          {
            attemptKey: attempt.attemptKey,
            intent:
              attempt.attemptKey === 'created-loss'
                ? 'created'
                : attempt.relisted
                  ? 'relisted'
                  : 'reused',
            opportunityId: attempt.opportunityId,
            sourceCrawlId: crawlId,
          },
        );
      }
      await primary.query(
        `INSERT INTO opportunities
           (id, source_id, external_id, posting_url, created_at)
         VALUES
           (?, 'source-recovery', 'created-identity', 'https://example.com/created-loss', CURRENT_TIMESTAMP),
           (?, 'source-recovery', 'reused-identity', 'https://example.com/reused-loss', ?),
           (?, 'source-recovery', 'relisted-identity', 'https://example.com/relisted-loss', ?)`,
        [
          createdId,
          reusedId,
          new Date(startedAt.getTime() - 60_000),
          relistedId,
          new Date(startedAt.getTime() - 60_000),
        ],
      );

      await expect(
        failSourceCrawl(
          manualCrawl(crawlId),
          'worker process disappeared after opportunity save',
          transactionalSession(primary),
        ),
      ).resolves.toBe(true);
      const recovered = await primary.query(
        `SELECT attempt_key AS "attemptKey", outcome,
                opportunity_id AS "opportunityId"
         FROM source_crawl_items WHERE source_crawl_id = ?
         ORDER BY attempt_key`,
        [crawlId],
      );
      expect(recovered.rows).toEqual([
        {
          attemptKey: 'created-loss',
          opportunityId: createdId,
          outcome: 'created',
        },
        {
          attemptKey: 'relisted-loss',
          opportunityId: relistedId,
          outcome: 'relisted',
        },
        {
          attemptKey: 'reused-loss',
          opportunityId: reusedId,
          outcome: 'reused',
        },
      ]);
      const accounting = await primary.query(
        `SELECT new_opportunity_count AS "createdCount",
                reused_count AS "reusedCount",
                relisted_count AS "relistedCount",
                failed_persistence_count AS "failedPersistenceCount"
         FROM source_crawls WHERE id = ?`,
        [crawlId],
      );
      expect(accounting.rows[0]).toEqual({
        createdCount: 1,
        failedPersistenceCount: 0,
        relistedCount: 1,
        reusedCount: 1,
      });
    });

    it('fails closed when pending recovery matches multiple opportunities', async () => {
      if (!primary) throw new Error('Missing primary session.');
      const crawlId = randomUUID();
      await primary.query(
        'INSERT INTO source_crawls (id, source_id, started_at) VALUES (?, ?, CURRENT_TIMESTAMP)',
        [crawlId, 'source-ambiguous'],
      );
      await createSourceCrawlAttempt(transactionalSession(primary), {
        attemptKey: 'ambiguous-loss',
        sourceCrawlId: crawlId,
      });
      await prepareSourceCrawlAttempt(transactionalSession(primary), {
        attemptKey: 'ambiguous-loss',
        externalId: 'ambiguous-identity',
        sourceCrawlId: crawlId,
      });
      const intendedOpportunityId = randomUUID();
      await recordSourceCrawlAttemptPersistenceIntent(
        transactionalSession(primary),
        {
          attemptKey: 'ambiguous-loss',
          intent: 'created',
          opportunityId: intendedOpportunityId,
          sourceCrawlId: crawlId,
        },
      );
      await primary.query(
        `INSERT INTO opportunities (id, source_id, external_id)
         VALUES (?, 'source-ambiguous', 'ambiguous-identity'),
                (?, 'source-ambiguous', 'ambiguous-identity')`,
        [intendedOpportunityId, randomUUID()],
      );

      await expect(
        failSourceCrawl(
          manualCrawl(crawlId),
          'ambiguous recovery',
          transactionalSession(primary),
        ),
      ).rejects.toThrow('matches multiple durable opportunities');
      const state = await primary.query(
        `SELECT crawl.status, item.outcome
         FROM source_crawls AS crawl
         JOIN source_crawl_items AS item
           ON item.source_crawl_id = CAST(crawl.id AS TEXT)
         WHERE crawl.id = ?`,
        [crawlId],
      );
      expect(state.rows[0]).toEqual({ outcome: 'pending', status: 'running' });
    });

    it("does not credit an earlier crawl's posting to an interrupted attempt that recorded no intent", async () => {
      if (!primary) throw new Error('Missing primary session.');
      const crawlId = randomUUID();
      const knownOpportunityId = randomUUID();
      await primary.query(
        'INSERT INTO source_crawls (id, source_id, started_at) VALUES (?, ?, CURRENT_TIMESTAMP)',
        [crawlId, 'source-missing-intent'],
      );
      // An earlier crawl persisted this posting. The interrupted attempt
      // resolved the same identity but never recorded an intent, so it never
      // reached persistence.
      await primary.query(
        `INSERT INTO opportunities (id, source_id, external_id)
         VALUES (?, 'source-missing-intent', 'missing-intent-identity')`,
        [knownOpportunityId],
      );
      await createSourceCrawlAttempt(transactionalSession(primary), {
        attemptKey: 'missing-intent',
        sourceCrawlId: crawlId,
      });
      await prepareSourceCrawlAttempt(transactionalSession(primary), {
        attemptKey: 'missing-intent',
        externalId: 'missing-intent-identity',
        sourceCrawlId: crawlId,
      });

      // Recovery credits nothing and leaves the attempt pending, so the
      // caller that owns the crawl's terminal state records it as failed.
      await expect(
        transactionalSession(primary).transaction?.(
          async (transaction) =>
            await recoverPendingSourceCrawlAttempts(
              transaction as never,
              crawlId,
            ),
        ),
      ).resolves.toBe(0);
      const state = await primary.query(
        `SELECT item.outcome, item.status AS "itemStatus",
                item.opportunity_id AS "opportunityId"
         FROM source_crawl_items AS item
         WHERE item.source_crawl_id = ?`,
        [crawlId],
      );
      expect(state.rows[0]).toEqual({
        itemStatus: 'pending',
        opportunityId: null,
        outcome: 'pending',
      });
      const opportunities = await primary.query(
        `SELECT CAST(id AS TEXT) AS id FROM opportunities
         WHERE source_id = 'source-missing-intent'`,
      );
      expect(opportunities.rows).toEqual([{ id: knownOpportunityId }]);
    });

    it('fails closed when a recorded intent is not one recovery understands', async () => {
      if (!primary) throw new Error('Missing primary session.');
      const crawlId = randomUUID();
      await primary.query(
        'INSERT INTO source_crawls (id, source_id, started_at) VALUES (?, ?, CURRENT_TIMESTAMP)',
        [crawlId, 'source-unknown-intent'],
      );
      await createSourceCrawlAttempt(transactionalSession(primary), {
        attemptKey: 'unknown-intent',
        sourceCrawlId: crawlId,
      });
      await prepareSourceCrawlAttempt(transactionalSession(primary), {
        attemptKey: 'unknown-intent',
        externalId: 'unknown-intent-identity',
        sourceCrawlId: crawlId,
      });
      await primary.query(
        `UPDATE source_crawl_items SET status = 'pending_merged:elsewhere'
         WHERE source_crawl_id = ?`,
        [crawlId],
      );
      await primary.query(
        `INSERT INTO opportunities (id, source_id, external_id)
         VALUES (?, 'source-unknown-intent', 'unknown-intent-identity')`,
        [randomUUID()],
      );

      await expect(
        transactionalSession(primary).transaction?.(
          async (transaction) =>
            await recoverPendingSourceCrawlAttempts(
              transaction as never,
              crawlId,
            ),
        ),
      ).rejects.toThrow('no unambiguous persistence intent');
      const state = await primary.query(
        `SELECT item.outcome FROM source_crawl_items AS item
         WHERE item.source_crawl_id = ?`,
        [crawlId],
      );
      expect(state.rows[0]).toEqual({ outcome: 'pending' });
    });

    it('does not credit a foreign later-crawl Opportunity to a pre-save created intent', async () => {
      if (!primary) throw new Error('Missing primary session.');
      const crawlId = randomUUID();
      const intendedOpportunityId = randomUUID();
      const foreignOpportunityId = randomUUID();
      await primary.query(
        'INSERT INTO source_crawls (id, source_id, started_at) VALUES (?, ?, CURRENT_TIMESTAMP)',
        [crawlId, 'source-pre-save-loss'],
      );
      await createSourceCrawlAttempt(transactionalSession(primary), {
        attemptKey: 'pre-save-loss',
        sourceCrawlId: crawlId,
      });
      await prepareSourceCrawlAttempt(transactionalSession(primary), {
        attemptKey: 'pre-save-loss',
        canonicalUrl: 'https://example.com/final/pre-save-loss',
        sourceCrawlId: crawlId,
      });
      await recordSourceCrawlAttemptPersistenceIntent(
        transactionalSession(primary),
        {
          attemptKey: 'pre-save-loss',
          intent: 'created',
          opportunityId: intendedOpportunityId,
          sourceCrawlId: crawlId,
        },
      );
      await primary.query(
        `INSERT INTO opportunities (id, source_id, canonical_url)
         VALUES (?, 'source-pre-save-loss', 'https://example.com/final/pre-save-loss')`,
        [foreignOpportunityId],
      );

      await expect(
        failSourceCrawl(
          manualCrawl(crawlId),
          'worker disappeared before its own opportunity insert',
          transactionalSession(primary),
        ),
      ).resolves.toBe(true);
      const state = await primary.query(
        `SELECT item.outcome, item.opportunity_id AS "opportunityId",
                crawl.new_opportunity_count AS "createdCount",
                crawl.failed_persistence_count AS "failedPersistenceCount"
         FROM source_crawls AS crawl
         JOIN source_crawl_items AS item
           ON item.source_crawl_id = CAST(crawl.id AS TEXT)
         WHERE crawl.id = ?`,
        [crawlId],
      );
      expect(state.rows[0]).toEqual({
        createdCount: 0,
        failedPersistenceCount: 1,
        opportunityId: null,
        outcome: 'failed_persistence',
      });
    });

    it('recovers the attributed Opportunity through a final-detail-only identity', async () => {
      if (!primary) throw new Error('Missing primary session.');
      const crawlId = randomUUID();
      const opportunityId = randomUUID();
      await primary.query(
        'INSERT INTO source_crawls (id, source_id, started_at) VALUES (?, ?, CURRENT_TIMESTAMP)',
        [crawlId, 'source-final-detail'],
      );
      await createSourceCrawlAttempt(transactionalSession(primary), {
        attemptKey: 'final-detail-loss',
        sourceCrawlId: crawlId,
      });
      await prepareSourceCrawlAttempt(transactionalSession(primary), {
        attemptKey: 'final-detail-loss',
        canonicalUrl: 'https://provider.example/final/42',
        postingUrl: 'https://alias.example/discovered/42',
        sourceCrawlId: crawlId,
      });
      await recordSourceCrawlAttemptPersistenceIntent(
        transactionalSession(primary),
        {
          attemptKey: 'final-detail-loss',
          intent: 'created',
          opportunityId,
          sourceCrawlId: crawlId,
        },
      );
      await primary.query(
        `INSERT INTO opportunities (id, source_id, canonical_url)
         VALUES (?, 'source-final-detail', 'https://provider.example/final/42')`,
        [opportunityId],
      );

      await expect(
        failSourceCrawl(
          manualCrawl(crawlId),
          'worker disappeared after final-detail save',
          transactionalSession(primary),
        ),
      ).resolves.toBe(true);
      const state = await primary.query(
        `SELECT outcome, opportunity_id AS "opportunityId", canonical_url AS "canonicalUrl"
         FROM source_crawl_items WHERE source_crawl_id = ?`,
        [crawlId],
      );
      expect(state.rows[0]).toEqual({
        canonicalUrl: 'https://provider.example/final/42',
        opportunityId,
        outcome: 'created',
      });
    });

    it('atomically reconciles an attributed write recovered before catch-path terminalization', async () => {
      if (!primary) throw new Error('Missing primary session.');
      const crawlId = randomUUID();
      const opportunityId = randomUUID();
      await primary.query(
        'INSERT INTO source_crawls (id, source_id, started_at) VALUES (?, ?, CURRENT_TIMESTAMP)',
        [crawlId, 'source-direct-recovery'],
      );
      await createSourceCrawlAttempt(transactionalSession(primary), {
        attemptKey: 'direct-recovery',
        sourceCrawlId: crawlId,
      });
      await prepareSourceCrawlAttempt(transactionalSession(primary), {
        attemptKey: 'direct-recovery',
        externalId: 'direct-recovery-id',
        sourceCrawlId: crawlId,
      });
      await recordSourceCrawlAttemptPersistenceIntent(
        transactionalSession(primary),
        {
          attemptKey: 'direct-recovery',
          intent: 'created',
          opportunityId,
          sourceCrawlId: crawlId,
        },
      );
      await primary.query(
        `INSERT INTO opportunities (id, source_id, external_id)
         VALUES (?, 'source-direct-recovery', 'direct-recovery-id')`,
        [opportunityId],
      );

      await expect(
        recoverSourceCrawlAttempt(transactionalSession(primary), {
          attemptKey: 'direct-recovery',
          sourceCrawlId: crawlId,
        }),
      ).resolves.toBe('created');
      const state = await primary.query(
        `SELECT item.outcome, item.opportunity_id AS "opportunityId",
                crawl.new_opportunity_count AS "createdCount",
                crawl.pending_count AS "pendingCount",
                crawl.terminal_count AS "terminalCount"
         FROM source_crawls AS crawl
         JOIN source_crawl_items AS item
           ON item.source_crawl_id = CAST(crawl.id AS TEXT)
         WHERE crawl.id = ?`,
        [crawlId],
      );
      expect(state.rows[0]).toEqual({
        createdCount: 1,
        opportunityId,
        outcome: 'created',
        pendingCount: 0,
        terminalCount: 1,
      });
    });

    it('fails live dedupe closed when URL and external-id aliases resolve to different Opportunities', async () => {
      if (!primary) throw new Error('Missing primary session.');
      const canonicalId = randomUUID();
      const externalId = randomUUID();
      await primary.query(
        `INSERT INTO opportunities
           (id, source_id, external_id, canonical_url)
         VALUES
           (?, 'source-live-ambiguity', '', 'https://example.com/final/ambiguous'),
           (?, 'source-live-ambiguity', 'external-ambiguous', '')`,
        [canonicalId, externalId],
      );
      const identities = [
        { canonicalUrl: 'https://example.com/final/ambiguous' },
        {
          externalId: 'external-ambiguous',
          sourceId: 'source-live-ambiguity',
        },
      ];
      await expect(
        findUniqueOpportunityIdentityMatch(identities, async (where) => {
          if (where.canonicalUrl) {
            const result = await primary?.query(
              `SELECT id::text AS id FROM opportunities WHERE canonical_url = ? LIMIT 2`,
              [where.canonicalUrl],
            );
            return (result?.rows ?? []) as never;
          }
          const result = await primary?.query(
            `SELECT id::text AS id FROM opportunities
             WHERE source_id = ? AND external_id = ? LIMIT 2`,
            [where.sourceId, where.externalId],
          );
          return (result?.rows ?? []) as never;
        }),
      ).rejects.toThrow('ambiguous across 2 durable records');
    });

    it('fails recovery closed when a raw root alias identifies a second Opportunity', async () => {
      if (!primary) throw new Error('Missing primary session.');
      const crawlId = randomUUID();
      const intendedOpportunityId = randomUUID();
      const aliasOpportunityId = randomUUID();
      await primary.query(
        'INSERT INTO source_crawls (id, source_id, started_at) VALUES (?, ?, CURRENT_TIMESTAMP)',
        [crawlId, 'source-raw-alias'],
      );
      await createSourceCrawlAttempt(transactionalSession(primary), {
        attemptKey: 'raw-alias-loss',
        sourceCrawlId: crawlId,
      });
      await prepareSourceCrawlAttempt(transactionalSession(primary), {
        attemptKey: 'raw-alias-loss',
        canonicalUrl: 'https://provider.example/final/raw-alias',
        rawJson: JSON.stringify({
          recoveryIdentities: {
            finalCanonicalUrl: 'https://provider.example/final/raw-alias',
            rootPostingUrl: 'https://alias.example/root/raw-alias',
          },
        }),
        sourceCrawlId: crawlId,
      });
      await recordSourceCrawlAttemptPersistenceIntent(
        transactionalSession(primary),
        {
          attemptKey: 'raw-alias-loss',
          intent: 'created',
          opportunityId: intendedOpportunityId,
          sourceCrawlId: crawlId,
        },
      );
      await primary.query(
        `INSERT INTO opportunities (id, source_id, canonical_url)
         VALUES
           (?, 'source-raw-alias', 'https://provider.example/final/raw-alias'),
           (?, 'source-raw-alias', 'https://alias.example/root/raw-alias')`,
        [intendedOpportunityId, aliasOpportunityId],
      );

      await expect(
        failSourceCrawl(
          manualCrawl(crawlId),
          'worker disappeared after save',
          transactionalSession(primary),
        ),
      ).rejects.toThrow('matches multiple durable opportunities');
      const state = await primary.query(
        `SELECT crawl.status, item.outcome
         FROM source_crawls AS crawl
         JOIN source_crawl_items AS item
           ON item.source_crawl_id = CAST(crawl.id AS TEXT)
         WHERE crawl.id = ?`,
        [crawlId],
      );
      expect(state.rows[0]).toEqual({ outcome: 'pending', status: 'running' });
    });

    it('recovers durable skipped and duplicate intents after process loss', async () => {
      if (!primary) throw new Error('Missing primary session.');
      const crawlId = randomUUID();
      await primary.query(
        'INSERT INTO source_crawls (id, source_id, started_at) VALUES (?, ?, CURRENT_TIMESTAMP)',
        [crawlId, 'source-terminal-intents'],
      );
      for (const [attemptKey, outcome, status] of [
        ['skipped-loss', 'skipped', 'skipped_not_relevant'],
        ['duplicate-loss', 'duplicate', 'duplicate'],
      ] as const) {
        await createSourceCrawlAttempt(transactionalSession(primary), {
          attemptKey,
          sourceCrawlId: crawlId,
        });
        await recordSourceCrawlAttemptTerminalIntent(
          transactionalSession(primary),
          { attemptKey, outcome, sourceCrawlId: crawlId, status },
        );
      }

      await expect(
        failSourceCrawl(
          manualCrawl(crawlId),
          'worker disappeared before terminal write returned',
          transactionalSession(primary),
        ),
      ).resolves.toBe(true);
      const state = await primary.query(
        `SELECT item.attempt_key AS "attemptKey", item.outcome, item.status,
                crawl.duplicate_count AS "duplicateCount",
                crawl.skipped_count AS "skippedCount",
                crawl.failed_persistence_count AS "failedPersistenceCount"
         FROM source_crawls AS crawl
         JOIN source_crawl_items AS item
           ON item.source_crawl_id = CAST(crawl.id AS TEXT)
         WHERE crawl.id = ? ORDER BY item.attempt_key`,
        [crawlId],
      );
      expect(state.rows).toEqual([
        {
          attemptKey: 'duplicate-loss',
          duplicateCount: 1,
          failedPersistenceCount: 0,
          outcome: 'duplicate',
          skippedCount: 1,
          status: 'duplicate',
        },
        {
          attemptKey: 'skipped-loss',
          duplicateCount: 1,
          failedPersistenceCount: 0,
          outcome: 'skipped',
          skippedCount: 1,
          status: 'skipped_not_relevant',
        },
      ]);
    });

    it('holds the parent fence through the Opportunity insert and created terminalization', async () => {
      if (!primary || !concurrent) throw new Error('Missing sessions.');
      const crawlId = randomUUID();
      const opportunityId = randomUUID();
      await primary.query(
        'INSERT INTO source_crawls (id, source_id, started_at) VALUES (?, ?, CURRENT_TIMESTAMP)',
        [crawlId, 'source-watchdog-save'],
      );
      await createSourceCrawlAttempt(transactionalSession(primary), {
        attemptKey: 'watchdog-vs-save',
        canonicalUrl: 'https://example.com/jobs/watchdog-save',
        sourceCrawlId: crawlId,
      });

      let insertedResolve: (() => void) | undefined;
      const inserted = new Promise<void>((resolve) => {
        insertedResolve = resolve;
      });
      let releaseResolve: (() => void) | undefined;
      const release = new Promise<void>((resolve) => {
        releaseResolve = resolve;
      });
      const persistence = persistCreatedSourceCrawlAttempt(
        transactionalSession(primary),
        {
          attemptKey: 'watchdog-vs-save',
          canonicalUrl: 'https://example.com/jobs/watchdog-save',
          contentFingerprint: 'watchdog-fingerprint',
          contentVersion: 1,
          opportunityId,
          sourceCrawlId: crawlId,
          status: 'created_opportunity',
        },
        async (transaction) => {
          await transaction.query(
            `INSERT INTO opportunities (id, source_id, canonical_url)
             VALUES (?, 'source-watchdog-save', 'https://example.com/jobs/watchdog-save')`,
            [opportunityId],
          );
          insertedResolve?.();
          await release;
          return opportunityId;
        },
      );
      await inserted;
      const watchdog = failSourceCrawl(
        manualCrawl(crawlId),
        'watchdog raced the save',
        transactionalSession(concurrent),
      );
      const watchdogState = await Promise.race([
        watchdog.then(() => 'settled'),
        new Promise<'blocked'>((resolve) =>
          setTimeout(() => resolve('blocked'), 100),
        ),
      ]);
      expect(watchdogState).toBe('blocked');
      releaseResolve?.();
      await expect(persistence).resolves.toMatchObject({
        attempt: { opportunityId, outcome: 'created' },
        value: opportunityId,
      });
      await expect(watchdog).resolves.toBe(true);

      const state = await primary.query(
        `SELECT crawl.new_opportunity_count AS "createdCount",
                crawl.failed_persistence_count AS "failedPersistenceCount",
                item.outcome, item.opportunity_id AS "opportunityId",
                (SELECT COUNT(*)::integer FROM opportunities WHERE id = ?) AS "opportunityCount"
         FROM source_crawls AS crawl
         JOIN source_crawl_items AS item
           ON item.source_crawl_id = CAST(crawl.id AS TEXT)
         WHERE crawl.id = ?`,
        [opportunityId, crawlId],
      );
      expect(state.rows[0]).toEqual({
        createdCount: 1,
        failedPersistenceCount: 0,
        opportunityCount: 1,
        opportunityId,
        outcome: 'created',
      });
    });

    it('recovers cross-source reused and relisted URL intents globally', async () => {
      if (!primary) throw new Error('Missing primary session.');
      const crawlId = randomUUID();
      const opportunityId = randomUUID();
      const canonicalUrl = 'https://global.example/jobs/shared-role';
      await primary.query(
        'INSERT INTO source_crawls (id, source_id, started_at) VALUES (?, ?, CURRENT_TIMESTAMP)',
        [crawlId, 'source-b'],
      );
      await primary.query(
        `INSERT INTO opportunities (id, source_id, canonical_url)
         VALUES (?, 'source-a', ?)`,
        [opportunityId, canonicalUrl],
      );
      for (const intent of ['reused', 'relisted'] as const) {
        await createSourceCrawlAttempt(transactionalSession(primary), {
          attemptKey: `cross-source-${intent}`,
          canonicalUrl,
          sourceCrawlId: crawlId,
        });
        await recordSourceCrawlAttemptPersistenceIntent(
          transactionalSession(primary),
          {
            attemptKey: `cross-source-${intent}`,
            intent,
            opportunityId,
            sourceCrawlId: crawlId,
          },
        );
      }

      await expect(
        failSourceCrawl(
          manualCrawl(crawlId),
          'process lost after foreign-source URL reuse',
          transactionalSession(primary),
        ),
      ).resolves.toBe(true);
      const items = await primary.query(
        `SELECT attempt_key AS "attemptKey", outcome,
                opportunity_id AS "opportunityId"
         FROM source_crawl_items WHERE source_crawl_id = ?
         ORDER BY attempt_key`,
        [crawlId],
      );
      expect(items.rows).toEqual([
        {
          attemptKey: 'cross-source-relisted',
          opportunityId,
          outcome: 'relisted',
        },
        {
          attemptKey: 'cross-source-reused',
          opportunityId,
          outcome: 'reused',
        },
      ]);
    });

    it('recovers a skipped intent when provider JSON collides with the recovery envelope', async () => {
      if (!primary) throw new Error('Missing primary session.');
      const crawlId = randomUUID();
      await primary.query(
        'INSERT INTO source_crawls (id, source_id, started_at) VALUES (?, ?, CURRENT_TIMESTAMP)',
        [crawlId, 'source-malformed-raw'],
      );
      await createSourceCrawlAttempt(transactionalSession(primary), {
        attemptKey: 'malformed-raw-skip',
        rawJson: JSON.stringify({ recoveryIdentities: [] }),
        sourceCrawlId: crawlId,
      });
      await recordSourceCrawlAttemptTerminalIntent(
        transactionalSession(primary),
        {
          attemptKey: 'malformed-raw-skip',
          outcome: 'skipped',
          sourceCrawlId: crawlId,
          status: 'skipped_not_relevant',
        },
      );

      await expect(
        failSourceCrawl(
          manualCrawl(crawlId),
          'process lost after skipped intent',
          transactionalSession(primary),
        ),
      ).resolves.toBe(true);
      const state = await primary.query(
        `SELECT outcome, status FROM source_crawl_items
         WHERE source_crawl_id = ? AND attempt_key = 'malformed-raw-skip'`,
        [crawlId],
      );
      expect(state.rows[0]).toEqual({
        outcome: 'skipped',
        status: 'skipped_not_relevant',
      });
    });

    it('rolls back terminalization when aggregate reconciliation fails', async () => {
      if (!primary) throw new Error('Missing primary session.');
      const crawlId = randomUUID();
      await primary.query('INSERT INTO source_crawls (id) VALUES (?)', [
        crawlId,
      ]);
      await createSourceCrawlAttempt(transactionalSession(primary), {
        attemptKey: 'rollback',
        sourceCrawlId: crawlId,
      });
      await primary.query(
        `ALTER TABLE source_crawls DROP COLUMN failed_persistence_count`,
      );

      await expect(
        failSourceCrawl(
          manualCrawl(crawlId),
          'forced reconciliation failure',
          transactionalSession(primary),
        ),
      ).rejects.toMatchObject({ code: 'DATABASE_ERROR' });
      const crawl = await primary.query(
        'SELECT status, finished_at AS "finishedAt" FROM source_crawls WHERE id = ?',
        [crawlId],
      );
      const attempt = await primary.query(
        'SELECT outcome FROM source_crawl_items WHERE source_crawl_id = ?',
        [crawlId],
      );
      expect(crawl.rows[0]).toEqual({ finishedAt: null, status: 'running' });
      expect(attempt.rows[0]?.outcome).toBe('pending');
    });

    it('executes the production multi-key lock path for URL and external-id aliases', async () => {
      if (!primary || !concurrent) throw new Error('Missing sessions.');
      const canonicalDetail = {
        canonicalUrl: 'https://example.com/jobs/canonical',
        descriptionRaw: 'Build systems.',
        message: '',
        provider: 'generic' as const,
        status: 'resolved' as const,
        title: 'Engineer',
      };
      const firstKeys = opportunityIdentityLockKeys(
        { postingUrl: 'https://alias-a.example/jobs/1', title: 'Engineer' },
        'source-1',
        canonicalDetail,
      );
      const secondKeys = opportunityIdentityLockKeys(
        { postingUrl: 'https://alias-b.example/jobs/2', title: 'Engineer' },
        'source-1',
        canonicalDetail,
      );
      const shared = firstKeys.find((key) => secondKeys.includes(key));
      expect(firstKeys).toEqual([...firstKeys].sort());
      expect(secondKeys).toEqual([...secondKeys].sort());
      expect(shared).toBe('url:https://example.com/jobs/canonical');
      expect(firstKeys.indexOf(shared ?? '')).toBeGreaterThan(0);
      expect(secondKeys.indexOf(shared ?? '')).toBeGreaterThan(0);

      const assertContends = async (left: string[], right: string[]) => {
        let firstLocked: (() => void) | undefined;
        const locked = new Promise<void>((resolve) => {
          firstLocked = resolve;
        });
        let releaseFirst: (() => void) | undefined;
        const released = new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
        const first = withOpportunityIdentityKeyLocks(
          primary as DbSession,
          left,
          async () => {
            firstLocked?.();
            await released;
          },
          { releaseSession: false, statementTimeoutMs: 100 },
        );
        await locked;
        await expect(
          withOpportunityIdentityKeyLocks(
            concurrent as DbSession,
            right,
            async () => undefined,
            { releaseSession: false, statementTimeoutMs: 100 },
          ),
        ).rejects.toMatchObject({ code: 'DATABASE_ERROR' });
        releaseFirst?.();
        await first;
      };

      await assertContends(firstKeys, secondKeys);

      const externalFirst = opportunityIdentityLockKeys(
        {
          externalId: 'shared-external-id',
          postingUrl: 'https://external-a.example/jobs/1',
          title: 'Engineer',
        },
        'source-1',
        {
          ...canonicalDetail,
          canonicalUrl: 'https://external-a.example/final',
        },
      );
      const externalSecond = opportunityIdentityLockKeys(
        {
          externalId: 'shared-external-id',
          postingUrl: 'https://external-b.example/jobs/2',
          title: 'Engineer',
        },
        'source-1',
        {
          ...canonicalDetail,
          canonicalUrl: 'https://external-b.example/final',
        },
      );
      expect(
        externalFirst.filter((key) => externalSecond.includes(key)),
      ).toEqual(['external:source-1:shared-external-id']);
      await assertContends(externalFirst, externalSecond);
    });

    describe('fewer accounting round trips per posting', () => {
      const resolved = {
        canonicalUrl: 'https://provider.example/final/77',
        companyName: 'Example Works',
        externalId: 'final-77',
        postingUrl: 'https://alias.example/discovered/77',
        rawJson: JSON.stringify({
          provider: { id: 77 },
          recoveryIdentities: { finalUrl: 'https://provider.example/final/77' },
        }),
        title: 'Platform Engineer',
      };
      const listed = {
        canonicalUrl: 'https://alias.example/listed/77',
        companyName: 'Example Works',
        externalId: '',
        postingUrl: 'https://alias.example/discovered/77',
        rawJson: JSON.stringify({ provider: { id: 77 } }),
        title: 'Platform Engineer',
      };
      const terminalMetadata = {
        canonicalUrl: resolved.canonicalUrl,
        companyName: resolved.companyName,
        externalId: resolved.externalId,
        postingUrl: resolved.postingUrl,
        rawJson: JSON.stringify({ provider: { id: 77 } }),
        title: resolved.title,
      };

      async function newCrawl(sourceId: string) {
        if (!primary) throw new Error('Missing primary session.');
        const crawlId = randomUUID();
        await primary.query(
          'INSERT INTO source_crawls (id, source_id, started_at) VALUES (?, ?, CURRENT_TIMESTAMP)',
          [crawlId, sourceId],
        );
        return crawlId;
      }

      /** Everything an attempt row holds except its ids and timestamps. */
      async function attemptRows(crawlId: string) {
        if (!primary) throw new Error('Missing primary session.');
        const result = await primary.query(
          `SELECT attempt_key, outcome, terminal_at IS NOT NULL AS terminal,
                  opportunity_id, duplicate_of_source_crawl_item_id,
                  external_id, posting_url, canonical_url, title, company_name,
                  status, content_fingerprint, content_version,
                  intelligence_enqueue_status, intelligence_job_id, reason,
                  raw_json, context
           FROM source_crawl_items WHERE source_crawl_id = ?
           ORDER BY attempt_key`,
          [crawlId],
        );
        return result.rows;
      }

      async function counters(crawlId: string) {
        if (!primary) throw new Error('Missing primary session.');
        const result = await primary.query(
          `SELECT status, result_count, new_opportunity_count, duplicate_count,
                  skipped_count, attempt_count, terminal_count, pending_count,
                  reused_count, relisted_count, failed_persistence_count
           FROM source_crawls WHERE id = ?`,
          [crawlId],
        );
        return result.rows[0];
      }

      async function insertOpportunity(sourceId: string, id = randomUUID()) {
        if (!primary) throw new Error('Missing primary session.');
        await primary.query(
          `INSERT INTO opportunities (id, source_id, canonical_url)
           VALUES (?, ?, ?)`,
          [id, sourceId, resolved.canonicalUrl],
        );
        return id;
      }

      it('ends a reused posting with the same row and counters as the separate prepare and intent writes', async () => {
        if (!primary) throw new Error('Missing primary session.');
        const database = transactionalSession(primary);
        const run = async (merged: boolean) => {
          const sourceId = `source-reused-${merged ? 'merged' : 'separate'}`;
          const crawlId = await newCrawl(sourceId);
          const opportunityId = await insertOpportunity(sourceId);
          await createSourceCrawlAttempt(database, {
            ...listed,
            attemptKey: '1',
            sourceCrawlId: crawlId,
          });
          if (!merged) {
            await prepareSourceCrawlAttempt(database, {
              ...resolved,
              attemptKey: '1',
              sourceCrawlId: crawlId,
            });
          }
          await recordSourceCrawlAttemptPersistenceIntent(database, {
            attemptKey: '1',
            intent: 'reused',
            opportunityId,
            prepared: merged ? resolved : undefined,
            sourceCrawlId: crawlId,
          });
          const beforeTerminal = await attemptRows(crawlId);
          await finalizeSourceCrawlAttempt(
            database,
            {
              ...terminalMetadata,
              attemptKey: '1',
              contentFingerprint: 'fingerprint-77',
              contentVersion: 3,
              opportunityId,
              outcome: 'reused',
              sourceCrawlId: crawlId,
              status: 'duplicate',
            },
            merged ? { recount: false } : undefined,
          );
          await recordSourceCrawlAttemptIntelligence(primary as never, {
            id: (
              await primary?.query(
                'SELECT CAST(id AS TEXT) AS id FROM source_crawl_items WHERE source_crawl_id = ?',
                [crawlId],
              )
            )?.rows[0].id as string,
            intelligenceEnqueueStatus: 'unchanged',
          });
          await reconcileSourceCrawlAccounting(database, crawlId, {
            requireTerminal: true,
          });
          const normalize = (rows: Record<string, unknown>[]) =>
            rows.map((row) => ({
              ...row,
              opportunity_id: row.opportunity_id ? 'opportunity' : null,
              status: String(row.status).replace(opportunityId, 'opportunity'),
            }));
          return {
            beforeTerminal: normalize(beforeTerminal),
            counters: await counters(crawlId),
            rows: normalize(await attemptRows(crawlId)),
          };
        };

        const separate = await run(false);
        const merged = await run(true);

        // The row recovery would see between the intent and the Opportunity
        // write, the final row, and the crawl's counters are all the same.
        expect(merged.beforeTerminal).toEqual(separate.beforeTerminal);
        expect(merged.rows).toEqual(separate.rows);
        expect(merged.counters).toEqual(separate.counters);
        expect(merged.rows[0]).toMatchObject({
          canonical_url: resolved.canonicalUrl,
          intelligence_enqueue_status: 'unchanged',
          outcome: 'reused',
          terminal: true,
        });
        expect(merged.counters).toMatchObject({
          attempt_count: 1,
          pending_count: 0,
          reused_count: 1,
          terminal_count: 1,
        });
      });

      it('ends a created posting with the same row and counters without the separate prepare write', async () => {
        if (!primary) throw new Error('Missing primary session.');
        const database = transactionalSession(primary);
        const run = async (prepare: boolean) => {
          const sourceId = `source-created-${prepare ? 'prepared' : 'direct'}`;
          const crawlId = await newCrawl(sourceId);
          const opportunityId = randomUUID();
          await createSourceCrawlAttempt(database, {
            ...listed,
            attemptKey: '1',
            sourceCrawlId: crawlId,
          });
          if (prepare) {
            await prepareSourceCrawlAttempt(database, {
              ...resolved,
              attemptKey: '1',
              sourceCrawlId: crawlId,
            });
          }
          await persistCreatedSourceCrawlAttempt(
            database,
            {
              ...terminalMetadata,
              attemptKey: '1',
              contentFingerprint: 'fingerprint-77',
              contentVersion: 1,
              opportunityId,
              sourceCrawlId: crawlId,
              status: 'created_opportunity',
            },
            async (transaction) => {
              await transaction.query(
                `INSERT INTO opportunities (id, source_id, canonical_url)
                 VALUES (?, ?, ?)`,
                [opportunityId, sourceId, resolved.canonicalUrl],
              );
              return opportunityId;
            },
          );
          return {
            counters: await counters(crawlId),
            rows: (await attemptRows(crawlId)).map((row) => ({
              ...row,
              opportunity_id: row.opportunity_id ? 'opportunity' : null,
            })),
          };
        };

        const prepared = await run(true);
        const direct = await run(false);

        expect(direct.rows).toEqual(prepared.rows);
        expect(direct.counters).toEqual(prepared.counters);
        expect(direct.rows[0]).toMatchObject({
          canonical_url: resolved.canonicalUrl,
          outcome: 'created',
        });
      });

      it('recovers a reused posting through an identity only its resolved detail carries', async () => {
        if (!primary) throw new Error('Missing primary session.');
        const database = transactionalSession(primary);
        const sourceId = 'source-merged-loss';
        const crawlId = await newCrawl(sourceId);
        const opportunityId = await insertOpportunity(sourceId);
        await createSourceCrawlAttempt(database, {
          ...listed,
          attemptKey: '1',
          sourceCrawlId: crawlId,
        });
        await recordSourceCrawlAttemptPersistenceIntent(database, {
          attemptKey: '1',
          intent: 'reused',
          opportunityId,
          prepared: resolved,
          sourceCrawlId: crawlId,
        });

        // The process is lost after the Opportunity write, before finalize.
        await expect(
          failSourceCrawl(manualCrawl(crawlId), 'worker lost', database),
        ).resolves.toBe(true);

        expect((await attemptRows(crawlId))[0]).toMatchObject({
          canonical_url: resolved.canonicalUrl,
          opportunity_id: opportunityId,
          outcome: 'reused',
          terminal: true,
        });
        expect(await counters(crawlId)).toMatchObject({
          attempt_count: 1,
          pending_count: 0,
          reused_count: 1,
          terminal_count: 1,
        });
      });

      it('credits nothing when the process is lost before the intent, with or without the separate prepare write', async () => {
        if (!primary) throw new Error('Missing primary session.');
        const database = transactionalSession(primary);
        const run = async (prepare: boolean) => {
          const sourceId = `source-no-intent-${prepare ? 'prepared' : 'direct'}`;
          const crawlId = await newCrawl(sourceId);
          // An earlier crawl stored this posting; this crawl never reached it.
          await insertOpportunity(sourceId);
          await createSourceCrawlAttempt(database, {
            ...listed,
            attemptKey: '1',
            sourceCrawlId: crawlId,
          });
          if (prepare) {
            await prepareSourceCrawlAttempt(database, {
              ...resolved,
              attemptKey: '1',
              sourceCrawlId: crawlId,
            });
          }
          await expect(
            failSourceCrawl(manualCrawl(crawlId), 'worker lost', database),
          ).resolves.toBe(true);
          const [row] = await attemptRows(crawlId);
          return { counters: await counters(crawlId), row };
        };

        const prepared = await run(true);
        const direct = await run(false);

        for (const result of [prepared, direct]) {
          expect(result.row).toMatchObject({
            opportunity_id: null,
            outcome: 'failed_persistence',
            terminal: true,
          });
        }
        expect(direct.counters).toEqual(prepared.counters);
        // The one difference: the failed row keeps the identities the listing
        // gave, not the resolved ones the separate write would have stored.
        expect(prepared.row.canonical_url).toBe(resolved.canonicalUrl);
        expect(direct.row.canonical_url).toBe(listed.canonicalUrl);
        const {
          canonical_url: _a,
          external_id: _b,
          raw_json: _c,
          ...rest
        } = direct.row;
        expect(prepared.row).toMatchObject(rest);
      });

      it('replaces a decision left by an attempt that died, as the separate prepare write did', async () => {
        if (!primary) throw new Error('Missing primary session.');
        const database = transactionalSession(primary);
        const run = async (kind: 'separate' | 'merged' | 'created') => {
          const sourceId = `source-reentry-${kind}`;
          const crawlId = await newCrawl(sourceId);
          const opportunityId =
            kind === 'created'
              ? randomUUID()
              : await insertOpportunity(sourceId);
          await createSourceCrawlAttempt(database, {
            ...listed,
            attemptKey: '1',
            sourceCrawlId: crawlId,
          });
          // An earlier attempt of the same crawl decided "duplicate" and died
          // before its terminal write.
          await recordSourceCrawlAttemptTerminalIntent(database, {
            attemptKey: '1',
            outcome: 'duplicate',
            sourceCrawlId: crawlId,
            status: 'duplicate',
          });
          // The posting is processed again.
          if (kind === 'separate') {
            await prepareSourceCrawlAttempt(database, {
              ...resolved,
              attemptKey: '1',
              sourceCrawlId: crawlId,
            });
          }
          if (kind === 'created') {
            await persistCreatedSourceCrawlAttempt(
              database,
              {
                ...terminalMetadata,
                attemptKey: '1',
                opportunityId,
                prepared: resolved,
                sourceCrawlId: crawlId,
                status: 'created_opportunity',
              },
              async (transaction) => {
                await transaction.query(
                  `INSERT INTO opportunities (id, source_id, canonical_url)
                   VALUES (?, ?, ?)`,
                  [opportunityId, sourceId, resolved.canonicalUrl],
                );
                return opportunityId;
              },
            );
          } else {
            await recordSourceCrawlAttemptPersistenceIntent(database, {
              attemptKey: '1',
              intent: 'reused',
              opportunityId,
              prepared: kind === 'merged' ? resolved : undefined,
              sourceCrawlId: crawlId,
            });
          }
          const [row] = await attemptRows(crawlId);
          return {
            ...row,
            opportunity_id: row.opportunity_id ? 'opportunity' : null,
            status: String(row.status).replace(opportunityId, 'opportunity'),
          };
        };

        const separate = await run('separate');
        const merged = await run('merged');
        expect(merged).toEqual(separate);
        expect(merged).toMatchObject({
          outcome: 'pending',
          status: 'pending_reused:opportunity',
        });
        expect(await run('created')).toMatchObject({
          opportunity_id: 'opportunity',
          outcome: 'created',
        });

        // Without the prepared identities the intent still refuses to replace
        // another decision.
        const crawlId = await newCrawl('source-reentry-guarded');
        await createSourceCrawlAttempt(database, {
          attemptKey: '1',
          sourceCrawlId: crawlId,
        });
        await recordSourceCrawlAttemptTerminalIntent(database, {
          attemptKey: '1',
          outcome: 'duplicate',
          sourceCrawlId: crawlId,
          status: 'duplicate',
        });
        await expect(
          recordSourceCrawlAttemptPersistenceIntent(database, {
            attemptKey: '1',
            intent: 'reused',
            opportunityId: randomUUID(),
            sourceCrawlId: crawlId,
          }),
        ).rejects.toThrow(/cannot record persistence intent/);
      });

      it('leaves the counters alone when told not to recount, and every ending rebuilds them from the rows', async () => {
        if (!primary) throw new Error('Missing primary session.');
        const database = transactionalSession(primary);
        const skip = async (crawlId: string, attemptKey: string) => {
          await createSourceCrawlAttempt(database, {
            attemptKey,
            sourceCrawlId: crawlId,
          });
          await recordSourceCrawlAttemptTerminalIntent(database, {
            attemptKey,
            outcome: 'skipped',
            sourceCrawlId: crawlId,
            status: 'filtered',
          });
          await finalizeSourceCrawlAttempt(
            database,
            {
              attemptKey,
              outcome: 'skipped',
              sourceCrawlId: crawlId,
              status: 'filtered',
            },
            { recount: false },
          );
        };

        const finished = await newCrawl('source-recount-finished');
        await skip(finished, '1');
        await skip(finished, '2');
        // The outcomes are terminal although the crawl row still shows none.
        expect((await attemptRows(finished)).map((row) => row.outcome)).toEqual(
          ['skipped', 'skipped'],
        );
        expect(await counters(finished)).toMatchObject({
          attempt_count: 0,
          skipped_count: null,
          terminal_count: 0,
        });
        await expect(
          reconcileSourceCrawlAccounting(database, finished, {
            requireTerminal: true,
          }),
        ).resolves.toMatchObject({
          attemptCount: 2,
          pendingCount: 0,
          skippedCount: 2,
          terminalCount: 2,
        });
        expect(await counters(finished)).toMatchObject({
          attempt_count: 2,
          pending_count: 0,
          skipped_count: 2,
          terminal_count: 2,
        });

        const failed = await newCrawl('source-recount-failed');
        await skip(failed, '1');
        await createSourceCrawlAttempt(database, {
          attemptKey: '2',
          sourceCrawlId: failed,
        });
        await expect(
          failSourceCrawl(manualCrawl(failed), 'cut off', database),
        ).resolves.toBe(true);
        expect(await counters(failed)).toMatchObject({
          attempt_count: 2,
          failed_persistence_count: 1,
          pending_count: 0,
          skipped_count: 1,
          terminal_count: 2,
        });

        // A default finalize still recounts in its own transaction.
        const live = await newCrawl('source-recount-live');
        await createSourceCrawlAttempt(database, {
          attemptKey: '1',
          sourceCrawlId: live,
        });
        await finalizeSourceCrawlAttempt(database, {
          attemptKey: '1',
          outcome: 'skipped',
          sourceCrawlId: live,
          status: 'filtered',
        });
        expect(await counters(live)).toMatchObject({
          attempt_count: 1,
          skipped_count: 1,
          terminal_count: 1,
        });
      });

      it('writes only the two follow-up columns of an attempt', async () => {
        if (!primary) throw new Error('Missing primary session.');
        const database = transactionalSession(primary);
        const crawlId = await newCrawl('source-follow-up');
        const attempt = await createSourceCrawlAttempt(database, {
          ...listed,
          attemptKey: '1',
          sourceCrawlId: crawlId,
        });
        const [before] = await attemptRows(crawlId);

        await recordSourceCrawlAttemptIntelligence(primary as never, {
          id: attempt.id,
          intelligenceEnqueueStatus: 'enqueued',
          intelligenceJobId: 'job-1',
        });

        expect((await attemptRows(crawlId))[0]).toEqual({
          ...before,
          intelligence_enqueue_status: 'enqueued',
          intelligence_job_id: 'job-1',
        });
        await expect(
          recordSourceCrawlAttemptIntelligence(primary as never, {
            id: randomUUID(),
            intelligenceEnqueueStatus: 'enqueued',
          }),
        ).rejects.toThrow(/does not exist/);
      });
    });
  },
);
