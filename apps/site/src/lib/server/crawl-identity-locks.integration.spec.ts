import { randomUUID } from 'node:crypto';
import { resolveDatabase } from '@happyvertical/smrt-core';
import { afterAll, describe, expect, it } from 'vitest';
import { getDbConfig } from './db.js';
import {
  crawlOpportunitySource,
  createCrawlIdentityLocks,
} from './opportunity-source-crawler.js';
import { getCollection } from './smrt.js';
import { createSourceCrawlTimer } from './source-crawl-timing.js';

// Opt-in: the per-crawl identity lock session against a migrated disposable
// PostgreSQL database named by DATABASE_URL. Advisory locks and backends are
// read from the server, so what is asserted is what PostgreSQL holds.
// It counts every advisory lock and lock session in the database, so run it
// on its own (`test:crawl-identity-locks:db`), not beside another crawl suite.
const runPostgresCoverage = process.env.SOURCE_CRAWL_ACCOUNTING_DB === '1';

const run = randomUUID().replaceAll('-', '').slice(0, 12);
const board = `lockcrawl${run}`;
const boardUrl = `https://boards.greenhouse.io/${board}`;

type Session = {
  isActive?: () => boolean;
  query: (
    sql: string,
    parameters?: unknown[],
  ) => Promise<{ rows: Record<string, unknown>[] }>;
  release: () => Promise<void>;
};

async function database() {
  const resolved = await resolveDatabase(getDbConfig());
  if (typeof resolved.acquireSession !== 'function') {
    throw new Error('This suite needs PostgreSQL pinned sessions.');
  }
  return resolved as typeof resolved & {
    acquireSession: () => Promise<Session>;
  };
}

/** Backends of this database that hold a granted advisory lock right now. */
async function advisoryLockHolders(): Promise<number[]> {
  const db = await database();
  const result = await db.query(
    `SELECT DISTINCT l.pid::integer AS pid
     FROM pg_locks l
     JOIN pg_database d ON d.oid = l.database
     WHERE l.locktype = 'advisory' AND l.granted
       AND d.datname = current_database()
     ORDER BY 1`,
  );
  return result.rows.map((row: Record<string, unknown>) => Number(row.pid));
}

/**
 * Backends whose last statement was the one a lock session ends each posting
 * with: an open lock session that is idle between postings.
 */
async function lockSessionBackends(): Promise<number> {
  const db = await database();
  const result = await db.query(
    `SELECT count(*)::integer AS backends
     FROM pg_stat_activity
     WHERE datname = current_database() AND pid <> pg_backend_pid()
       AND query LIKE '%set_config(''statement_timeout''%'`,
  );
  return Number(result.rows[0]?.backends ?? 0);
}

async function backendExists(pid: number): Promise<boolean> {
  const db = await database();
  const result = await db.query(
    'SELECT 1 AS present FROM pg_stat_activity WHERE pid = ?',
    [pid],
  );
  return result.rows.length > 0;
}

