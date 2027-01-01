import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolveDatabase } from '@happyvertical/smrt-core';
import { describe, expect, it } from 'vitest';
import { getDbConfig } from '../src/lib/server/db.js';

// Opt-in: three `db:migrate` processes started together against a migrated
// disposable PostgreSQL database named by DATABASE_URL, the way a rollout
// starts one per replica. It drops one managed index first, so the migration
// that gets the lock has a concurrent index build to do while the other two
// wait.
const runPostgresCoverage = process.env.MIGRATION_LOCK_DB === '1';

const INDEX = 'idx_applications_opportunity_updated';

function migrate(): Promise<{ code: number; output: string }> {
  return new Promise((resolve) => {
    execFile(
      'pnpm',
      ['exec', 'tsx', 'scripts/db-migrate.ts'],
      {
        cwd: fileURLToPath(new URL('..', import.meta.url)),
        env: process.env,
        maxBuffer: 16 * 1024 * 1024,
        timeout: 300_000,
      },
      (error, stdout, stderr) => {
        const code =
          error && typeof error.code === 'number' ? error.code : error ? 1 : 0;
        resolve({ code, output: `${stdout}\n${stderr}` });
      },
    );
  });
}

describe.runIf(runPostgresCoverage)(
  'concurrent db:migrate runs with an index to build',
  () => {
    it('all succeed, and the index is valid afterwards', async () => {
      // Check the database this test and the migrations will really use.
      const config = getDbConfig() as { type?: string; url?: string };
      const host = config.url ? new URL(config.url).hostname : '';
      if (
        config.type !== 'postgres' ||
        !['localhost', '127.0.0.1', '[::1]'].includes(host)
      ) {
        throw new Error('A local disposable PostgreSQL database is required.');
      }
      const database = await resolveDatabase(getDbConfig());
      await database.query(`DROP INDEX IF EXISTS ${INDEX}`);

      const runs = await Promise.all([migrate(), migrate(), migrate()]);

      for (const run of runs) {
        expect(run.output).not.toContain('lock timeout');
        expect(run.code, run.output.slice(-2000)).toBe(0);
      }
      const built = await database.query(
        `SELECT i.indisvalid AS valid
         FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid
         WHERE c.relname = ? AND c.relnamespace = current_schema()::regnamespace`,
        [INDEX],
      );
      expect(built.rows).toEqual([{ valid: true }]);
    }, 600_000);
  },
);
