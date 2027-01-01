/**
 * The public catalog answers a failed dependency with a bare 503, so the cause
 * has to reach the logs or an outage is invisible. Only an error's class name
 * and error code are logged: driver messages can carry hosts, user names and
 * connection strings, and this surface is unauthenticated.
 */
const CODE = /^[A-Z0-9][A-Z0-9_]{1,39}$/;
const CODE_IN_MESSAGE = /\bcode=([A-Z][A-Z0-9_]{2,39})\b/g;
const NAME = /^[A-Za-z_$][\w$]{0,59}$/;
const MAX_CAUSE_DEPTH = 5;
const MAX_MESSAGE_CODES = 4;
const WINDOW_MS = 60_000;
const MAX_SIGNATURES = 20;

export interface PublicCatalogFailure {
  /** Error class names, outermost first. */
  errors: string[];
  /** Error codes carried as a property of the errors. */
  codes: string[];
  /**
   * Codes a message names as `code=…`, for drivers that fold the underlying
   * code into the text. Capped, and never part of the throttle key, so text
   * in a message cannot multiply log lines.
   */
  messageCodes: string[];
}

export function describePublicCatalogFailure(
  error: unknown,
): PublicCatalogFailure {
  const errors: string[] = [];
  const codes = new Set<string>();
  const messageCodes = new Set<string>();
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current; depth += 1) {
    if (typeof current !== 'object') {
      errors.push(typeof current);
      break;
    }
    const candidate = current as {
      cause?: unknown;
      code?: unknown;
      constructor?: { name?: unknown };
      message?: unknown;
      name?: unknown;
    };
    const name = [candidate.constructor?.name, candidate.name].find(
      (value): value is string => typeof value === 'string' && NAME.test(value),
    );
    errors.push(name ?? 'Error');
    if (typeof candidate.code === 'string' && CODE.test(candidate.code))
      codes.add(candidate.code);
    if (typeof candidate.message === 'string')
      for (const match of candidate.message.matchAll(CODE_IN_MESSAGE)) {
        if (messageCodes.size >= MAX_MESSAGE_CODES) break;
        messageCodes.add(match[1]);
      }
    current = candidate.cause;
  }
  return {
    codes: [...codes].sort(),
    errors,
    messageCodes: [...messageCodes].filter((code) => !codes.has(code)).sort(),
  };
}

const lastLogged = new Map<string, { at: number; suppressed: number }>();

/**
 * Logs why the public catalog answered with a server error. One line per
 * distinct cause per minute; repeats in between are counted, not printed.
 */
export function logPublicCatalogFailure(
  where: 'api' | 'page',
  status: number,
  error: unknown,
  now: number = Date.now(),
  log: (line: string) => void = console.error,
): void {
  if (status < 500) return;
  // Logging must never change the answer: a throwable that cannot be read
  // (a throwing getter, a revoked proxy) still gets its 503.
  try {
    const failure = describePublicCatalogFailure(error);
    const signature = `${where}|${status}|${failure.errors.join('>')}|${failure.codes.join(',')}`;
    const previous = lastLogged.get(signature);
    if (previous && now - previous.at < WINDOW_MS) {
      previous.suppressed += 1;
      return;
    }
    if (!previous && lastLogged.size >= MAX_SIGNATURES) lastLogged.clear();
    lastLogged.set(signature, { at: now, suppressed: 0 });
    log(
      JSON.stringify({
        event: 'public_catalog.unavailable',
        where,
        status,
        ...failure,
        repeatsSinceLastLine: previous?.suppressed ?? 0,
      }),
    );
  } catch {
    // Nothing useful to say about an error that cannot be inspected.
  }
}

const LIMIT = /^[a-z_]{1,40}$/;

/**
 * Logs that the public catalog refused a request with 429, and which limit
 * refused it. One line per surface and limit per minute; repeats in between
 * are counted, not printed. The line holds no address, query or user detail.
 */
export function logPublicCatalogRefusal(
  where: 'api' | 'page',
  error: unknown,
  now: number = Date.now(),
  log: (line: string) => void = console.warn,
): void {
  try {
    const named = (error as { limit?: unknown } | null)?.limit;
    const limit =
      typeof named === 'string' && LIMIT.test(named) ? named : 'unknown';
    const signature = `refused|${where}|${limit}`;
    const previous = lastLogged.get(signature);
    if (previous && now - previous.at < WINDOW_MS) {
      previous.suppressed += 1;
      return;
    }
    if (!previous && lastLogged.size >= MAX_SIGNATURES) lastLogged.clear();
    lastLogged.set(signature, { at: now, suppressed: 0 });
    log(
      JSON.stringify({
        event: 'public_catalog.refused',
        where,
        limit,
        repeatsSinceLastLine: previous?.suppressed ?? 0,
      }),
    );
  } catch {
    // Logging must never change the answer.
  }
}

/** Test seam: forget what was logged. */
export function resetPublicCatalogFailureLog(): void {
  lastLogged.clear();
}
