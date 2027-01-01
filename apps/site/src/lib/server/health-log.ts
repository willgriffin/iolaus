import type { RuntimeReadinessReport } from './runtime-readiness';

const WINDOW_MS = 60_000;
const COMPONENT = /^[a-z][a-z_-]{0,39}$/;
const lastLogged = new Map<string, { at: number; suppressed: number }>();

/**
 * Logs why the health endpoint answered "not ready". One line per reason per
 * minute; repeats in between are counted, not printed. The line names the
 * step and how long each step took. It holds no host, connection string or
 * error text.
 */
export function logHealthNotReady(
  runtime: RuntimeReadinessReport,
  primed: boolean,
  totalMs: number,
  now: number = Date.now(),
  log: (line: string) => void = console.warn,
): void {
  if (runtime.ready && primed) return;
  try {
    const reason = runtime.ready ? 'prime_not_settled' : runtime.reason;
    const previous = lastLogged.get(reason);
    if (previous && now - previous.at < WINDOW_MS) {
      previous.suppressed += 1;
      return;
    }
    lastLogged.set(reason, { at: now, suppressed: 0 });
    log(
      JSON.stringify({
        event: 'health.not_ready',
        reason,
        totalMs,
        startMs: runtime.startMs,
        probeMs: runtime.probeMs,
        notReady: runtime.notReady.filter((name) => COMPONENT.test(name)),
        repeatsSinceLastLine: previous?.suppressed ?? 0,
      }),
    );
  } catch {
    // Logging must never change the answer.
  }
}

/** Test seam: forget what was logged. */
export function resetHealthLog(): void {
  lastLogged.clear();
}
