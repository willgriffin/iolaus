import { createHmac } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { resolveDatabase } from '@happyvertical/smrt-core';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../application-runtime.js', () => ({
  applicationRuntime: { profile: 'local' },
}));
vi.mock('../db.js', () => ({
  getDbConfig: () => ({ type: 'sqlite', url: ':memory:' }),
}));

import { publicJobPosting } from '../../public-job-posting.js';
import { ensureOpportunityListQueryIndexes } from '../admin-opportunity-query.js';
import { ensureOpportunityAnalysisSchema } from '../opportunity-analysis-schema.js';
import { deterministicOpportunityAnalysis } from '../opportunity-analysis-source.js';
import { publishOpportunityAnalysis } from '../opportunity-analysis-store.js';
import { fingerprintOpportunitySourceContent } from '../opportunity-source-content.js';
import {
  createPublicSearchReader,
  PUBLIC_SEARCH_POOL_MAX,
  type PublicDatabase,
} from './index.js';
import {
  ensurePublicSearchSchema,
  publicSearchSchemaReady,
  reconcilePublicSearchDocuments,
} from './schema.js';

const jobId = (n: number, dialect: string) =>
  dialect === 'postgres'
    ? `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
    : `job${String(n).padStart(5, '0')}`;
const secret = 'test-secret-stable-at-least-thirty-two-characters';
const pgUrl = process.env.PUBLIC_SEARCH_TEST_DATABASE_URL;
async function fixture(dialect: 'sqlite' | 'postgres') {
  let db: PublicDatabase;
  if (dialect === 'sqlite') {
    const sqlite = new DatabaseSync(':memory:');
    db = {
      query: async (sql, ...values) => {
        const stmt = sqlite.prepare(sql);
        if (!values.length) return stmt.all();
        const bindings = Object.fromEntries(
          values.map((v, i) => [`$${i + 1}`, v]),
        );
        return stmt.all(bindings as never);
      },
    };
    Object.assign(db, {
      url: ':memory:',
      transaction: async (callback: (tx: unknown) => Promise<unknown>) => {
        sqlite.exec('BEGIN');
        try {
          const result = await callback({
            query: async (sql: string, values: unknown[] = []) => ({
              rows: sqlite.prepare(sql).all(...(values as never[])),
            }),
          });
          sqlite.exec('COMMIT');
          return result;
        } catch (error) {
          sqlite.exec('ROLLBACK');
          throw error;
        }
      },
    });
  } else
    db = (await resolveDatabase({
      type: 'postgres',
      url: pgUrl!,
      max: 1,
    })) as unknown as PublicDatabase;
  if (dialect === 'postgres') {
    const target = new URL(pgUrl!);
    if (
      !['localhost', '127.0.0.1'].includes(target.hostname) ||
      target.pathname !== '/public_search'
    )
      throw new Error('Dedicated local public_search test database required');
    await db.query('DROP SCHEMA public CASCADE');
    await db.query('CREATE SCHEMA public');
  }
  const tables = {
    skill_terms: 'id TEXT PRIMARY KEY,skill_slug TEXT',
    sources: 'id TEXT PRIMARY KEY,public_listing BOOLEAN,is_active BOOLEAN',
    companies: 'id TEXT PRIMARY KEY,name TEXT',
    opportunities:
      'id TEXT PRIMARY KEY,source_id TEXT,external_id TEXT,company_id TEXT,title TEXT,locations TEXT,posting_url TEXT,canonical_url TEXT,apply_url TEXT,posted_at TEXT,expires_at TEXT,updated_at TEXT,status TEXT,freshness TEXT,salary_min REAL,salary_max REAL,currency TEXT,current_analysis_id TEXT,source_content_fingerprint TEXT,source_content_version INTEGER,human_notes TEXT,source_content_json TEXT',
    opportunity_analyses:
      'id TEXT PRIMARY KEY,opportunity_id TEXT,source_content_fingerprint TEXT,source_content_version INTEGER,analysis_version TEXT,status TEXT,normalized_title TEXT,seniority TEXT,function TEXT,work_mode TEXT,employment_type TEXT,skills_json TEXT,eligibility_json TEXT,compensation_json TEXT,summary_json TEXT,countries_json TEXT,skill_slugs_json TEXT,requirements_json TEXT,source_content_digest TEXT,model TEXT,prompt_version TEXT,output_schema_version TEXT,updated_at TEXT,slug TEXT,context TEXT,created_at TEXT,request_id TEXT,input_tokens INTEGER,output_tokens INTEGER,cost_micros INTEGER,error_code TEXT',
    opportunity_skills:
      'id TEXT,analysis_id TEXT,skill_slug TEXT,kind TEXT,opportunity_id TEXT,slug TEXT,context TEXT,created_at TEXT,updated_at TEXT,confidence REAL',
    users: 'id TEXT PRIMARY KEY, email TEXT',
    opportunity_recommendation_ranks:
      'id TEXT,user_id TEXT,tenant_id TEXT,opportunity_id TEXT,score INTEGER',
    decisions:
      'id TEXT,user_id TEXT,tenant_id TEXT,opportunity_id TEXT,decision TEXT',
    opportunity_assessments:
      'id TEXT,user_id TEXT,tenant_id TEXT,opportunity_id TEXT,assessment TEXT',
    private_workspace_test:
      'user_id TEXT,rank TEXT,decision TEXT,assessment TEXT',
  };
  for (const [name, originalColumns] of Object.entries(tables)) {
    const columns =
      dialect === 'postgres' &&
      ['opportunities', 'opportunity_analyses', 'companies'].includes(name)
        ? originalColumns
            .replace('id TEXT PRIMARY KEY', 'id UUID PRIMARY KEY')
            .replace('opportunity_id TEXT', 'opportunity_id UUID')
            .replace('current_analysis_id TEXT', 'current_analysis_id UUID')
        : originalColumns;
    await db.query(
      `CREATE TABLE ${name}(${dialect === 'postgres' ? columns.replaceAll('expires_at TEXT', 'expires_at TIMESTAMPTZ').replaceAll('posted_at TEXT', 'posted_at TIMESTAMPTZ').replaceAll('updated_at TEXT', 'updated_at TIMESTAMPTZ') : columns})`,
    );
  }
  await ensureOpportunityAnalysisSchema(
    Object.assign(db, {
      url: dialect === 'sqlite' ? 'sqlite::memory:' : pgUrl,
    }) as never,
  );
  await ensurePublicSearchSchema(db, dialect);
  await db.query(`INSERT INTO sources VALUES('source',TRUE,TRUE)`);
  await db.query(
    `INSERT INTO companies VALUES($1,'Acme')`,
    dialect === 'postgres' ? '99999999-0000-4000-8000-000000000000' : 'company',
  );
  async function seed(n: number, start = 0) {
    for (let i = start; i < n; i++) {
      const id = jobId(i, dialect);
      const analysisId =
        dialect === 'postgres'
          ? id.replace('00000000-', '00000001-')
          : `analysis${id}`;
      const skills = JSON.stringify([
        { slug: 'postgresql', label: 'PostgreSQL', kind: 'required' },
      ]);
      await db.query(
        `INSERT INTO opportunity_analyses(id,opportunity_id,source_content_fingerprint,source_content_version,analysis_version,status,normalized_title,seniority,function,work_mode,employment_type,skills_json,eligibility_json,compensation_json,summary_json,countries_json,skill_slugs_json,requirements_json,updated_at) VALUES($1,$2,'fp',1,'opportunity-analysis/v1','deterministic','PostgreSQL Engineer','senior','engineering','remote','full-time',$3,'{"remote":true,"countries":["CA"]}','{"source":"posted","currency":"CAD","min":100000,"max":150000,"period":"year"}','["Build reliable services"]','["CA"]','["postgresql"]','[{"hash":"requirement-1","text":"Use PostgreSQL","kind":"must","category":"skill","skills":["postgresql"],"evidence":[{"quote":"PRIVATE_SENTINEL_NEVER_PUBLIC"}]}]','2026-10-07T00:00:00Z')`,
        analysisId,
        id,
        skills,
      );
      await db.query(
        `INSERT INTO opportunities(id,source_id,company_id,title,locations,posting_url,posted_at,updated_at,status,current_analysis_id,source_content_fingerprint,source_content_version,human_notes) VALUES($1,'source',${dialect === 'postgres' ? "'99999999-0000-4000-8000-000000000000'" : "'company'"},'PostgreSQL Engineer','Canada','https://example.com/jobs','2026-10-07T00:00:00Z','2026-10-07T00:00:00Z','active',$2,'fp',1,'PRIVATE_SENTINEL_NEVER_PUBLIC')`,
        id,
        analysisId,
      );
    }
  }
  return { db, seed, reader: createPublicSearchReader(db, dialect, secret) };
}
for (const dialect of ['sqlite', 'postgres'] as const)
  describe.runIf(dialect === 'sqlite' || Boolean(pgUrl))(
    `public native search ${dialect}`,
    () => {
      it('keeps skill filters ORed while ranking distinct canonical skill matches before text relevance', async () => {
        const { db, seed, reader } = await fixture(dialect);
        await seed(7);
        const setSkills = async (
          index: number,
          skills: Array<{ slug: string; label: string; kind: string }>,
        ) => {
          await db.query(
            `UPDATE opportunity_analyses SET skills_json=$1,skill_slugs_json=$2,normalized_title='Engineer',updated_at='2026-10-07T00:00:00Z' WHERE opportunity_id=$3`,
            JSON.stringify(skills),
            JSON.stringify(skills.map((skill) => skill.slug)),
            jobId(index, dialect),
          );
        };
        await setSkills(0, [
          { slug: 'postgresql', label: 'PostgreSQL', kind: 'required' },
          { slug: 'typescript', label: 'TypeScript', kind: 'preferred' },
          { slug: 'svelte', label: 'Svelte', kind: 'mentioned' },
        ]);
        await setSkills(1, [
          { slug: 'typescript', label: 'TypeScript', kind: 'required' },
        ]);
        await setSkills(2, [{ slug: 'rust', label: 'Rust', kind: 'required' }]);
        await setSkills(3, [
          { slug: 'typescript', label: 'TypeScript', kind: 'required' },
        ]);
        await setSkills(4, [
          { slug: 'typescript', label: 'TypeScript', kind: 'required' },
        ]);
        await setSkills(5, [
          { slug: 'postgresql', label: 'PostgreSQL', kind: 'required' },
        ]);
        await setSkills(6, [
          { slug: 'typescript', label: 'TypeScript', kind: 'required' },
        ]);

        const filtered = await reader.search({
          skills: ['typescript', 'rust'],
          limit: 10,
        });
        expect(filtered.items.map((item) => item.id)).toEqual([
          jobId(6, dialect),
          jobId(4, dialect),
          jobId(3, dialect),
          jobId(2, dialect),
          jobId(1, dialect),
          jobId(0, dialect),
        ]);

        const ranked = await reader.search({
          q: 'postgres',
          skills: ['postgres', 'postgresql', 'ts', 'typescript'],
          limit: 10,
        });
        expect(ranked.items.map((item) => item.id).slice(0, 2)).toEqual([
          jobId(0, dialect),
          jobId(5, dialect),
        ]);
        expect(ranked.items[0]?.skills.mentioned).toEqual([
          { slug: 'svelte', label: 'Svelte' },
        ]);

        const tied = await reader.search({ skills: ['typescript'], limit: 2 });
        const next = await reader.search({
          skills: ['typescript'],
          limit: 2,
          cursor: tied.next_cursor ?? undefined,
        });
        const last = await reader.search({
          skills: ['typescript'],
          limit: 2,
          cursor: next.next_cursor ?? undefined,
        });
        const ids = [...tied.items, ...next.items, ...last.items].map(
          (item) => item.id,
        );
        expect(ids).toHaveLength(5);
        expect(new Set(ids).size).toBe(5);
        expect(ids).toEqual([
          jobId(6, dialect),
          jobId(4, dialect),
          jobId(3, dialect),
          jobId(1, dialect),
          jobId(0, dialect),
        ]);
      });
      it('exposes only bounded sanitized canonical posting text on detail and falls back to canonical location notes', async () => {
        const { db, seed, reader } = await fixture(dialect);
        await seed(1);
        const id = jobId(0, dialect);
        const analysisId =
          dialect === 'postgres'
            ? id.replace('00000000-', '00000001-')
            : `analysis${id}`;
        const source = JSON.stringify({
          descriptionRaw:
            '<p>Build public services.</p><script>PRIVATE_SCRIPT_SENTINEL</script> Contact jobs@example.invalid or +1 403 555 0100.',
          qualifications: `<p>${'Q'.repeat(12_100)}</p>`,
          locationNotes: 'Remote in Canada',
          privateNotes: 'PRIVATE_NOTE_SENTINEL',
          candidateEmail: 'candidate@example.invalid',
        });
        await db.query(
          "UPDATE opportunities SET locations='',source_content_json=$1 WHERE id=$2",
          source,
          id,
        );
        await db.query(
          'UPDATE opportunities SET current_analysis_id=$1 WHERE id=$2',
          analysisId,
          id,
        );

        const detail = await reader.get(id);
        expect(detail?.description_text).toBe(
          'Build public services.\nContact [contact removed] or [contact removed].',
        );
        expect(detail?.qualifications_text).toHaveLength(12_000);
        expect(detail?.location.text).toBe('Remote in Canada');
        expect(
          (await reader.search({ location: 'canada', limit: 10 })).items.map(
            (item) => item.id,
          ),
        ).toEqual([id]);
        expect(
          JSON.stringify(
            await db.query('SELECT * FROM jobgeni_public_catalog_v1'),
          ),
        ).not.toMatch(
          /source_content_json|PRIVATE_NOTE_SENTINEL|candidate@example/i,
        );
        expect(
          JSON.stringify(await reader.search({ limit: 10 })),
        ).not.toContain('description_text');

        await db.query(
          'UPDATE opportunities SET source_content_json=$1 WHERE id=$2',
          'not valid json',
          id,
        );
        await db.query(
          'UPDATE opportunities SET current_analysis_id=$1 WHERE id=$2',
          analysisId,
          id,
        );
        const malformed = await reader.get(id);
        expect(malformed?.description_text).toBeUndefined();
        expect(malformed?.qualifications_text).toBeUndefined();
      });
      it('upgrades an existing PostgreSQL search view without reordering dependent columns', async () => {
        if (dialect !== 'postgres') return;
        const { db } = await fixture(dialect);
        const oldColumns = [
          'id',
          'opportunity_id',
          'source_id',
          'company_id',
          'company_name',
          'posting_url',
          'canonical_url',
          'apply_url',
          'title',
          'locations',
          'posted_at',
          'expires_at',
          'updated_at',
          'opportunity_status',
          'freshness',
          'compensation_min',
          'compensation_max',
          'compensation_currency',
          'analysis_id',
          'source_content_fingerprint',
          'source_content_version',
          'analysis_version',
          'analysis_status',
          'normalized_title',
          'seniority',
          'function',
          'work_mode',
          'employment_type',
          'skills_json',
          'eligibility_json',
          'compensation_json',
          'summary_json',
          'countries_json',
          'skill_slugs_json',
          'search_document',
          'requirements_json',
        ].map((column) => `c.${column}`);
        await db.query(
          'DROP FUNCTION IF EXISTS public.search_public_catalog(tsquery)',
        );
        await db.query('DROP VIEW public.jobgeni_public_search_v1');
        await db.query(
          `CREATE VIEW public.jobgeni_public_search_v1 AS SELECT ${oldColumns.join(',')},d.search_vector,g.generation FROM public.jobgeni_public_catalog_v1 c JOIN public.public_opportunity_search_documents d ON d.id=CAST(c.id AS TEXT) CROSS JOIN public.public_search_generation g WHERE g.id=1`,
        );
        await db.query(
          'CREATE VIEW public.public_search_upgrade_dependency AS SELECT search_vector,generation FROM public.jobgeni_public_search_v1',
        );
        await db.query(
          'GRANT SELECT ON public.jobgeni_public_search_v1 TO PUBLIC',
        );
        const aclBefore = await db.query(
          "SELECT relacl::text AS acl FROM pg_class WHERE oid='public.jobgeni_public_search_v1'::regclass",
        );
        const aclBeforeRows = Array.isArray(aclBefore)
          ? aclBefore
          : (aclBefore.rows ?? []);

        await ensurePublicSearchSchema(db, dialect);
        await ensurePublicSearchSchema(db, dialect);

        const upgraded = await db.query(
          "SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='jobgeni_public_search_v1' ORDER BY ordinal_position",
        );
        const columnRows = Array.isArray(upgraded)
          ? upgraded
          : (upgraded.rows ?? []);
        expect(columnRows.slice(-2).map((row) => row.column_name)).toEqual([
          'description_text',
          'qualifications_text',
        ]);
        expect(
          await db.query(
            'SELECT * FROM public.public_search_upgrade_dependency',
          ),
        ).toBeDefined();
        const aclAfter = await db.query(
          "SELECT relacl::text AS acl FROM pg_class WHERE oid='public.jobgeni_public_search_v1'::regclass",
        );
        const aclAfterRows = Array.isArray(aclAfter)
          ? aclAfter
          : (aclAfter.rows ?? []);
        expect(aclAfterRows[0]?.acl).toBe(aclBeforeRows[0]?.acl);
      });
      it('writes zero index rows for a no-op rebuild or no-op entity writes, and diffs real changes (#286)', async () => {
        const { db, seed, reader } = await fixture(dialect);
        await seed(12);
        const rowsOf = (result: unknown) =>
          (Array.isArray(result)
            ? result
            : ((result as { rows?: unknown[] }).rows ?? [])) as Array<
            Record<string, unknown>
          >;
        const scalar = async (sql: string) =>
          Number(Object.values(rowsOf(await db.query(sql))[0] ?? {})[0]);
        // Count every write the index table receives from here on.
        await db.query('CREATE TABLE search_doc_audit (op TEXT)');
        if (dialect === 'postgres') {
          await db.query(
            `CREATE FUNCTION audit_search_docs() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN INSERT INTO search_doc_audit VALUES (TG_OP); RETURN NULL; END $$`,
          );
          await db.query(
            'CREATE TRIGGER audit_search_docs AFTER INSERT OR UPDATE OR DELETE ON public_opportunity_search_documents FOR EACH ROW EXECUTE FUNCTION audit_search_docs()',
          );
        } else {
          for (const op of ['INSERT', 'UPDATE', 'DELETE'])
            await db.query(
              `CREATE TRIGGER audit_search_docs_${op.toLowerCase()} AFTER ${op} ON public_opportunity_search_documents BEGIN INSERT INTO search_doc_audit VALUES ('${op}'); END`,
            );
        }
        const writes = () => scalar('SELECT COUNT(*) FROM search_doc_audit');
        const generation = () =>
          scalar('SELECT generation FROM public_search_generation WHERE id=1');
        const before = await generation();
        // PostgreSQL stamps xmax on every row a statement locks, and a no-op
        // ON CONFLICT DO UPDATE still locks (and WAL-logs) its conflict rows.
        const lockStamps = () =>
          dialect === 'postgres'
            ? db
                .query(
                  'SELECT id,xmax::text AS xmax FROM public_opportunity_search_documents ORDER BY id',
                )
                .then(rowsOf)
            : Promise.resolve([]);
        const stampsBefore = await lockStamps();

        // The rebuild every migrate runs, and writes that leave every public
        // document as it was: none of them may touch the index.
        await ensurePublicSearchSchema(db, dialect);
        await ensurePublicSearchSchema(db, dialect);
        await db.query('UPDATE sources SET is_active=is_active');
        await db.query('UPDATE companies SET name=name');
        await db.query('UPDATE opportunities SET updated_at=updated_at');
        await db.query(
          "UPDATE opportunity_analyses SET status=status WHERE status='deterministic'",
        );
        expect(await writes()).toBe(0);
        expect(await generation()).toBe(before);
        expect(await lockStamps()).toEqual(stampsBefore);
        expect((await reader.search({ limit: 20 })).items).toHaveLength(12);

        // A real content change rewrites exactly that document, once.
        await db.query(
          "UPDATE opportunity_analyses SET normalized_title='Rust Engineer' WHERE opportunity_id=$1",
          jobId(0, dialect),
        );
        expect(await writes()).toBe(1);
        expect(await generation()).toBe(before + 1);
        expect(
          (await reader.search({ q: 'rust', limit: 20 })).items.map(
            (item) => item.id,
          ),
        ).toEqual([jobId(0, dialect)]);

        // A filter/facet-only change is a content change too: the cached
        // facets and cursors key on the generation.
        await db.query(
          "UPDATE opportunity_analyses SET work_mode='onsite' WHERE opportunity_id=$1",
          jobId(3, dialect),
        );
        expect(await writes()).toBe(2);
        expect(await generation()).toBe(before + 2);
        await db.query(
          "UPDATE opportunity_analyses SET work_mode='remote' WHERE opportunity_id=$1",
          jobId(3, dialect),
        );
        const settled = await writes();
        const settledGeneration = await generation();

        // A posting that leaves the catalog loses only its own document.
        await db.query(
          "UPDATE opportunities SET status='archived' WHERE id=$1",
          jobId(1, dialect),
        );
        expect((await writes()) - settled).toBe(1);
        expect(await generation()).toBe(settledGeneration + 1);
        expect(
          await scalar(
            'SELECT COUNT(*) FROM public_opportunity_search_documents',
          ),
        ).toBe(11);

        // The rebuild converges a drifted or pre-hash index by diff, bumps the
        // generation once, then goes quiet.
        await db.query(
          "UPDATE public_opportunity_search_documents SET search_document='stale',content_hash=NULL WHERE id=$1",
          jobId(2, dialect),
        );
        await db.query(
          "INSERT INTO public_opportunity_search_documents(id,search_document) VALUES('gone','orphan')",
        );
        const drifted = await writes();
        const driftedGeneration = await generation();
        await ensurePublicSearchSchema(db, dialect);
        expect((await writes()) - drifted).toBe(2);
        expect(await generation()).toBe(driftedGeneration + 1);
        await ensurePublicSearchSchema(db, dialect);
        expect((await writes()) - drifted).toBe(2);
        expect(await generation()).toBe(driftedGeneration + 1);
        expect(
          await scalar(
            "SELECT COUNT(*) FROM public_opportunity_search_documents WHERE search_document='stale' OR id='gone'",
          ),
        ).toBe(0);

        // Unlisting a source removes every document under it; relisting restores them.
        await db.query('UPDATE sources SET public_listing=FALSE');
        expect(
          await scalar(
            'SELECT COUNT(*) FROM public_opportunity_search_documents',
          ),
        ).toBe(0);
        expect((await reader.search({ limit: 20 })).items).toHaveLength(0);
        await db.query('UPDATE sources SET public_listing=TRUE');
        expect(
          await scalar(
            'SELECT COUNT(*) FROM public_opportunity_search_documents',
          ),
        ).toBe(11);
        expect(await generation()).toBe(driftedGeneration + 3);
      });
      it('FTS, filters, facets, cursors, live visibility, private golden isolation, role ACL and benchmark', async () => {
        const { db, seed, reader } = await fixture(dialect);
        await seed(55);
        const batch = await reader.getMany([
          jobId(0, dialect),
          jobId(1, dialect),
          jobId(0, dialect),
        ]);
        expect(batch).toHaveLength(2);
        expect(JSON.stringify(batch)).not.toContain(
          'PRIVATE_SENTINEL_NEVER_PUBLIC',
        );
        expect(await reader.getMany([])).toEqual([]);
        await expect(reader.getMany(['invalid/id'])).rejects.toThrow(
          'Invalid opportunity selection',
        );
        await expect(
          reader.getMany(
            Array.from({ length: 501 }, (_, i) => jobId(i, dialect)),
          ),
        ).rejects.toThrow('Invalid opportunity selection');
        const first = await reader.search({ q: 'postgres', limit: 20 });
        expect(first.items).toHaveLength(20);
        expect(first.total_estimate).toBe(55);
        expect(first.facets.skills).toEqual([
          { value: 'postgresql', label: 'postgresql', count: 55 },
        ]);
        expect(first.next_cursor).toBeTruthy();
        for (const patch of [{ expires: 0 }, { depth: 21 }]) {
          const decoded = JSON.parse(
            Buffer.from(
              first.next_cursor!.split('.')[0],
              'base64url',
            ).toString(),
          );
          const body = Buffer.from(
            JSON.stringify({ ...decoded, ...patch }),
          ).toString('base64url');
          const expired = `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
          await expect(
            reader.search({ q: 'postgres', limit: 20, cursor: expired }),
          ).rejects.toThrow();
        }
        await expect(reader.search({ tenant_id: 'user-a' })).rejects.toThrow();
        expect(
          (await reader.search({ q: 'postgres nonexistentzzzz' })).items,
        ).toHaveLength(0);
        const second = await reader.search({
          q: 'postgres',
          limit: 20,
          cursor: first.next_cursor,
        });
        expect(second.items[0].id).not.toBe(first.items[0].id);
        await expect(
          reader.search({ q: 'python', cursor: first.next_cursor }),
        ).rejects.toThrow();
        await expect(
          reader.search({ q: 'postgres', cursor: `${first.next_cursor}x` }),
        ).rejects.toThrow();
        await expect(
          reader.search({ q: 'one two three four five six seven eight nine' }),
        ).rejects.toThrow();
        expect(
          (
            await reader.search({
              skills: ['postgres'],
              country: ['CA'],
              remote_ok: true,
            })
          ).total_estimate,
        ).toBe(55);
        expect((await reader.search({ country: ['US'] })).items).toHaveLength(
          0,
        );
        await db.query(
          `UPDATE opportunities SET locations='MONTREAL 100%_\\ district' WHERE id=$1`,
          jobId(0, dialect),
        );
        expect(
          (await reader.search({ location: 'montreal 100%_\\' })).items.map(
            (item) => item.id,
          ),
        ).toEqual([jobId(0, dialect)]);
        expect(
          (await reader.search({ location: 'montreal 100' })).items,
        ).toHaveLength(1);
        expect((await reader.search({ location: '%' })).items).toHaveLength(1);
        await expect(reader.search({ salary_min: 1 })).rejects.toThrow();
        expect(
          (
            await reader.search({
              sort: 'salary',
              salary_currency: 'CAD',
              salary_period: 'year',
            })
          ).items,
        ).toHaveLength(20);
        const snapshot = JSON.stringify({
          search: first,
          detail: await reader.get(jobId(0, dialect)),
          facets: await reader.facets({}),
          match: await reader.match({ skills: ['Postgres'] }),
        });
        await db.query(
          `INSERT INTO private_workspace_test VALUES('user-a','PRIVATE_A','apply','PRIVATE_SENTINEL_NEVER_PUBLIC'),('user-b','PRIVATE_B','reject','PRIVATE_SENTINEL_NEVER_PUBLIC')`,
        );
        await db.query(
          `INSERT INTO users VALUES('user-a','PRIVATE_A@example.invalid'),('user-b','PRIVATE_B@example.invalid')`,
        );
        for (const user of ['user-a', 'user-b']) {
          await db.query(
            `INSERT INTO opportunity_recommendation_ranks VALUES($1,$1,$1,'${jobId(0, dialect)}',99)`,
            user,
          );
          await db.query(
            `INSERT INTO decisions VALUES($1,$1,$1,'${jobId(0, dialect)}','PRIVATE_SENTINEL_NEVER_PUBLIC')`,
            user,
          );
          await db.query(
            `INSERT INTO opportunity_assessments VALUES($1,$1,$1,'${jobId(0, dialect)}','PRIVATE_SENTINEL_NEVER_PUBLIC')`,
            user,
          );
        }
        expect(
          JSON.stringify({
            search: await reader.search({ q: 'postgres', limit: 20 }),
            detail: await reader.get(jobId(0, dialect)),
            facets: await reader.facets({}),
            match: await reader.match({ skills: ['Postgres'] }),
          }).replace(/"next_cursor":"[^"]+"/g, '"next_cursor":"CURSOR"'),
        ).toBe(
          snapshot.replace(/"next_cursor":"[^"]+"/g, '"next_cursor":"CURSOR"'),
        );
        expect(
          (await reader.search({ q: 'PRIVATE_SENTINEL_NEVER_PUBLIC' })).items,
        ).toHaveLength(0);
        expect(
          JSON.stringify(
            await db.query(
              'SELECT search_document FROM public_opportunity_search_documents',
            ),
          ),
        ).not.toContain('PRIVATE_SENTINEL');
        await db.query('BEGIN');
        await db.query(
          `UPDATE sources SET public_listing=FALSE WHERE id='source'`,
        );
        expect((await reader.search({ q: 'postgres' })).total_estimate).toBe(0);
        await db.query('ROLLBACK');
        expect((await reader.search({ q: 'postgres' })).total_estimate).toBe(
          55,
        );
        await db.query(
          `UPDATE sources SET public_listing=FALSE WHERE id='source'`,
        );
        expect((await reader.search({ q: 'postgres' })).items).toHaveLength(0);
        expect(await reader.get(jobId(0, dialect))).toBeNull();
        expect((await reader.facets({})).skills).toEqual([]);
        expect((await reader.match({ skills: ['postgres'] })).items).toEqual(
          [],
        );
        expect(await reader.sitemap()).toEqual([]);
        await expect(
          reader.search({
            q: 'postgres',
            limit: 20,
            cursor: first.next_cursor,
          }),
        ).rejects.toThrow();
        expect(
          JSON.stringify(
            await db.query('SELECT * FROM public_opportunity_search_documents'),
          ),
        ).not.toContain('PostgreSQL');
        await db.query(
          `UPDATE sources SET public_listing=TRUE WHERE id='source'`,
        );
        expect((await reader.search({ q: 'postgres' })).total_estimate).toBe(
          55,
        );
        // Terminal status changes must invalidate every shared public surface, even without expires_at.
        for (const status of [
          'closed',
          'expired',
          'archived',
          'reject',
          'rejected',
          'deleted',
          'unrecognized',
          null,
        ]) {
          await db.query(
            'UPDATE opportunities SET status=$1,expires_at=NULL',
            status,
          );
          expect((await reader.search({ q: 'postgres' })).items).toHaveLength(
            0,
          );
          expect(await reader.get(jobId(0, dialect))).toBeNull();
          expect((await reader.facets({})).skills).toEqual([]);
          expect((await reader.match({ skills: ['postgres'] })).items).toEqual(
            [],
          );
          expect(await reader.sitemap()).toEqual([]);
          await db.query("UPDATE opportunities SET status='found'");
          expect((await reader.search({ q: 'postgres' })).total_estimate).toBe(
            55,
          );
        }
        for (const status of [
          'found',
          'recommended',
          'apply',
          'applied',
          'interviewing',
          'offer',
          'maybe',
          'needs_input',
          'active',
          'new',
        ]) {
          await db.query('UPDATE opportunities SET status=$1', status);
          expect((await reader.search({ q: 'postgres' })).total_estimate).toBe(
            55,
          );
        }
        // Use the production CAS writer: summaries persist as arrays, not fixture-only objects.
        const sourceContent = {
          title: 'PostgreSQL Engineer',
          descriptionRaw: 'PostgreSQL is required.',
          requiredSkills: 'PostgreSQL',
        };
        const identity = {
          id: jobId(0, dialect),
          sourceContentJson: JSON.stringify(sourceContent),
          sourceContentFingerprint:
            fingerprintOpportunitySourceContent(sourceContent),
          sourceContentVersion: 2,
        };
        await db.query(
          'UPDATE opportunities SET source_content_json=$1,source_content_fingerprint=$2,source_content_version=2 WHERE id=$3',
          identity.sourceContentJson,
          identity.sourceContentFingerprint,
          identity.id,
        );
        const published = await publishOpportunityAnalysis(
          db as never,
          identity,
          {
            ...deterministicOpportunityAnalysis(identity),
            status: 'enriched',
            summaryBullets: [
              'Build reliable services',
              'Maintain PostgreSQL systems',
            ],
          },
        );
        expect(published.summaryBullets).toEqual([
          'Build reliable services',
          'Maintain PostgreSQL systems',
        ]);
        const detail = await reader.get(identity.id);
        expect(detail?.summary_bullets).toEqual(published.summaryBullets);
        expect(
          publicJobPosting(detail!, 'https://example.test').description,
        ).toBe('Build reliable services\nMaintain PostgreSQL systems');
        await db.query(
          `UPDATE opportunity_analyses SET normalized_title='Rust Developer',skill_slugs_json='["rust"]',summary_json='[]' WHERE opportunity_id='${jobId(0, dialect)}'`,
        );
        expect((await reader.search({ q: 'rust' })).items[0]?.id).toBe(
          jobId(0, dialect),
        );
        let benchmarkDb = db;
        if (dialect === 'postgres') {
          await db.query(
            `DO $$ BEGIN IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='search_test_public') THEN CREATE ROLE search_test_public LOGIN; END IF; END $$`,
          );
          await db.query('GRANT USAGE ON SCHEMA public TO search_test_public');
          await db.query(
            'GRANT SELECT ON jobgeni_public_catalog_v1,jobgeni_public_search_v1,jobgeni_public_browse_v1,jobgeni_public_search_state_v1 TO search_test_public',
          );
          await db.query(
            'GRANT EXECUTE ON FUNCTION consume_public_search_quota(integer),search_public_catalog(tsquery) TO search_test_public',
          );
          await db.query('ALTER ROLE search_test_public LOGIN');
          await db.query(
            "ALTER ROLE search_test_public SET statement_timeout='500ms'",
          );
          const roleUrl = new URL(pgUrl!);
          roleUrl.username = 'search_test_public';
          roleUrl.password = '';
          roleUrl.searchParams.set('statement_timeout', '500');
          const restricted = (await resolveDatabase({
            type: 'postgres',
            url: roleUrl.href,
            max: 1,
          })) as unknown as PublicDatabase;
          expect(
            JSON.stringify(await restricted.query('SHOW statement_timeout')),
          ).toContain('500ms');
          benchmarkDb = restricted;
          const restrictedReader = createPublicSearchReader(
            restricted,
            'postgres',
            secret,
          );
          expect(
            (await restrictedReader.search({ q: 'postgres' })).items.length,
          ).toBeGreaterThan(0);
          await expect(
            restricted.query('SELECT * FROM private_workspace_test'),
          ).rejects.toThrow();
          await expect(
            restricted.query('SELECT * FROM opportunities'),
          ).rejects.toThrow();
          await expect(
            restricted.query('DELETE FROM jobgeni_public_search_v1'),
          ).rejects.toThrow();
          for (const table of [
            'users',
            'opportunity_recommendation_ranks',
            'decisions',
            'opportunity_assessments',
          ])
            await expect(
              restricted.query(`SELECT * FROM ${table}`),
            ).rejects.toThrow();
          const quota = await Promise.all(
            Array.from({ length: 61 }, () =>
              restricted.query(
                'SELECT consume_public_search_quota(10) AS remaining',
              ),
            ),
          );
          const remaining = quota.map((result) =>
            Number(
              (Array.isArray(result) ? result[0] : result.rows?.[0])?.remaining,
            ),
          );
          expect(remaining.at(-1)).toBe(0);
          expect(remaining[59]).toBe(1);
        }
        if (process.env.PUBLIC_SEARCH_BENCHMARK === '1') {
          await db.query('BEGIN');
          await seed(10000, 55);
          await db.query('COMMIT');
          if (dialect === 'postgres') await db.query('ANALYZE');
          console.log(`seeded10000 ${dialect}`);
          if (dialect === 'postgres') {
            const plan = await db.query(
              "EXPLAIN SELECT d.id FROM public_opportunity_search_documents d WHERE d.search_vector @@ plainto_tsquery('english','rust') AND EXISTS(SELECT 1 FROM jobgeni_public_catalog_v1 c WHERE c.id=CAST(d.id AS UUID))",
            );
            expect(JSON.stringify(plan)).toContain(
              'idx_public_opportunity_search_vector',
            );
            if (process.env.PUBLIC_SEARCH_EVIDENCE_DIR)
              writeFileSync(
                join(
                  process.env.PUBLIC_SEARCH_EVIDENCE_DIR,
                  'pg-gin-plan.json',
                ),
                JSON.stringify(plan),
              );
          }
          const statementMs: number[] = [];
          const benchmarkReader = createPublicSearchReader(
            {
              query: async (sql, ...values) => {
                const started = performance.now();
                try {
                  return await benchmarkDb.query(sql, ...values);
                } finally {
                  statementMs.push(performance.now() - started);
                }
              },
            },
            dialect,
            secret,
          );
          const timings = [];
          for (let i = 0; i < 25; i++) {
            const start = performance.now();
            await benchmarkReader.search({ q: 'postgres', limit: 20 });
            timings.push(performance.now() - start);
          }
          const cold = timings[0];
          timings.sort((a, b) => a - b);
          const p95 = timings[Math.floor(timings.length * 0.95)];
          console.log(
            JSON.stringify({
              benchmark: 'public-search-10000',
              dialect,
              samples: timings.length,
              p95_ms: p95,
            }),
          );
          if (process.env.PUBLIC_SEARCH_EVIDENCE_DIR) {
            mkdirSync(process.env.PUBLIC_SEARCH_EVIDENCE_DIR, {
              recursive: true,
            });
            writeFileSync(
              join(
                process.env.PUBLIC_SEARCH_EVIDENCE_DIR,
                `benchmark-${dialect}.json`,
              ),
              JSON.stringify({
                dialect,
                count: 10000,
                samples: 25,
                cold_ms: cold,
                max_statement_ms: Math.max(...statementMs),
                p95_ms: p95,
              }),
            );
          }
          expect(p95).toBeLessThan(100);
        }
      }, 120000);
    },
  );
