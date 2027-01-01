import { isSharedHosted } from './app-config.js';
import {
  type PublishedCanonicalRefreshResult,
  refreshPublishedCanonicalResumeAsset,
} from './resume-admin.js';

export const DEFAULT_CANONICAL_REFRESH_DEBOUNCE_MS = 1500;

export type ResumeSourceActionResult = {
  canonicalRefresh?: {
    assetId: string;
    updatedApplications: number;
  };
  error?: string;
  message?: string;
  ok: boolean;
  warning?: string;
};

let queuedCanonicalRefreshTimer: ReturnType<typeof setTimeout> | null = null;
let canonicalRefreshInFlight = false;
let canonicalRefreshRequestedDuringFlight = false;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function refreshSummary(refresh: PublishedCanonicalRefreshResult) {
  return {
    assetId: String(refresh.asset.id ?? ''),
    updatedApplications: refresh.updatedApplications,
  };
}

export async function withPublishedCanonicalRefresh<
  T extends ResumeSourceActionResult,
>(result: T): Promise<T> {
  if (!result.ok) return result;

  try {
    const refresh = await refreshPublishedCanonicalResumeAsset();
    return {
      ...result,
      canonicalRefresh: refreshSummary(refresh),
      message: 'Saved and refreshed the canonical resume PDF.',
    };
  } catch (error) {
    return {
      ...result,
      message: 'Saved resume data.',
      warning: `Canonical resume PDF refresh failed; the existing published PDF is still live. ${errorMessage(error)}`,
    };
  }
}

function runQueuedCanonicalRefresh(): void {
  queuedCanonicalRefreshTimer = null;

  if (canonicalRefreshInFlight) {
    canonicalRefreshRequestedDuringFlight = true;
    return;
  }

  canonicalRefreshInFlight = true;
  void refreshPublishedCanonicalResumeAsset()
    .catch((error) => {
      console.warn(
        'Queued canonical resume PDF refresh failed; the existing published PDF is still live.',
        error,
      );
    })
    .finally(() => {
      canonicalRefreshInFlight = false;
      if (canonicalRefreshRequestedDuringFlight) {
        canonicalRefreshRequestedDuringFlight = false;
        queuePublishedCanonicalRefresh();
      }
    });
}

/**
 * Queue a debounced refresh of the installation's canonical resume asset
 * after a resume source write.
 *
 * The canonical asset belongs to the single-owner profile. On a shared hosted
 * deployment a candidate's save must never regenerate an installation-wide
 * resume or repoint other owners' applications, and the queued job carries no
 * workspace subject, so it is not queued there at all.
 */
export function queuePublishedCanonicalRefresh(
  debounceMs = DEFAULT_CANONICAL_REFRESH_DEBOUNCE_MS,
): { debounceMs: number; queued: boolean } {
  if (isSharedHosted()) return { debounceMs, queued: false };

  if (queuedCanonicalRefreshTimer) {
    clearTimeout(queuedCanonicalRefreshTimer);
  }

  queuedCanonicalRefreshTimer = setTimeout(
    runQueuedCanonicalRefresh,
    debounceMs,
  );

  return { debounceMs, queued: true };
}

export function resetPublishedCanonicalRefreshQueueForTests(): void {
  if (queuedCanonicalRefreshTimer) {
    clearTimeout(queuedCanonicalRefreshTimer);
  }
  queuedCanonicalRefreshTimer = null;
  canonicalRefreshInFlight = false;
  canonicalRefreshRequestedDuringFlight = false;
}
