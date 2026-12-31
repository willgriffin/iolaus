/** Why the runtime readiness check did not pass. */
export type RuntimeReadinessReason =
  | 'ready'
  | 'start_timed_out'
  | 'start_failed'
  | 'not_started'
  | 'probe_timed_out'
  | 'probe_failed'
  | 'not_ready';

export interface RuntimeReadinessReport {
  /** Components the probe reported as not ready, by their fixed names. */
  notReady: string[];
  /** Milliseconds spent probing the dependencies; null when not reached. */
  probeMs: number | null;
  ready: boolean;
  reason: RuntimeReadinessReason;
  /** Milliseconds spent making sure the runtime has started. */
  startMs: number;
}

interface ProbedRuntime {
  readiness(): Promise<{
    components?: Readonly<Record<string, { status: string } | undefined>>;
    status: string;
  }>;
}

export interface RuntimeReadinessSteps {
  /** The local profile has no deployed dependencies to probe. */
  local: boolean;
  now?: () => number;
  /** The started runtime, if there is one. */
  runtime: () => Promise<ProbedRuntime | undefined>;
  /** Makes sure the runtime has started. */
  start: () => Promise<void>;
  /** The limit for each step. */
  timeoutMs: number;
}

class StepTimedOut extends Error {}

async function withinBudget<T>(
  work: Promise<T>,
  timeoutMs: number,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new StepTimedOut()), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Run the readiness check step by step and time each step. The report holds
 * step names and durations only, never an error's text, so it is safe to log.
 */
export async function reportRuntimeReadiness(
  steps: RuntimeReadinessSteps,
): Promise<RuntimeReadinessReport> {
  const now = steps.now ?? Date.now;
  const startedAt = now();
  const report = (
    reason: RuntimeReadinessReason,
    probeStartedAt: number | null,
    notReady: string[] = [],
  ): RuntimeReadinessReport => {
    const finishedAt = now();
    return {
      notReady,
      probeMs: probeStartedAt === null ? null : finishedAt - probeStartedAt,
      ready: reason === 'ready',
      reason,
      startMs: (probeStartedAt ?? finishedAt) - startedAt,
    };
  };

  let runtime: ProbedRuntime | undefined;
  try {
    await withinBudget(steps.start(), steps.timeoutMs);
    if (steps.local) return report('ready', null);
    runtime = await steps.runtime();
  } catch (error) {
    return report(
      error instanceof StepTimedOut ? 'start_timed_out' : 'start_failed',
      null,
    );
  }
  if (!runtime) return report('not_started', null);

  const probeStartedAt = now();
  try {
    const readiness = await withinBudget(runtime.readiness(), steps.timeoutMs);
    if (readiness.status === 'ready') return report('ready', probeStartedAt);
    return report(
      'not_ready',
      probeStartedAt,
      Object.entries(readiness.components ?? {})
        .filter(([, component]) => component?.status !== 'ready')
        .map(([name]) => name)
        .sort(),
    );
  } catch (error) {
    return report(
      error instanceof StepTimedOut ? 'probe_timed_out' : 'probe_failed',
      probeStartedAt,
    );
  }
}