it.runIf(Boolean(pgUrl))(
  'searches 13,000 public jobs under the PostgreSQL reader timeout',
  async () => {
    const { db } = await fixture('postgres');
    await db.query(
      'CREATE TABLE evaluation_scores (opportunity_id text, source_content_fingerprint text, updated_at timestamptz, score integer)',
    );
    await db.query(
      'CREATE TABLE applications (opportunity_id text, updated_at timestamptz)',
    );
    await db.query(
      'CREATE TABLE source_crawl_items (source_crawl_id text, outcome text)',
    );
    await ensureOpportunityListQueryIndexes(db as never);
    await db.query(`INSERT INTO companies (id,name)
    SELECT md5('company-' || n)::uuid, 'Synthetic Company ' || n
    FROM generate_series(1,825) n`);
    await db.query(`INSERT INTO opportunity_analyses
    (id,opportunity_id,source_content_fingerprint,source_content_version,analysis_version,status,normalized_title,skills_json,requirements_json)
    SELECT md5('analysis-' || n)::uuid, md5('job-' || n)::uuid, 'fp', 1,
      'opportunity-analysis/v1', 'deterministic',
      CASE WHEN n % 10 = 0 THEN 'PostgreSQL Engineer' ELSE 'Platform Engineer' END,
      '[]', '[]'
    FROM generate_series(1,13000) n`);
    await db.query(`INSERT INTO opportunities
    (id,source_id,company_id,title,posting_url,status,posted_at,current_analysis_id,source_content_fingerprint,source_content_version)
    SELECT md5('job-' || n)::uuid, 'source',
      CASE WHEN n % 20 = 0 THEN 'legacy-company' ELSE md5('company-' || (1 + n % 825))::uuid::text END,
      'PostgreSQL Engineer', 'https://example.test/job/' || n, 'active',
      '2026-10-07T00:00:00Z', md5('analysis-' || n)::uuid, 'fp', 1
    FROM generate_series(1,13000) n`);
    await db.query(`UPDATE opportunities SET expires_at=CURRENT_TIMESTAMP+interval '1 day'
      WHERE id IN (SELECT id FROM opportunities ORDER BY id LIMIT 619)`);
    await db.query('ANALYZE');

    await db.query(`DO $$ BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='search_test_public') THEN
      CREATE ROLE search_test_public LOGIN;
    END IF;
  END $$`);
    await db.query('GRANT USAGE ON SCHEMA public TO search_test_public');
    await db.query(
      'GRANT SELECT ON jobgeni_public_search_v1 TO search_test_public',
    );
    await db.query(
      'GRANT EXECUTE ON FUNCTION search_public_catalog(tsquery) TO search_test_public',
    );
    await db.query(
      "ALTER ROLE search_test_public SET statement_timeout='500ms'",
    );
    await ensurePublicSearchSchema(db, 'postgres');
    const roleUrl = new URL(pgUrl!);
    roleUrl.username = 'search_test_public';
    roleUrl.password = '';
    roleUrl.searchParams.set('statement_timeout', '500');
    const restricted = await resolveDatabase(
      { type: 'postgres', url: roleUrl.href, max: PUBLIC_SEARCH_POOL_MAX },
      { dbid: 'public-search-362-cold-concurrency' },
    );
    expect(
      JSON.stringify(await restricted.query('SHOW statement_timeout')),
    ).toContain('500ms');
    // Also verify the release installed the index: a different plan on a fast
    // test machine could otherwise hide the regression.
    const index = await db.query(
      "SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'idx_companies_id_text'",
    );
    expect(JSON.stringify(index)).toContain('(id)::text');
    const statements: string[] = [];
    let rejectMetadata = false;
    const reader = createPublicSearchReader(
      {
        query: async (sql, ...values) => {
          statements.push(sql);
          if (rejectMetadata && sql.includes('candidates AS MATERIALIZED')) {
            throw new Error('Simulated metadata query failure');
          }
          return restricted.query(sql, ...values);
        },
      },
      'postgres',
      secret,
    );
    const plan = await restricted.query(
      'EXPLAIN (FORMAT JSON) SELECT count(*) FROM jobgeni_public_browse_v1',
    );
    expect(JSON.stringify(plan)).not.toMatch(
      /companies|jobgeni_public_catalog_v1/,
    );
    expect(JSON.stringify(plan).match(/"Join Type":"Full"/gu)).toHaveLength(2);
    const statePlan = await restricted.query(
      'EXPLAIN (FORMAT JSON) SELECT generation,next_expiry FROM jobgeni_public_search_state_v1',
    );
    expect(JSON.stringify(statePlan)).toContain(
      'public_search_opportunity_expiry',
    );
    const browse = await reader.search({ limit: 20 });
    expect(browse.total_estimate).toBe(13000);
    expect(browse.items).toHaveLength(20);
    expect(
      statements.filter((sql) => sql.includes('candidates AS MATERIALIZED')),
    ).toHaveLength(1);
    statements.length = 0;
    expect(await reader.search({ limit: 20 })).toEqual(browse);
    expect(statements).toEqual([
      'SELECT generation, next_expiry FROM jobgeni_public_search_state_v1',
    ]);

    const filtered = await reader.search({ q: 'postgresql', limit: 20 });
    expect(filtered.total_estimate).toBe(1300);
    expect(filtered.items).toHaveLength(20);
    statements.length = 0;
    const concurrent = await Promise.all([
      reader.search({ limit: 19, q: 'platform' }),
      reader.search({ limit: 18, q: 'engineer' }),
      reader.search({ limit: 17, q: 'synthetic' }),
      reader.search({ limit: 16, q: 'platform' }),
    ]);
    expect(concurrent.map((page) => page.total_estimate)).toEqual([
      11700, 13000, 12350, 11700,
    ]);
    expect(
      statements.filter((sql) => sql.includes('candidates AS MATERIALIZED')),
    ).toHaveLength(3);

    // Failure rejects and leaves the equivalent cold query retryable.
    rejectMetadata = true;
    await expect(reader.facets({ q: 'platform engineer' })).rejects.toThrow(
      'Simulated metadata query failure',
    );
    rejectMetadata = false;
    const ranked = await reader.search({ q: 'platform engineer', limit: 20 });
    expect(ranked.total_estimate).toBe(11700);
    expect(ranked.next_cursor).not.toBeNull();
    const nextRanked = await reader.search({
      q: 'platform engineer',
      limit: 20,
      cursor: ranked.next_cursor,
    });
    // All matching postings have equal cover density and posted date in
    // this fixture. Preserve the existing ID tie break across both pages.
    const expectedRanks =
      await db.query(`SELECT CAST(md5('job-' || n)::uuid AS TEXT) AS id
      FROM generate_series(1,13000) n WHERE n % 10 <> 0 ORDER BY id DESC LIMIT 40`);
    const expectedRows = Array.isArray(expectedRanks)
      ? expectedRanks
      : expectedRanks.rows;
    expect(
      [...ranked.items, ...nextRanked.items].map((item) => item.id),
    ).toEqual(expectedRows?.map((item) => item.id));

    const stateQuery =
      'SELECT generation,next_expiry FROM jobgeni_public_search_state_v1';
    const visibleExpiry = await restricted.query(stateQuery);
    // Enough earlier hidden rows to exhaust the indexed prefix. None may
    // become the public deadline, and the later public deadline isn't lost.
    await db.query(
      "INSERT INTO sources(id,public_listing,is_active) VALUES('hidden-expiries',FALSE,TRUE)",
    );
    await db.query(`INSERT INTO opportunities(id,source_id,status,expires_at)
      SELECT md5('hidden-expiry-' || n)::uuid,'hidden-expiries','active',
        CURRENT_TIMESTAMP+interval '1 hour' FROM generate_series(1,160) n`);
    await db.query('ANALYZE opportunities');
    expect((await restricted.query(stateQuery)).rows).toEqual(
      visibleExpiry.rows,
    );

    const scalar = async (sql: string) => {
      const result = await restricted.query(sql);
      return Number(Object.values(result.rows[0])[0]);
    };
    expect(await scalar('SELECT count(*) FROM jobgeni_public_browse_v1')).toBe(
      await scalar('SELECT count(*) FROM jobgeni_public_search_v1'),
    );
    await expect(
      restricted.query(
        'SELECT browse_projection FROM public_opportunity_search_documents LIMIT 1',
      ),
    ).rejects.toThrow(/permission denied/u);
    await db.query(
      'REVOKE SELECT ON jobgeni_public_search_v1 FROM search_test_public',
    );
    expect(await scalar('SELECT count(*) FROM jobgeni_public_browse_v1')).toBe(
      0,
    );
    await db.query(
      'GRANT SELECT ON jobgeni_public_search_v1 TO search_test_public',
    );

    // A legacy writer does not provide browse_projection. The document
    // trigger reconstructs it from the approved view, never writer input.
    await db.query(`UPDATE public_opportunity_search_documents SET
      content_hash='legacy-writer-stamp',browse_projection=NULL
      WHERE id=md5('job-1')::uuid::text`);
    expect(await scalar('SELECT count(*) FROM jobgeni_public_browse_v1')).toBe(
      13000,
    );
    // A concurrent legacy refresh can leave a document for a withdrawn analysis.
    // The live analysis gate must reject it even with matching identity stamps.
    await db.query(`CREATE TEMP TABLE old_search_doc AS SELECT id,search_document,content_hash,browse_projection
      FROM public_opportunity_search_documents WHERE id=md5('job-10')::uuid::text`);
    await db.query(
      "UPDATE opportunity_analyses SET status='failed' WHERE opportunity_id=md5('job-10')::uuid",
    );
    await db.query(`INSERT INTO public_opportunity_search_documents(id,search_document,content_hash,browse_projection)
      SELECT * FROM old_search_doc`);
    expect(await scalar('SELECT count(*) FROM jobgeni_public_browse_v1')).toBe(
      12999,
    );
    expect(
      await scalar(
        "SELECT count(*) FROM search_public_catalog(plainto_tsquery('english','postgresql'))",
      ),
    ).toBe(1299);
    // Stale current-analysis identity must hide a retained document even
    // when it still carries previous public projection data.
    await db.query(`UPDATE public_opportunity_search_documents
      SET browse_projection=browse_projection || '{"analysis_id":"stale"}'::jsonb
      WHERE id=md5('job-1')::uuid::text`);
    expect(await scalar('SELECT count(*) FROM jobgeni_public_browse_v1')).toBe(
      12998,
    );
    await db.query("UPDATE sources SET public_listing=FALSE WHERE id='source'");
    expect(await scalar('SELECT count(*) FROM jobgeni_public_browse_v1')).toBe(
      0,
    );
  },
  30_000,
);

