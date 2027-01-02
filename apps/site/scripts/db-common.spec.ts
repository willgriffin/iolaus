import * as SmrtCore from '@happyvertical/smrt-core';
import { getDDLStrategy } from '@happyvertical/smrt-core/schema';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const coreMocks = vi.hoisted(() => ({
  events: [] as string[],
  generateSchemaDiff: vi.fn(async () => {
    coreMocks.events.push('schema-diff');
    return {
      added_tables: [],
      changed_tables: [],
      removed_tables: [],
    };
  }),
  getSQLFromDiff: vi.fn(() => [] as string[]),
  hasActionableChanges: vi.fn(() => false),
  migratePostgresSystemTimestamps: vi.fn(async () => {
    coreMocks.events.push('timestamp-compatibility');
    return [];
  }),
  resolveDatabase: vi.fn(),
}));

const migrationMocks = vi.hoisted(() => ({
  applyAll: vi.fn(async () => [{ success: true }]),
  options: vi.fn(),
  recordSuccessfulMigrate: vi.fn(async () => ({ written: true })),
  collectMigrateRecordInput: vi.fn(() => ({ fingerprint: 'same' }) as unknown),
}));

vi.mock('@happyvertical/smrt-core/migrations', async (importOriginal) => {
  const actual = await importOriginal<
    typeof import('@happyvertical/smrt-core/migrations')
  >();
  return {
    ...actual,
    MigrationTracker: class {
      constructor(options: unknown) {
        migrationMocks.options(options);
      }
      applyAll = migrationMocks.applyAll;
    },
    recordSuccessfulMigrate: migrationMocks.recordSuccessfulMigrate,
    collectMigrateRecordInput: migrationMocks.collectMigrateRecordInput,
  };
});

vi.mock('@happyvertical/smrt-core', async (importOriginal) => {
  const actual = await importOriginal<typeof SmrtCore>();
  return {
    ...actual,
    generateSchemaDiff: coreMocks.generateSchemaDiff,
    getSQLFromDiff: coreMocks.getSQLFromDiff,
    hasActionableChanges: coreMocks.hasActionableChanges,
    migratePostgresSystemTimestamps:
      coreMocks.migratePostgresSystemTimestamps,
    resolveDatabase: coreMocks.resolveDatabase,
  };
});

import {
  getPendingSchemaStatements,
  migrateSmrtDatabase,
  separateAtomicNewTables,
  prepareSmrtDatabaseCompatibility,
  withSmrtDatabaseMigrationLock,
} from './db-common.js';

const database = { type: 'postgres' } as never;

function createDeferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function createAdvisoryLockDatabase(
  events: string[],
  onWait?: () => void,
) {
  let lockHeld = false;
  let sessionCount = 0;
  const acquireSession = vi.fn(async () => {
    const sessionId = ++sessionCount;
    let ownsLock = false;
    let waiting = false;

    return {
      query: vi.fn(async (sql: string) => {
        if (!sql.includes('pg_try_advisory_lock')) {
          return { rows: [], rowCount: 0 };
        }

        // The lock answers at once, taken or not: a waiter is never inside a
        // statement while it waits.
        if (lockHeld) {
          if (!waiting) {
            waiting = true;
            events.push(`session-${sessionId}:waiting`);
            onWait?.();
          }
          return { rows: [{ acquired: false }], rowCount: 1 };
        }

        lockHeld = true;
        ownsLock = true;
        events.push(`session-${sessionId}:lock-acquired`);
        return { rows: [{ acquired: true }], rowCount: 1 };
      }),
      isActive: () => true,
      release: vi.fn(async () => {
        events.push(`session-${sessionId}:released`);
        if (!ownsLock) return;

        ownsLock = false;
        lockHeld = false;
      }),
    };
  });

  return {
    acquireSession,
    database: { acquireSession } as never,
  };
}

beforeEach(() => {
  coreMocks.events.length = 0;
  vi.clearAllMocks();
});

