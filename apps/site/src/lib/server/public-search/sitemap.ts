import { listPublicSitemapEntries } from './index.js';

export type SitemapRows = Awaited<ReturnType<typeof listPublicSitemapEntries>>;

const FRESH_MS = 5 * 60_000;
let lastGood: { rows: SitemapRows; at: number } | null = null;

/** Resets the last-good cache; for tests. */
export function resetSitemapCache() {
  lastGood = null;
}

export async function loadSitemapRows(): Promise<SitemapRows> {
  if (lastGood && Date.now() - lastGood.at < FRESH_MS) return lastGood.rows;
  try {
    const rows = await listPublicSitemapEntries();
    lastGood = { rows, at: Date.now() };
    return rows;
  } catch (cause) {
    // Serve the last good catalog snapshot through a transient read failure.
    if (lastGood) return lastGood.rows;
    throw cause;
  }
}
