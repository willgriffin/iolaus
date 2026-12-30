import { performance } from 'node:perf_hooks';

/**
 * One independent read. `weight` is how many database reads it can have open
 * at once: 1 for a plain list, more for a loader that runs its own workers.
 */
export interface BoundedRead<T> {
  run: () => Promise<T>;
  weight: number;
}

export interface BoundedReadTiming {
  /** The most weight allowed in flight at once. */
  capacity: number;
  /** The most weight that was in flight at once. */
  peakInFlight: number;
  /** Milliseconds each read took, by name. */
  reads: Record<string, number>;
  totalMs: number;
}

type BoundedReadResults<T extends Record<string, BoundedRead<unknown>>> = {
  [K in keyof T]: Awaited<ReturnType<T[K]['run']>>;
};

/**
 * Runs independent reads with at most `capacity` weight in flight.
 *
 * Reads start in the order given whenever they fit; a read that does not fit
 * yet waits while lighter ones behind it go ahead. The first failure rejects
 * and nothing further starts. This orders calls to loaders; it does not touch
 * queries or the connection pool.
 */
export async function runBoundedReads<
  T extends Record<string, BoundedRead<unknown>>,
>(
  reads: T,
  capacity: number,
  now: () => number = () => performance.now(),
): Promise<{ results: BoundedReadResults<T>; timing: BoundedReadTiming }> {
  const pending = Object.keys(reads);
  for (const name of pending) {
    const weight = reads[name]!.weight;
    if (!Number.isInteger(weight) || weight < 1 || weight > capacity) {
      throw new Error(
        `Bounded read ${name} has weight ${weight}; it must be a whole number from 1 to ${capacity}.`,
      );
    }
  }
  const startedAt = now();
  const results: Record<string, unknown> = {};
  const durations: Record<string, number> = {};
  let inFlight = 0;
  let peakInFlight = 0;
  let failed = false;

  await new Promise<void>((resolve, reject) => {
    const start = (name: string, weight: number) => {
      inFlight += weight;
      peakInFlight = Math.max(peakInFlight, inFlight);
      const readStartedAt = now();
      Promise.resolve()
        .then(() => reads[name]!.run())
        .then(
          (value) => {
            results[name] = value;
            durations[name] = Math.round(now() - readStartedAt);
            inFlight -= weight;
            pump();
          },
          (error) => {
            inFlight -= weight;
            if (failed) return;
            failed = true;
            reject(error);
          },
        );
    };
    const pump = () => {
      if (failed) return;
      for (let index = 0; index < pending.length; ) {
        const name = pending[index]!;
        const weight = reads[name]!.weight;
        if (inFlight + weight <= capacity) {
          pending.splice(index, 1);
          start(name, weight);
        } else {
          index += 1;
        }
      }
      if (pending.length === 0 && inFlight === 0) resolve();
    };
    pump();
  });

  return {
    results: results as BoundedReadResults<T>,
    timing: {
      capacity,
      peakInFlight,
      reads: durations,
      totalMs: Math.round(now() - startedAt),
    },
  };
}