it.runIf(Boolean(pgUrl))(
  'retains newer indexed content when PostgreSQL reconciliation races an analysis update',
  async () => {
    const { db, seed } = await fixture('postgres');
    await seed(1);
    const id = jobId(0, 'postgres');
    const database = await resolveDatabase(
      { type: 'postgres', url: pgUrl!, max: 2 },
      { dbid: 'public-search-backfill-race' },
    );
    if (!database.acquireSession) throw new Error('Pinned sessions required');
    const publisher = await database.acquireSession();
    const backfill = await database.acquireSession();
    // Force reconciliation to rebuild a row while the publisher holds its lock.
    await db.query(
      'UPDATE public_opportunity_search_documents SET browse_projection=NULL WHERE id=$1',
      id,
    );
    let reconciliation: Promise<number> | undefined;
    try {
      await publisher.query('BEGIN');
      await publisher.query(
        'SELECT id FROM public_opportunity_search_documents WHERE id=$1 FOR UPDATE',
        [id],
      );
      const backend = await backfill.query('SELECT pg_backend_pid() AS pid');
      reconciliation = reconcilePublicSearchDocuments(
        {
          query: async (sql) => backfill.query(sql),
        },
        'postgres',
      );
      // Wait for the backfill to read its old snapshot and block on the lock.
      await vi.waitFor(
        async () => {
          const activity = await publisher.query(
            'SELECT pg_backend_pid()=ANY(pg_blocking_pids($1)) AS waiting',
            [backend.rows[0]?.pid],
          );
          expect(activity.rows[0]?.waiting).toBe(true);
        },
        { timeout: 3000 },
      );
      await publisher.query(
        "UPDATE opportunity_analyses SET work_mode='onsite' WHERE opportunity_id=$1",
        [id],
      );
      await publisher.query('COMMIT');
      expect(await reconciliation).toBe(0);
      const browse = await publisher.query(
        'SELECT work_mode FROM jobgeni_public_browse_v1 WHERE id=$1',
        [id],
      );
      expect(browse.rows[0]?.work_mode).toBe('onsite');
    } finally {
      await publisher.query('ROLLBACK');
      await reconciliation?.catch(() => undefined);
      await publisher.release();
      await backfill.release();
    }
  },
);

