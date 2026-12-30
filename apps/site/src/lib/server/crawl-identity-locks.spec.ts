import { describe, expect, it, vi } from 'vitest';
import {
  crawlLockSessionCapacity,
  createCrawlIdentityLocks,
} from './opportunity-source-crawler.js';
import { createSourceCrawlTimer } from './source-crawl-timing.js';

type Behaviour = {
  active?: () => boolean;
  /** Return a value to answer a statement, or throw to fail it. */
  answer?: (sql: string) => unknown;
};

function sessions(behaviour: Behaviour = {}) {
  const opened: Array<{ released: boolean; statements: string[] }> = [];
  const acquire = async () => {
    const record = { released: false, statements: [] as string[] };
    opened.push(record);
    return {
      isActive: () => !record.released && (behaviour.active?.() ?? true),
      query: async (sql: string, parameters?: unknown[]) => {
        record.statements.push(
          parameters ? `${sql} ${JSON.stringify(parameters)}` : sql,
        );
        const answered = behaviour.answer?.(sql);
        if (answered !== undefined) return answered;
        return { rows: [{ released: true }] };
      },
      release: async () => {
        record.released = true;
      },
    };
  };
  return { acquire, opened };
}

const LOCK = 'SELECT pg_advisory_lock(hashtextextended(?, 0))';
const UNLOCK = 'SELECT pg_advisory_unlock(hashtextextended(?, 0)) AS released';

