/**
 * Idle connection limit for a server the browser suites start.
 *
 * Playwright's API client keeps a connection and reuses it. Node closes an
 * idle connection after 5 s plus a 1 s buffer by default, so a test whose API
 * client was idle for six seconds had its next request reset as the server
 * closed the connection (`read ECONNRESET`). The limit must outlast the
 * longest test; the longest timeout a test sets is 360 s.
 */
export const serverKeepAliveSeconds = 600;

/** The built server reads its idle connection limit, in seconds, from this. */
export const serverKeepAliveEnvironment = {
  KEEP_ALIVE_TIMEOUT: String(serverKeepAliveSeconds),
} as const;

/** Fail at startup if the server would close idle connections under a test. */
export function assertServerKeepsIdleConnections(response: Response): void {
  const header = response.headers.get('keep-alive') ?? '';
  const seconds = Number(/(?:^|[\s,])timeout=(\d+)/.exec(header)?.[1]);
  if (!(seconds >= serverKeepAliveSeconds))
    throw new Error(
      `The server under test keeps an idle connection for ${
        Number.isNaN(seconds) ? 'an unreported time' : `${seconds} s`
      }; it must be at least ${serverKeepAliveSeconds} s.`,
    );
}