it.runIf(Boolean(pgUrl))(
  'invalidates cached PostgreSQL pages, facets and cursors at expiry without a writer',
  async () => {
    const { db, seed, reader } = await fixture('postgres');
    await seed(3);
    const expiring = jobId(2, 'postgres');
    await db.query(
      "UPDATE opportunities SET expires_at=clock_timestamp()+interval '2 seconds' WHERE id=$1",
      expiring,
    );
    const first = await reader.search({ limit: 2 });
    expect(first.items[0]?.id).toBe(expiring);
    expect(first.total_estimate).toBe(3);
    expect(first.facets.skills[0]?.count).toBe(3);
    expect(first.next_cursor).not.toBeNull();
    const generation = await db.query(
      'SELECT generation FROM public_search_generation',
    );
    await vi.waitFor(
      async () => {
        const page = await reader.search({ limit: 2 });
        expect(page.total_estimate).toBe(2);
        expect(page.items.some((item) => item.id === expiring)).toBe(false);
        expect(page.facets.skills[0]?.count).toBe(2);
      },
      { timeout: 5000 },
    );
    expect(
      await db.query('SELECT generation FROM public_search_generation'),
    ).toEqual(generation);
    expect(await reader.get(expiring)).toBeNull();
    await expect(
      reader.search({ limit: 2, cursor: first.next_cursor }),
    ).rejects.toThrow('Expired cursor');
  },
);