describe('the identity lock session of one crawl', () => {
  it('opens one session for every posting and runs only the lock statements on it', async () => {
    const { acquire, opened } = sessions();
    const timer = createSourceCrawlTimer();
    const locks = createCrawlIdentityLocks({ acquire, timer });

    expect(await locks.run(['b', 'a', 'b'], async () => 'first')).toBe('first');
    expect(await locks.run(['c'], async () => 'second')).toBe('second');

    expect(opened).toHaveLength(1);
    expect(opened[0].released).toBe(false);
    expect(opened[0].statements).toEqual([
      `SELECT set_config('statement_timeout', ?, false) ["30000"]`,
      `${LOCK} ["a"]`,
      `${LOCK} ["b"]`,
      `${UNLOCK} ["b"]`,
      `${UNLOCK} ["a"]`,
      "SELECT set_config('statement_timeout', '0', false)",
      `SELECT set_config('statement_timeout', ?, false) ["30000"]`,
      `${LOCK} ["c"]`,
      `${UNLOCK} ["c"]`,
      "SELECT set_config('statement_timeout', '0', false)",
    ]);
    expect(timer.snapshot().counts).toMatchObject({
      lockSessionsOpened: 1,
      lockSessionsReplaced: 0,
    });

    await locks.close();
    await locks.close();
    expect(opened[0].released).toBe(true);
  });

  it('keeps the session when the work throws, after releasing its locks', async () => {
    const { acquire, opened } = sessions();
    const locks = createCrawlIdentityLocks({ acquire });

    await expect(
      locks.run(['a'], async () => {
        throw new Error('the posting failed');
      }),
    ).rejects.toThrow('the posting failed');
    await locks.run(['a'], async () => undefined);

    expect(opened).toHaveLength(1);
    expect(
      opened[0].statements.filter((sql) => sql.startsWith(UNLOCK)),
    ).toHaveLength(2);
    await locks.close();
  });

  it.each([
    [
      'an unlock fails',
      () => {
        throw new Error('connection reset');
      },
    ],
    [
      'an unlock reports the lock was not held',
      () => ({
        rows: [{ released: false }],
      }),
    ],
    ['an unlock answers nothing readable', () => ({ rows: [] })],
  ])('discards the session when %s, and opens a fresh one for the next posting', async (_name, unlock) => {
    let failing = true;
    const { acquire, opened } = sessions({
      answer: (sql) => {
        if (failing && sql.startsWith('SELECT pg_advisory_unlock(')) {
          failing = false;
          return unlock();
        }
        return undefined;
      },
    });
    const timer = createSourceCrawlTimer();
    const locks = createCrawlIdentityLocks({ acquire, timer });

    // The posting's own result stands: destroying the connection released
    // whatever the session still held.
    expect(await locks.run(['a'], async () => 'done')).toBe('done');
    expect(opened).toHaveLength(1);
    expect(opened[0].released).toBe(true);

    await locks.run(['a'], async () => undefined);
    expect(opened).toHaveLength(2);
    expect(opened[1].released).toBe(false);
    expect(timer.snapshot().counts).toMatchObject({
      lockSessionsOpened: 2,
      lockSessionsReplaced: 1,
    });
    await locks.close();
    expect(opened[1].released).toBe(true);
  });

  it('discards the session when taking a lock fails, without running the work', async () => {
    let failing = true;
    const { acquire, opened } = sessions({
      answer: (sql) => {
        if (failing && sql.startsWith('SELECT pg_advisory_lock(')) {
          failing = false;
          throw new Error('canceling statement due to statement timeout');
        }
        return undefined;
      },
    });
    const locks = createCrawlIdentityLocks({ acquire });
    let worked = false;

    await expect(
      locks.run(['a'], async () => {
        worked = true;
      }),
    ).rejects.toThrow('statement timeout');
    expect(worked).toBe(false);
    expect(opened[0].released).toBe(true);

    await locks.run(['a'], async () => undefined);
    expect(opened).toHaveLength(2);
    await locks.close();
  });

  it('replaces a session whose connection was lost between postings', async () => {
    let alive = true;
    const { acquire, opened } = sessions({ active: () => alive });
    const timer = createSourceCrawlTimer();
    const locks = createCrawlIdentityLocks({ acquire, timer });

    await locks.run(['a'], async () => undefined);
    alive = false;
    const run = locks.run(['a'], async () => undefined);
    alive = true;
    await run;

    expect(opened).toHaveLength(2);
    expect(opened[0].released).toBe(true);
    expect(timer.snapshot().counts).toMatchObject({
      lockSessionsOpened: 2,
      lockSessionsReplaced: 1,
    });
    await locks.close();
  });

  it('fails the posting as before when no session can be opened, and tries again on the next', async () => {
    const { acquire, opened } = sessions();
    let refuse = true;
    const locks = createCrawlIdentityLocks({
      acquire: async () => {
        if (refuse) throw new Error('timeout exceeded when trying to connect');
        return await acquire();
      },
      capacity: 1,
    });

    await expect(locks.run(['a'], async () => 'x')).rejects.toThrow(
      'trying to connect',
    );
    refuse = false;
    // The failed attempt did not keep the only slot.
    expect(await locks.run(['a'], async () => 'x')).toBe('x');
    expect(await locks.run(['b'], async () => 'y')).toBe('y');
    expect(opened).toHaveLength(1);
    await locks.close();
  });

  it('holds a session only where a slot is free, and otherwise takes one per posting', async () => {
    const first = sessions();
    const second = sessions();
    const holder = createCrawlIdentityLocks({
      acquire: first.acquire,
      capacity: 1,
    });
    const timer = createSourceCrawlTimer();
    const other = createCrawlIdentityLocks({
      acquire: second.acquire,
      capacity: 1,
      timer,
    });

    await holder.run(['a'], async () => undefined);
    await other.run(['b'], async () => undefined);
    await other.run(['c'], async () => undefined);

    // Today's behaviour: a session per posting, released when it is done.
    expect(second.opened).toHaveLength(2);
    expect(second.opened.map((session) => session.released)).toEqual([
      true,
      true,
    ]);
    expect(timer.snapshot().counts).toMatchObject({
      lockSessionsOpened: 2,
      lockSessionsReplaced: 0,
    });

    // The slot is free again once its holder closes.
    await holder.close();
    await other.run(['d'], async () => undefined);
    await other.run(['e'], async () => undefined);
    expect(second.opened).toHaveLength(3);
    expect(second.opened[2].released).toBe(false);
    await other.close();
    expect(second.opened[2].released).toBe(true);
  });

  it('holds no session where the pool cannot spare a second connection', async () => {
    expect(crawlLockSessionCapacity(5)).toBe(2);
    expect(crawlLockSessionCapacity(8)).toBe(3);
    expect(crawlLockSessionCapacity(3)).toBe(1);
    expect(crawlLockSessionCapacity(2)).toBe(0);
    expect(crawlLockSessionCapacity(1)).toBe(0);

    const { acquire, opened } = sessions();
    const locks = createCrawlIdentityLocks({ acquire, capacity: 0 });
    await locks.run(['a'], async () => undefined);
    await locks.run(['b'], async () => undefined);
    expect(opened.map((session) => session.released)).toEqual([true, true]);
    await locks.close();
  });

  it('gives the session back after a stall and opens another for the next posting', async () => {
    vi.useFakeTimers();
    try {
      const { acquire, opened } = sessions();
      const timer = createSourceCrawlTimer();
      const locks = createCrawlIdentityLocks({
        acquire,
        capacity: 1,
        idleMs: 5_000,
        timer,
      });
      const other = sessions();
      const waiting = createCrawlIdentityLocks({
        acquire: other.acquire,
        capacity: 1,
      });

      await locks.run(['a'], async () => undefined);
      await vi.advanceTimersByTimeAsync(4_999);
      // Still inside the idle allowance: the next posting reuses it.
      await locks.run(['b'], async () => undefined);
      expect(opened).toHaveLength(1);
      expect(opened[0].released).toBe(false);

      // The crawl stalls, or never comes back. Nobody calls close().
      await vi.advanceTimersByTimeAsync(5_000);
      expect(opened[0].released).toBe(true);
      // Its slot is free for another crawl.
      await waiting.run(['z'], async () => undefined);
      expect(other.opened[0].released).toBe(false);
      await waiting.close();

      await locks.run(['c'], async () => undefined);
      expect(opened).toHaveLength(2);
      expect(timer.snapshot().counts).toMatchObject({
        lockSessionsOpened: 2,
        lockSessionsReplaced: 0,
      });
      await locks.close();
      expect(opened[1].released).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not give the session back while a posting holds its locks', async () => {
    vi.useFakeTimers();
    try {
      const { acquire, opened } = sessions();
      const locks = createCrawlIdentityLocks({ acquire, idleMs: 5_000 });
      await locks.run(['a'], async () => undefined);
      await locks.run(['b'], async () => {
        await vi.advanceTimersByTimeAsync(60_000);
        expect(opened[0].released).toBe(false);
      });
      expect(opened).toHaveLength(1);
      await locks.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries once on a fresh session when a kept one fails before any lock is asked for', async () => {
    let dead = false;
    const { acquire, opened } = sessions({
      answer: (sql) => {
        if (dead && sql.includes('set_config')) {
          dead = false;
          throw new Error('Session connection was lost');
        }
        return undefined;
      },
    });
    const timer = createSourceCrawlTimer();
    const locks = createCrawlIdentityLocks({ acquire, timer });
    await locks.run(['a'], async () => undefined);

    dead = true;
    let ran = 0;
    expect(
      await locks.run(['b'], async () => {
        ran += 1;
        return 'done';
      }),
    ).toBe('done');
    expect(ran).toBe(1);
    expect(opened).toHaveLength(2);
    expect(opened[0].released).toBe(true);
    expect(timer.snapshot().counts).toMatchObject({
      lockSessionsOpened: 2,
      lockSessionsReplaced: 1,
    });

    // A session opened for this posting is not retried: the failure is real.
    dead = true;
    const fresh = createCrawlIdentityLocks({ acquire });
    await expect(fresh.run(['c'], async () => 'x')).rejects.toThrow(
      'connection was lost',
    );
    await locks.close();
    await fresh.close();
  });

  it('never runs the work twice, and takes a session per posting when the slot went to another crawl during a retry', async () => {
    // No keys, the work throws, and the reset fails: the session is dropped
    // with nothing locked, which must not look like a failure before work.
    let failReset = false;
    const first = sessions({
      answer: (sql) => {
        if (failReset && sql.includes("'0', false")) {
          failReset = false;
          throw new Error('reset failed');
        }
        return undefined;
      },
    });
    const locks = createCrawlIdentityLocks({ acquire: first.acquire });
    await locks.run(['a'], async () => undefined);
    failReset = true;
    let ran = 0;
    await expect(
      locks.run([], async () => {
        ran += 1;
        throw new Error('the posting failed');
      }),
    ).rejects.toThrow('the posting failed');
    expect(ran).toBe(1);
    await locks.close();

    // A kept session dies; while it is being dropped another crawl takes the
    // only slot. The retry must not hold a second session beyond the cap.
    let dead = false;
    const other = sessions();
    const rival = createCrawlIdentityLocks({
      acquire: other.acquire,
      capacity: 1,
    });
    const second = sessions({
      answer: (sql) => {
        if (dead && sql.includes('set_config')) {
          dead = false;
          throw new Error('Session connection was lost');
        }
        return undefined;
      },
    });
    const crawl = createCrawlIdentityLocks({
      acquire: async () => {
        const session = await second.acquire();
        return {
          ...session,
          release: async () => {
            await session.release();
            if (second.opened.length === 1) {
              await rival.run(['z'], async () => undefined);
            }
          },
        };
      },
      capacity: 1,
    });
    await crawl.run(['a'], async () => undefined);
    dead = true;
    expect(await crawl.run(['b'], async () => 'done')).toBe('done');
    expect(other.opened[0].released).toBe(false);
    // The retried posting used a session of its own and gave it back.
    expect(second.opened).toHaveLength(2);
    expect(second.opened[1].released).toBe(true);
    await rival.close();
    await crawl.close();
  });

  it('lets the posting’s own error stand when a release fails too, and unlocks what a failed lock left held', async () => {
    let failUnlock = true;
    const first = sessions({
      answer: (sql) => {
        if (failUnlock && sql.startsWith('SELECT pg_advisory_unlock(')) {
          failUnlock = false;
          throw new Error('unlock failed');
        }
        return undefined;
      },
    });
    const locks = createCrawlIdentityLocks({ acquire: first.acquire });
    await expect(
      locks.run(['a'], async () => {
        throw new Error('the posting failed');
      }),
    ).rejects.toThrow('the posting failed');
    expect(first.opened[0].released).toBe(true);
    await locks.close();

    let lockCalls = 0;
    const second = sessions({
      answer: (sql) => {
        if (sql.startsWith('SELECT pg_advisory_lock(')) {
          lockCalls += 1;
          if (lockCalls === 2) throw new Error('statement timeout');
        }
        return undefined;
      },
    });
    const partial = createCrawlIdentityLocks({ acquire: second.acquire });
    await expect(partial.run(['a', 'b'], async () => 'x')).rejects.toThrow(
      'statement timeout',
    );
    // The first key was held: it is unlocked, and the session is dropped.
    expect(
      second.opened[0].statements.filter((sql) => sql.startsWith(UNLOCK)),
    ).toEqual([`${UNLOCK} ["a"]`]);
    expect(second.opened[0].released).toBe(true);
    await partial.close();
  });

  it('frees its slot whatever happens to the session, and takes one per posting once closed', async () => {
    const broken = sessions();
    let failRelease = true;
    const locks = createCrawlIdentityLocks({
      acquire: async () => {
        const session = await broken.acquire();
        return {
          ...session,
          release: async () => {
            await session.release();
            if (failRelease) {
              failRelease = false;
              throw new Error('release failed');
            }
          },
        };
      },
      capacity: 1,
    });
    await locks.run(['a'], async () => undefined);
    await locks.close();

    // The slot is free: another crawl holds a session.
    const next = sessions();
    const other = createCrawlIdentityLocks({
      acquire: next.acquire,
      capacity: 1,
    });
    await other.run(['b'], async () => undefined);
    expect(next.opened[0].released).toBe(false);
    await other.close();

    // A posting after close still gets its locks, on a session of its own.
    await locks.run(['c'], async () => undefined);
    expect(broken.opened).toHaveLength(2);
    expect(broken.opened[1].released).toBe(true);
  });
});
