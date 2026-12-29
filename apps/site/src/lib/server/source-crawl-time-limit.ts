/**
 * Abort reason for a crawl that was stopped because it reached its time limit.
 * A caller that enforces a limit aborts with this reason; the crawler then
 * records the crawl as timed out rather than failed, so a board that needs
 * more time than it is given is told apart from one that broke.
 */
export class SourceCrawlTimeLimitError extends Error {
  constructor(
    message = 'Source crawl reached its time limit and was stopped before it finished.',
  ) {
    super(message);
    this.name = 'SourceCrawlTimeLimitError';
  }
}

/** The time-limit reason a signal was aborted with, if that is why. */
export function sourceCrawlTimeLimitReason(
  signal: AbortSignal | undefined,
): SourceCrawlTimeLimitError | undefined {
  return signal?.aborted && signal.reason instanceof SourceCrawlTimeLimitError
    ? signal.reason
    : undefined;
}