describe('SMRT database timestamp compatibility', () => {
  it('registers the native ingestion table closure before schema inspection', () => {
    const schemas = SmrtCore.ObjectRegistry.getAllSchemasAsDefinitions();
    expect(
      Object.values(schemas).some(
        (schema) => schema.tableName === 'intake_items',
      ),
    ).toBe(true);
    expect(
      Object.values(schemas).some(
        (schema) => schema.tableName === 'intake_evidence',
      ),
    ).toBe(true);
  });

  it.each([false, true])(
    'uses native atomic DDL only for an explicit maintenance window (%s)',
    async (maintenanceWindow) => {
      coreMocks.hasActionableChanges.mockReturnValueOnce(true);
      coreMocks.getSQLFromDiff.mockReturnValueOnce([
        'ALTER TABLE candidate_profiles ADD COLUMN ownership_fixture TEXT',
      ]);

      await migrateSmrtDatabase(database, { maintenanceWindow });

      expect(migrationMocks.options).toHaveBeenCalledWith({
        db: database,
        useConcurrentIndexes: !maintenanceWindow,
      });
      expect(migrationMocks.applyAll).toHaveBeenCalledWith(
        expect.any(Array),
        { postgresSafe: !maintenanceWindow, reconcile: true },
      );
    },
  );

  it('creates only a new, unlinked table with a NULL-equal index atomically', () => {
    const schema = (tableName: string, foreignKeys: unknown[] = []) => ({
      tableName,
      columns: {
        id: { type: 'UUID', primaryKey: true },
        tenant_id: { type: 'UUID' },
        slug: { type: 'TEXT', notNull: true },
      },
      dependencies: [],
      foreignKeys,
      indexes: [
        {
          name: `${tableName}_slug_idx`,
          columns: ['tenant_id', 'slug'],
          unique: true,
          nullsNotDistinct: true,
        },
      ],
      triggers: [],
      version: '1',
    });
    const linked = [
      { column: 'tenant_id', referencesTable: 'tenants', referencesColumn: 'id' },
    ];
    const tables = [schema('new_audits'), schema('new_links', linked)] as never;
    const strategy = getDDLStrategy('postgres');
    const ddl = (table: never) => [
      strategy.generateCreateTable(table),
      ...strategy.generateIndexes(table),
    ];
    const [audits, links] = (tables as never[]).map(ddl);
    const existing = audits[1].replaceAll('new_audits', 'table_in_use');
    expect(existing).toContain('smrt:null-equal-conflict-index');

    expect(
      separateAtomicNewTables([existing, ...audits, ...links], tables),
    ).toEqual({ atomic: audits, rolling: [existing, ...links] });
  });

  it('records the migration that a production build requires, after the schema lands', async () => {
    coreMocks.hasActionableChanges.mockReturnValueOnce(true);
    coreMocks.getSQLFromDiff.mockReturnValueOnce(['SELECT 1']);

    await migrateSmrtDatabase(database);

    expect(migrationMocks.recordSuccessfulMigrate).toHaveBeenCalledWith(
      database,
    );
    expect(migrationMocks.applyAll.mock.invocationCallOrder[0]).toBeLessThan(
      migrationMocks.recordSuccessfulMigrate.mock.invocationCallOrder[0],
    );
  });

  it('records the migration when the schema is already current', async () => {
    const result = await migrateSmrtDatabase(database);

    expect(result.applied).toBe(false);
    expect(migrationMocks.recordSuccessfulMigrate).toHaveBeenCalledOnce();
  });

  it('refuses before any DDL when the plan does not cover the build', async () => {
    migrationMocks.collectMigrateRecordInput.mockReturnValueOnce({
      fingerprint: 'planned',
      build: {
        fingerprint: 'stamped',
        unloaded: [{ packageName: 'some-package', tables: ['some_table'] }],
      },
    });

    await expect(migrateSmrtDatabase(database)).rejects.toThrow(
      'Not loaded: some-package (some_table).',
    );
    expect(coreMocks.migratePostgresSystemTimestamps).not.toHaveBeenCalled();
    expect(coreMocks.generateSchemaDiff).not.toHaveBeenCalled();
    expect(migrationMocks.recordSuccessfulMigrate).not.toHaveBeenCalled();
  });

  it('names an incompatible column type that it cannot repair', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    coreMocks.generateSchemaDiff.mockResolvedValueOnce({
      added_tables: [],
      changed_tables: [],
      removed_tables: [],
      changes: [
        { type: 'type_mismatch', table: 'opportunities', name: 'external_id' },
      ],
    } as never);

    await migrateSmrtDatabase(database);

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('opportunities.external_id'),
    );
    warn.mockRestore();
  });

  it('does not record a failed migration', async () => {
    coreMocks.hasActionableChanges.mockReturnValueOnce(true);
    coreMocks.getSQLFromDiff.mockReturnValueOnce(['SELECT 1']);
    migrationMocks.applyAll.mockResolvedValueOnce([{ success: false }]);

    await expect(migrateSmrtDatabase(database)).rejects.toThrow();
    expect(migrationMocks.recordSuccessfulMigrate).not.toHaveBeenCalled();
  });

  it('orders new PostgreSQL tables before foreign-key dependents', async () => {
    coreMocks.generateSchemaDiff.mockResolvedValueOnce({
      added_tables: [
        {
          tableName: 'nostr_identities',
          columns: {
            id: { type: 'UUID', primaryKey: true },
            profile_id: { type: 'UUID' },
          },
          dependencies: ['profiles'],
          foreignKeys: [
            {
              column: 'profile_id',
              referencesTable: 'profiles',
              referencesColumn: 'id',
            },
          ],
          indexes: [],
          triggers: [],
          version: '1',
        },
        {
          tableName: 'profiles',
          columns: { id: { type: 'UUID', primaryKey: true } },
          dependencies: [],
          foreignKeys: [],
          indexes: [],
          triggers: [],
          version: '1',
        },
      ],
      changed_tables: [],
      removed_tables: [],
    } as never);
    coreMocks.hasActionableChanges.mockReturnValueOnce(true);

    const pending = await getPendingSchemaStatements(database);
    const profileStatement = pending.statements.findIndex((statement) =>
      statement.includes('CREATE TABLE IF NOT EXISTS "profiles"'),
    );
    const nostrStatement = pending.statements.findIndex((statement) =>
      statement.includes('CREATE TABLE IF NOT EXISTS "nostr_identities"'),
    );

    expect(profileStatement).toBeGreaterThanOrEqual(0);
    expect(nostrStatement).toBeGreaterThan(profileStatement);
  });

  it('runs the upstream UTC migration before the migration schema diff', async () => {
    await migrateSmrtDatabase(database);

    expect(coreMocks.events).toEqual([
      'timestamp-compatibility',
      'schema-diff',
    ]);
    expect(coreMocks.migratePostgresSystemTimestamps).toHaveBeenCalledWith(
      database,
      { legacyTimezone: 'UTC' },
    );
  });

  it('keeps pending schema inspection read-only', async () => {
    await getPendingSchemaStatements(database);

    expect(coreMocks.events).toEqual(['schema-diff']);
    expect(coreMocks.migratePostgresSystemTimestamps).not.toHaveBeenCalled();
  });

  it('passes explicit UTC provenance at each mutation boundary', async () => {
    await prepareSmrtDatabaseCompatibility(database);
    await prepareSmrtDatabaseCompatibility(database);

    expect(coreMocks.migratePostgresSystemTimestamps).toHaveBeenCalledTimes(2);
    expect(coreMocks.migratePostgresSystemTimestamps).toHaveBeenNthCalledWith(
      1,
      database,
      { legacyTimezone: 'UTC' },
    );
    expect(coreMocks.migratePostgresSystemTimestamps).toHaveBeenNthCalledWith(
      2,
      database,
      { legacyTimezone: 'UTC' },
    );
  });
});

