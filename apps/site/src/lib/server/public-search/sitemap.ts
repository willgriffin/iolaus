import { listPublicSitemapEntries } from './index.js';

export type SitemapRows = Awaited<ReturnType<typeof listPublicSitemapEntries>>;

const FRESH_MS = 5 * 60_000;
/** Beyond this age a failed refresh is an error, not a frozen 200. */
const MAX_STALE_MS = 60 * 60_000;
let lastGood: { rows: SitemapRows; at: number } | null = null;
let inFlight: Promise<SitemapRows> | null = null;

/** Resets the snapshot and in-flight state; for tests. */
export function resetSitemapCache() {
  lastGood = null;
  inFlight = null;
}

async function refresh(): Promise<SitemapRows> {
  try {
    const rows = await listPublicSitemapEntries();
    lastGood = { rows, at: Date.now() };
    return rows;
  } catch (cause) {
    const age = lastGood ? Date.now() - lastGood.at : null;
    console.error(
      'sitemap refresh failed',
      cause instanceof Error ? cause.name : typeof cause,
      age === null ? 'no snapshot' : `snapshot age ${Math.round(age / 1000)}s`,
    );
    if (lastGood && age !== null && age < MAX_STALE_MS) return lastGood.rows;
    throw cause;
  } finally {
    inFlight = null;
  }
}

/** Concurrent callers share one refresh; failures ride a bounded stale snapshot. */
export function loadSitemapRows(): Promise<SitemapRows> {
  if (lastGood && Date.now() - lastGood.at < FRESH_MS)
    return Promise.resolve(lastGood.rows);
  inFlight ??= refresh();
  return inFlight;
}