it.runIf(Boolean(pgUrl))(
  'keeps the public state query available during read-only monitor readiness while legacy initialization blocks it',
  async () => {
    const { seed } = await fixture('postgres');
    await seed(1);
    const database = await resolveDatabase(
      { type: 'postgres', url: pgUrl ?? '', max: 3 },
      { dbid: 'public-search-monitor-lock-regression' },
    );
    if (!database.acquireSession) throw new Error('Pinned sessions required');
    const blocker = await database.acquireSession();
    const monitor = await database.acquireSession();
    const publicReader = await database.acquireSession();
    const stateQuery =
      'SELECT generation,next_expiry FROM public.jobgeni_public_search_state_v1';
    let legacyInitialization: Promise<unknown> | undefined;
    try {
      await blocker.query('BEGIN');
      // A prior public reader holds ACCESS SHARE on the state view.
      await blocker.query(stateQuery);
      const definition = await blocker.query(
        "SELECT pg_get_viewdef('public.jobgeni_public_search_state_v1'::regclass, TRUE) AS body",
      );
      const backend = await monitor.query('SELECT pg_backend_pid() AS pid');
      await monitor.query('BEGIN');
      // Legacy ensurePublicSearchSchema unconditionally replaces this view.
      // Even an unchanged definition queues ACCESS EXCLUSIVE and stalls readers.
      legacyInitialization = monitor
        .query(
          `CREATE OR REPLACE VIEW public.jobgeni_public_search_state_v1 WITH (security_barrier=true) AS ${definition.rows[0]?.body}`,
        )
        .then(
          () => undefined,
          (error: unknown) => error,
        );
      await vi.waitFor(
        async () => {
          const activity = await blocker.query(
            'SELECT pg_backend_pid()=ANY(pg_blocking_pids($1)) AS waiting',
            [backend.rows[0]?.pid],
          );
          expect(activity.rows[0]?.waiting).toBe(true);
        },
        { timeout: 3000 },
      );
      await publicReader.query("SET statement_timeout='500ms'");
      await expect(publicReader.query(stateQuery)).rejects.toThrow(
        /statement timeout/,
      );
      await blocker.query('SELECT pg_cancel_backend($1)', [
        backend.rows[0]?.pid,
      ]);
      await legacyInitialization;
      await monitor.query('ROLLBACK');

      // Keep the original blocker in place: only replace migration with the
      // monitor's catalog/shape checks, with PostgreSQL enforcing no writes.
      await monitor.query('BEGIN READ ONLY');
      const monitorDb = {
        query: (sql: string, ...values: unknown[]) =>
          monitor.query(sql, values),
      };
      expect(await publicSearchSchemaReady(monitorDb)).toBe(true);
      const state = await publicReader.query(stateQuery);
      expect(state.rows).toHaveLength(1);
    } finally {
      await blocker.query('ROLLBACK');
      await legacyInitialization;
      await monitor.query('ROLLBACK');
      await Promise.all([
        blocker.release(),
        monitor.release(),
        publicReader.release(),
      ]);
    }
  },
  15_000,
);