describe('SMRT database migration lock', () => {
  it('serializes concurrent startup work and rechecks schema after waiting', async () => {
    const events: string[] = [];
    const firstCanFinish = createDeferred();
    const firstEntered = createDeferred();
    const secondWaiting = createDeferred();
    const { database: lockedDatabase } = createAdvisoryLockDatabase(
      events,
      secondWaiting.resolve,
    );
    let backfillApplied = false;

    coreMocks.getSQLFromDiff
      .mockReturnValueOnce(['ALTER TABLE profiles ADD COLUMN email_key TEXT'])
      .mockReturnValueOnce([]);
    coreMocks.hasActionableChanges.mockReturnValueOnce(true).mockReturnValueOnce(false);

    const runStartupMigration = async (name: 'first' | 'second') =>
      await withSmrtDatabaseMigrationLock(async (db) => {
        await prepareSmrtDatabaseCompatibility(db);
        const pending = await getPendingSchemaStatements(db);
        events.push(`${name}:diff`);
        if (pending.hasChanges && pending.statements.length > 0) {
          events.push(`${name}:apply`);
        }

        events.push(`${name}:backfill-check`);
        if (!backfillApplied) {
          backfillApplied = true;
          events.push(`${name}:backfill-apply`);
        }
        if (name === 'first') {
          firstEntered.resolve();
          await firstCanFinish.promise;
        }
      }, lockedDatabase, { pollMs: 1 });

    const first = runStartupMigration('first');
    await firstEntered.promise;

    const second = runStartupMigration('second');
    await secondWaiting.promise;
    expect(events).toContain('first:apply');
    expect(events).toContain('first:backfill-apply');
    expect(events).not.toContain('second:diff');
    expect(events).not.toContain('second:apply');
    expect(events).not.toContain('second:backfill-check');
    expect(events).not.toContain('second:backfill-apply');

    firstCanFinish.resolve();
    await first;
    await second;

    expect(events).toContain('second:diff');
    expect(events).not.toContain('second:apply');
    expect(events).toContain('second:backfill-check');
    expect(events).not.toContain('second:backfill-apply');
    expect(coreMocks.generateSchemaDiff).toHaveBeenCalledTimes(2);
    expect(coreMocks.hasActionableChanges).toHaveBeenCalledTimes(2);
  });

  it('releases the advisory-lock session when startup work fails', async () => {
    const release = vi.fn(async () => {});
    const query = vi.fn(async (_sql: string, _parameters?: unknown[]) => ({
      rows: [{ acquired: true }],
      rowCount: 1,
    }));
    const lockedDatabase = {
      acquireSession: vi.fn(async () => ({
        query,
        isActive: () => true,
        release,
      })),
    } as never;

    await expect(
      withSmrtDatabaseMigrationLock(async () => {
        throw new Error('startup migration failed');
      }, lockedDatabase),
    ).rejects.toThrow('startup migration failed');

    expect(query.mock.calls).toEqual([
      [
        'SELECT pg_try_advisory_lock(hashtext($1)) AS acquired',
        ['@willgriffin/iolaus-site:smrt-database-migration'],
      ],
    ]);
    expect(release).toHaveBeenCalledOnce();
  });

  it('waits by asking again, never inside one blocking statement', async () => {
    let held = true;
    const statements: string[] = [];
    const sleeps: number[] = [];
    const release = vi.fn(async () => {});
    const lockedDatabase = {
      acquireSession: vi.fn(async () => ({
        query: vi.fn(async (sql: string) => {
          statements.push(sql);
          return { rows: [{ acquired: !held }], rowCount: 1 };
        }),
        isActive: () => true,
        release,
      })),
    } as never;

    await expect(
      withSmrtDatabaseMigrationLock(async () => 'migrated', lockedDatabase, {
        sleep: async (ms) => {
          sleeps.push(ms);
          if (sleeps.length === 3) held = false;
        },
      }),
    ).resolves.toBe('migrated');

    expect(sleeps).toEqual([1000, 1000, 1000]);
    expect(statements).toHaveLength(4);
    // A blocking lock statement holds a snapshot for as long as it waits,
    // which stops a concurrent index build in the migration it waits for.
    expect(
      statements.every((sql) => sql.includes('pg_try_advisory_lock(')),
    ).toBe(true);
    expect(release).toHaveBeenCalledOnce();
  });

  it('gives up at the deadline without running the work, and releases the session', async () => {
    let clock = 0;
    const work = vi.fn(async () => 'migrated');
    const release = vi.fn(async () => {});
    const sleeps: number[] = [];
    const lockedDatabase = {
      acquireSession: vi.fn(async () => ({
        query: vi.fn(async () => ({ rows: [{ acquired: false }], rowCount: 1 })),
        isActive: () => true,
        release,
      })),
    } as never;

    await expect(
      withSmrtDatabaseMigrationLock(work, lockedDatabase, {
        now: () => clock,
        pollMs: 1_000,
        sleep: async (ms) => {
          sleeps.push(ms);
          clock += ms;
        },
        waitMs: 2_500,
      }),
    ).rejects.toThrow(
      'Timed out after 3s waiting for the SMRT database migration lock',
    );

    // The last wait is cut to what is left before the deadline.
    expect(sleeps).toEqual([1000, 1000, 500]);
    expect(work).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
  });
});
