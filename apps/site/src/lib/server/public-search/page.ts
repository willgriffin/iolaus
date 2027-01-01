import { error } from '@sveltejs/kit';
import { isSharedHosted } from '../app-config.js';
import {
  logPublicCatalogFailure,
  logPublicCatalogRefusal,
} from './failure-log.js';
import { consumePublicSearchBudget, PublicSearchError } from './index.js';

/** The request's verified session, as the hook left it. */
interface PublicPageLocals {
  user?: unknown;
  workspaceSubject?: unknown;
}

/**
 * A visitor the session hook verified and gave a workspace. An invalid or
 * expired session leaves neither value, so it counts as anonymous.
 */
function isSignedIn(locals: PublicPageLocals | undefined): boolean {
  return Boolean(locals?.user && locals.workspaceSubject);
}

/**
 * Gate a public catalog page. Anonymous visitors spend the shared anonymous
 * budget; a signed-in visitor does not (#467). Pass `locals` only from a
 * page a person opens: the sitemap, the JSON API and the MCP app always
 * spend the budget.
 */
export async function preparePublicPage(
  setHeaders: (headers: Record<string, string>) => void,
  cost = 3,
  locals?: PublicPageLocals,
) {
  setHeaders({ 'cache-control': 'private, no-store' });
  if (!isSharedHosted() || process.env.IOLAUS_PUBLIC_SEARCH_ENABLED !== 'true')
    error(404, 'Public catalog is not enabled.');
  if (isSignedIn(locals)) return;
  try {
    await consumePublicSearchBudget(cost);
  } catch (cause) {
    const status = cause instanceof PublicSearchError ? cause.status : 503;
    logPublicCatalogFailure('page', status, cause);
    if (status === 429) logPublicCatalogRefusal('page', cause);
    error(status, 'Public catalog unavailable.');
  }
}