it.runIf(Boolean(pgUrl))(
  'rejects stale public-search schemas read-only and lets the explicit migration repair them',
  async () => {
    const { db } = await fixture('postgres');
    const database = await resolveDatabase(
      { type: 'postgres', url: pgUrl ?? '', max: 1 },
      { dbid: 'public-search-monitor-readiness' },
    );
    if (!database.acquireSession) throw new Error('Pinned sessions required');
    const monitor = await database.acquireSession();
    const monitorDb = {
      query: (sql: string, ...values: unknown[]) => monitor.query(sql, values),
    };
    try {
      await monitor.query('SET default_transaction_read_only=on');
      expect(await publicSearchSchemaReady(monitorDb)).toBe(true);
      for (const staleSchema of [
        'DROP VIEW public.jobgeni_public_search_state_v1',
        'DROP TRIGGER public_search_opportunities_refresh ON public.opportunities',
        'DROP INDEX public.idx_public_opportunity_search_vector',
        'DROP FUNCTION public.search_public_catalog(tsquery)',
      ]) {
        await db.query(staleSchema);
        expect(await publicSearchSchemaReady(monitorDb)).toBe(false);
        await ensurePublicSearchSchema(db, 'postgres');
        expect(await publicSearchSchemaReady(monitorDb)).toBe(true);
      }
      // Existing objects with an obsolete reader shape must also fail closed.
      await db.query('DROP VIEW public.jobgeni_public_search_state_v1');
      await db.query(
        'CREATE VIEW public.jobgeni_public_search_state_v1 AS SELECT generation FROM public.public_search_generation',
      );
      expect(await publicSearchSchemaReady(monitorDb)).toBe(false);
      await ensurePublicSearchSchema(db, 'postgres');
      expect(await publicSearchSchemaReady(monitorDb)).toBe(true);
    } finally {
      await monitor.release();
    }
  },
  15_000,
);

it('public modules do not import private services or raw private objects', () => {
  const root = join(process.cwd(), 'src/lib/server/public-search');
  for (const name of readdirSync(root).filter(
    (n) => n.endsWith('.ts') && !n.includes('.spec.'),
  )) {
    const source = readFileSync(join(root, name), 'utf8');
    expect(source).not.toMatch(
      /from\s+['"][^'"]*(private-workspace|opportunity-assessment-store|opportunity-recommendation-|resume-data|objects\/)/,
    );
  }
});
