import { randomUUID } from 'node:crypto';
import { resolveDatabase } from '@happyvertical/smrt-core';
import { afterAll, describe, expect, it } from 'vitest';
import { getDbConfig } from './db.js';
import { crawlOpportunitySource } from './opportunity-source-crawler.js';
import { getCollection } from './smrt.js';

// Opt-in: a whole crawl through the SQL accounting writer, against a migrated
// disposable PostgreSQL database named by DATABASE_URL. It writes a source, a
// company and a few opportunities under a board name of its own and removes
// them afterwards.
const runPostgresCoverage = process.env.SOURCE_CRAWL_ACCOUNTING_DB === '1';

const board = `roundtrips${randomUUID().replaceAll('-', '').slice(0, 12)}`;
const boardUrl = `https://boards.greenhouse.io/${board}`;

function job(id: number) {
  return {
    absolute_url: `${boardUrl}/jobs/${id}`,
    content: `<p>Build platform systems, role ${id}.</p>`,
    id,
    location: { name: 'Remote' },
    title: `Platform Engineer ${id}`,
  };
}

function boardFetch(jobs: ReturnType<typeof job>[]) {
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
      return new Response(
        '<a href="https://roundtrips.example/">Round Trips Example</a>',
        { headers: { 'content-type': 'text/html' }, status: 200 },
      );
    }
    return new Response('not found', { status: 404 });
  };
}

describe.runIf(runPostgresCoverage)(
  'a whole source crawl through the SQL accounting writer',
  () => {
    let sourceId = '';

    afterAll(async () => {
      if (!sourceId) return;
      const database = await resolveDatabase(getDbConfig());
      await database.query(
        `DELETE FROM source_crawl_items WHERE source_crawl_id IN (
           SELECT CAST(id AS TEXT) FROM source_crawls WHERE source_id = ?)`,
        [sourceId],
      );
      await database.query('DELETE FROM source_crawls WHERE source_id = ?', [
        sourceId,
      ]);
      await database.query('DELETE FROM opportunities WHERE source_id = ?', [
        sourceId,
      ]);
      await database.query('DELETE FROM sources WHERE url LIKE ?', [
        `%${board}%`,
      ]);
    });

    it('accounts for created and then unchanged postings, and reports each accounting step', async () => {
      const sources = await getCollection('Source');
      const source = (await sources.create({
        isActive: true,
        name: 'Round trips board',
        provider: 'greenhouse',
        sourceRole: 'root',
        type: 'job_board',
        url: boardUrl,
      })) as unknown as { id: string; save: () => Promise<void> };
      await source.save();
      sourceId = String(source.id);
      const jobs = [1, 2, 3, 4].map((id) => job(id));
      const database = await resolveDatabase(getDbConfig());
      const rowsOf = async (crawlOrdinal: number) => {
        const crawls = await database.query(
          `SELECT CAST(id AS TEXT) AS id, status,
                  attempt_count::integer AS attempt_count,
                  terminal_count::integer AS terminal_count,
                  pending_count::integer AS pending_count,
                  new_opportunity_count::integer AS new_opportunity_count,
                  reused_count::integer AS reused_count
           FROM source_crawls WHERE source_id = ? ORDER BY started_at`,
          [sourceId],
        );
        const crawl = crawls.rows[crawlOrdinal];
        const items = await database.query(
          `SELECT attempt_key, outcome, status, terminal_at IS NOT NULL AS terminal,
                  opportunity_id IS NOT NULL AS attributed, canonical_url,
                  intelligence_enqueue_status
           FROM source_crawl_items WHERE source_crawl_id = ?
           ORDER BY CAST(attempt_key AS INTEGER)`,
          [crawl.id],
        );
        return { crawl, items: items.rows };
      };

      const first = await crawlOpportunitySource(source as never, {
        fetchImpl: boardFetch(jobs) as never,
        intelligenceEnqueueCap: 0,
        // Board reconciliation is not what this covers.
        reconcileSourceBoard: (async () => undefined) as never,
      });
      expect(first).toMatchObject({ candidates: 4, created: 4, errors: [] });
      const created = await rowsOf(0);
      expect(created.crawl).toMatchObject({
        attempt_count: 4,
        new_opportunity_count: 4,
        pending_count: 0,
        status: 'completed',
        terminal_count: 4,
      });
      expect(created.items.map((item) => item.outcome)).toEqual(
        Array.from({ length: 4 }, () => 'created'),
      );

      // Every posting is known now. A clock that never moves makes only the
      // first posting due a recount, so the rest take the short path.
      const second = await crawlOpportunitySource(source as never, {
        accountingRecountClock: () => 0,
        fetchImpl: boardFetch(jobs) as never,
        intelligenceEnqueueCap: 0,
        // Board reconciliation is not what this covers.
        reconcileSourceBoard: (async () => undefined) as never,
      });
      expect(second).toMatchObject({ candidates: 4, errors: [], reused: 4 });
      const reused = await rowsOf(1);
      expect(reused.crawl).toMatchObject({
        attempt_count: 4,
        new_opportunity_count: 0,
        pending_count: 0,
        reused_count: 4,
        status: 'completed',
        terminal_count: 4,
      });
      for (const [index, item] of reused.items.entries()) {
        expect(item).toMatchObject({
          attributed: true,
          canonical_url: jobs[index].absolute_url,
          outcome: 'reused',
          status: 'duplicate',
          terminal: true,
        });
        expect(item.intelligence_enqueue_status).not.toBe('ineligible');
      }

      const steps = second.timing?.accounting;
      // Per unchanged posting: create, intent and finalize, one transaction
      // each, with the lock and one write inside.
      expect(steps).toMatchObject({
        create: { statements: 8, transactions: 4 },
        created: { statements: 0, transactions: 0 },
        finalize: { statements: 6, transactions: 3 },
        finalizeRecount: { statements: 4, transactions: 1 },
        intent: { statements: 8, transactions: 4 },
        prepare: { statements: 0, transactions: 0 },
        reconcile: { statements: 3, transactions: 1 },
      });
      console.info(
        `accounting steps for 4 unchanged postings: ${JSON.stringify(steps)}`,
      );
    });
  },
);