async function eventually(check: () => Promise<boolean>): Promise<boolean> {
  for (let attempt = 0; attempt < 250; attempt += 1) {
    if (await check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return false;
}

/** Whether another session could take this identity lock right now. */
async function lockIsFree(key: string): Promise<boolean> {
  const db = await database();
  const other = await db.acquireSession();
  try {
    const result = await other.query(
      'SELECT pg_try_advisory_lock(hashtextextended(?, 0)) AS taken',
      [key],
    );
    return result.rows[0]?.taken === true;
  } finally {
    // Releasing the session drops the lock it may have taken.
    await other.release();
  }
}

function job(id: number) {
  return {
    absolute_url: `${boardUrl}/jobs/${id}`,
    content: `<p>Run platform systems, role ${id}.</p>`,
    id,
    location: { name: 'Remote' },
    title: `Systems Engineer ${id}`,
  };
}

function boardFetch(
  jobs: ReturnType<typeof job>[],
  onPostingPage?: () => Promise<void>,
) {
  return async (input: string | URL) => {
    const url = String(input);
    if (url.includes('boards-api.greenhouse.io')) {
      const single = jobs.find((entry) => url.includes(`/jobs/${entry.id}`));
      return new Response(JSON.stringify(single ?? { jobs }), {
        headers: { 'content-type': 'application/json' },
        status: 200,
      });
    }
    if (url.startsWith(`${boardUrl}/jobs/`)) {
      await onPostingPage?.();
      return new Response(
        '<a href="https://lockcrawl.example/">Lock Crawl Example</a>',
        { headers: { 'content-type': 'text/html' }, status: 200 },
      );
    }
    return new Response('not found', { status: 404 });
  };
}

describe.runIf(runPostgresCoverage)(
  'the identity lock session of one crawl',
  () => {
    const sourceIds: string[] = [];

    afterAll(async () => {
      const db = await database();
      for (const sourceId of sourceIds) {
        await db.query(
          `DELETE FROM source_crawl_items WHERE source_crawl_id IN (
             SELECT CAST(id AS TEXT) FROM source_crawls WHERE source_id = ?)`,
          [sourceId],
        );
        await db.query('DELETE FROM source_crawls WHERE source_id = ?', [
          sourceId,
        ]);
        await db.query('DELETE FROM opportunities WHERE source_id = ?', [
          sourceId,
        ]);
      }
      await db.query('DELETE FROM sources WHERE url LIKE ?', [`%${board}%`]);
    });

    const newSource = async (suffix: string) => {
      const sources = await getCollection('Source');
      const source = (await sources.create({
        isActive: true,
        name: `Lock crawl board ${suffix}`,
        provider: 'greenhouse',
        sourceRole: 'root',
        type: 'job_board',
        url: boardUrl,
      })) as unknown as { id: string; save: () => Promise<void> };
      await source.save();
      sourceIds.push(String(source.id));
      return source;
    };

    it('takes every posting’s locks on one connection and leaves none held between postings', async () => {
      const db = await database();
      const timer = createSourceCrawlTimer();
      const locks = createCrawlIdentityLocks({
        acquire: async () => await db.acquireSession(),
        timer,
      });
      const holders = new Set<number>();
      try {
        expect(await advisoryLockHolders()).toEqual([]);
        for (let posting = 1; posting <= 5; posting += 1) {
          const keys = [
            `url:https://lock.example/${run}/${posting}`,
            `external:${run}:${posting}`,
          ];
          await locks.run(keys, async () => {
            const held = await advisoryLockHolders();
            expect(held).toHaveLength(1);
            holders.add(held[0]);
            // Held: nobody else can take either identity.
            expect(await lockIsFree(keys[0])).toBe(false);
            expect(await lockIsFree(keys[1])).toBe(false);
          });
          // Released: nothing is held, and another session takes it at once.
          expect(await advisoryLockHolders()).toEqual([]);
          expect(await lockIsFree(keys[0])).toBe(true);
          expect(await lockIsFree(keys[1])).toBe(true);
        }
        expect(holders.size).toBe(1);
        expect(timer.snapshot().counts).toMatchObject({
          lockSessionsOpened: 1,
          lockSessionsReplaced: 0,
        });
        const [pid] = [...holders];
        expect(await backendExists(pid)).toBe(true);
        await locks.close();
        expect(await eventually(async () => !(await backendExists(pid)))).toBe(
          true,
        );
      } finally {
        await locks.close();
      }
    });

    it('keeps the session when the work fails, and still releases that posting’s locks', async () => {
      const db = await database();
      const locks = createCrawlIdentityLocks({
        acquire: async () => await db.acquireSession(),
      });
      const key = `url:https://lock.example/${run}/work-fails`;
      const pids: number[] = [];
      try {
        await expect(
          locks.run([key], async () => {
            pids.push(...(await advisoryLockHolders()));
            throw new Error('the posting failed');
          }),
        ).rejects.toThrow('the posting failed');
        expect(await advisoryLockHolders()).toEqual([]);
        expect(await lockIsFree(key)).toBe(true);
        await locks.run([key], async () => {
          pids.push(...(await advisoryLockHolders()));
        });
        expect(pids).toHaveLength(2);
        expect(pids[1]).toBe(pids[0]);
      } finally {
        await locks.close();
      }
    });

    it('replaces the session when a release fails, and the failed session’s locks go with its connection', async () => {
      const db = await database();
      const timer = createSourceCrawlTimer();
      let failNextUnlock = true;
      const locks = createCrawlIdentityLocks({
        acquire: async () => {
          const session = await db.acquireSession();
          return {
            ...session,
            query: async (sql: string, parameters?: unknown[]) => {
              if (failNextUnlock && sql.includes('pg_advisory_unlock(')) {
                failNextUnlock = false;
                throw new Error('the unlock was not acknowledged');
              }
              return parameters
                ? await session.query(sql, parameters)
                : await session.query(sql);
            },
          };
        },
        timer,
      });
      const key = `url:https://lock.example/${run}/release-fails`;
      const pids: number[] = [];
      try {
        // The posting's own work succeeded, so its result stands.
        await expect(
          locks.run([key], async () => {
            pids.push(...(await advisoryLockHolders()));
            return 'done';
          }),
        ).resolves.toBe('done');
        // The lock was never unlocked by statement. Destroying the connection
        // released it.
        expect(
          await eventually(async () => !(await backendExists(pids[0]))),
        ).toBe(true);
        expect(await advisoryLockHolders()).toEqual([]);
        expect(await lockIsFree(key)).toBe(true);

        await locks.run([key], async () => {
          pids.push(...(await advisoryLockHolders()));
        });
        expect(pids).toHaveLength(2);
        expect(pids[1]).not.toBe(pids[0]);
        expect(await advisoryLockHolders()).toEqual([]);
        expect(timer.snapshot().counts).toEqual(
          expect.objectContaining({
            lockSessionsOpened: 2,
            lockSessionsReplaced: 1,
          }),
        );
      } finally {
        await locks.close();
      }
    });

    it('falls back to one session per posting when no slot is free', async () => {
      const db = await database();
      const first = createCrawlIdentityLocks({
        acquire: async () => await db.acquireSession(),
        capacity: 1,
      });
      const timer = createSourceCrawlTimer();
      const second = createCrawlIdentityLocks({
        acquire: async () => await db.acquireSession(),
        capacity: 1,
        timer,
      });
      const pids: number[] = [];
      try {
        await first.run(
          [`url:https://lock.example/${run}/slot`],
          async () => {},
        );
        for (const posting of [1, 2]) {
          await second.run(
            [`url:https://lock.example/${run}/fallback/${posting}`],
            async () => {
              pids.push(...(await advisoryLockHolders()));
            },
          );
          expect(await advisoryLockHolders()).toEqual([]);
        }
        expect(pids).toHaveLength(2);
        expect(pids[1]).not.toBe(pids[0]);
        expect(timer.snapshot().counts).toMatchObject({
          lockSessionsOpened: 2,
          lockSessionsReplaced: 0,
        });
      } finally {
        await second.close();
        await first.close();
      }
    });

    it('opens one lock connection for a whole crawl and holds nothing once it ends', async () => {
      const source = await newSource('whole');
      const jobs = [1, 2, 3, 4, 5].map((id) => job(id));
      const holders = new Set<number>();
      let openDuringCrawl = -1;
      const created = await crawlOpportunitySource(source as never, {
        fetchImpl: boardFetch(jobs) as never,
        intelligenceEnqueueCap: 0,
        reconcileSourceBoard: (async () => {
          for (const pid of await advisoryLockHolders()) holders.add(pid);
          openDuringCrawl = await lockSessionBackends();
        }) as never,
      });
      expect(created).toMatchObject({ candidates: 5, created: 5, errors: [] });
      expect(created.timing?.counts).toMatchObject({
        lockSessionsOpened: 1,
        lockSessionsReplaced: 0,
      });
      // Between the last posting and the end of the crawl nothing is locked.
      expect([...holders]).toEqual([]);
      // The lock connection is still the crawl's own at that point.
      expect(openDuringCrawl).toBe(1);

      const reused = await crawlOpportunitySource(source as never, {
        fetchImpl: boardFetch(jobs) as never,
        intelligenceEnqueueCap: 0,
        reconcileSourceBoard: (async () => undefined) as never,
      });
      expect(reused).toMatchObject({ candidates: 5, errors: [], reused: 5 });
      expect(reused.timing?.counts).toMatchObject({
        lockSessionsOpened: 1,
        lockSessionsReplaced: 0,
      });
      expect(await advisoryLockHolders()).toEqual([]);
    });

    it('drops the lock connection when the crawl is aborted', async () => {
      // No lock session of an earlier case may still be going away.
      expect(
        await eventually(async () => (await lockSessionBackends()) === 0),
      ).toBe(true);
      const source = await newSource('aborted');
      const jobs = [11, 12, 13, 14, 15, 16].map((id) => job(id));
      const controller = new AbortController();
      const timer = createSourceCrawlTimer();
      const db = await database();
      let lockBackend = 0;
      let probing = false;
      await expect(
        crawlOpportunitySource(source as never, {
          // The crawl reads this clock between postings, when its lock
          // session is open and idle. Find that backend, then abort.
          accountingRecountClock: () => {
            if (!probing && !lockBackend) {
              probing = true;
              void db
                .query(
                  `SELECT pid::integer AS pid FROM pg_stat_activity
                   WHERE datname = current_database()
                     AND pid <> pg_backend_pid()
                     AND query LIKE '%set_config(''statement_timeout''%'
                   ORDER BY backend_start DESC LIMIT 1`,
                )
                .then((result: { rows: Record<string, unknown>[] }) => {
                  lockBackend = Number(result.rows[0]?.pid ?? 0);
                  if (lockBackend) {
                    controller.abort(new Error('the crawl ran out of time'));
                  }
                })
                .catch(() => undefined)
                .finally(() => {
                  probing = false;
                });
            }
            return 0;
          },
          fetchImpl: boardFetch(jobs) as never,
          intelligenceEnqueueCap: 0,
          reconcileSourceBoard: (async () => undefined) as never,
          signal: controller.signal,
          timing: timer,
        }),
      ).rejects.toThrow('the crawl ran out of time');
      expect(timer.snapshot().counts).toMatchObject({
        lockSessionsOpened: 1,
        lockSessionsReplaced: 0,
      });
      expect(lockBackend).toBeGreaterThan(0);
      // The backend itself is gone, not merely unlocked.
      expect(
        await eventually(async () => !(await backendExists(lockBackend))),
      ).toBe(true);
      expect(await advisoryLockHolders()).toEqual([]);
    });

    it('gives the connection back when a crawl stalls between postings, and reopens for the next', async () => {
      const db = await database();
      const timer = createSourceCrawlTimer();
      const locks = createCrawlIdentityLocks({
        acquire: async () => await db.acquireSession(),
        idleMs: 100,
        timer,
      });
      const pids: number[] = [];
      try {
        await locks.run(
          [`url:https://lock.example/${run}/stall/1`],
          async () => {
            pids.push(...(await advisoryLockHolders()));
          },
        );
        expect(await backendExists(pids[0])).toBe(true);
        // No posting for longer than the idle allowance, and no close().
        expect(
          await eventually(async () => !(await backendExists(pids[0]))),
        ).toBe(true);
        await locks.run(
          [`url:https://lock.example/${run}/stall/2`],
          async () => {
            pids.push(...(await advisoryLockHolders()));
          },
        );
        expect(pids[1]).not.toBe(pids[0]);
        expect(timer.snapshot().counts).toMatchObject({
          lockSessionsOpened: 2,
          lockSessionsReplaced: 0,
        });
      } finally {
        await locks.close();
      }
    });
  },
);
