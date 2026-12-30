import { describe, expect, it } from 'vitest';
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

  it('leaves room for a working connection beside every held session', () => {
    expect(crawlLockSessionCapacity(5)).toBe(2);
    expect(crawlLockSessionCapacity(8)).toBe(3);
    expect(crawlLockSessionCapacity(2)).toBe(1);
    expect(crawlLockSessionCapacity(1)).toBe(1);
  });
});
