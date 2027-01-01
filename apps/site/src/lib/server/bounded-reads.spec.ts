import { describe, expect, it, vi } from 'vitest';
import { type BoundedRead, runBoundedReads } from './bounded-reads.js';

function tracker() {
  const state = { inFlight: 0, peak: 0, started: [] as string[] };
  const read = <T>(
    name: string,
    weight: number,
    value: T,
    turns = 1,
  ): BoundedRead<T> => ({
    weight,
    run: async () => {
      state.started.push(name);
      state.inFlight += weight;
      state.peak = Math.max(state.peak, state.inFlight);
      for (let turn = 0; turn < turns; turn += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      state.inFlight -= weight;
      return value;
    },
  });
  return { read, state };
}

describe('bounded reads', () => {
  it('never has more weight in flight than the capacity, whatever the mix', async () => {
    const { read, state } = tracker();
    const weights = [1, 3, 1, 2, 1, 3, 2, 1, 1, 3, 2, 1, 1];
    const reads = Object.fromEntries(
      weights.map((weight, index) => [
        `read${index}`,
        read(`read${index}`, weight, index, 1 + (index % 4)),
      ]),
    );

    const { results, timing } = await runBoundedReads(reads, 3);

    expect(state.peak).toBeLessThanOrEqual(3);
    expect(timing.peakInFlight).toBe(state.peak);
    expect(timing.capacity).toBe(3);
    expect(Object.keys(timing.reads).sort()).toEqual(Object.keys(reads).sort());
    expect(results).toEqual(
      Object.fromEntries(weights.map((_, index) => [`read${index}`, index])),
    );
  });

  it('returns each result under its own name however the reads finish', async () => {
    const { read } = tracker();
    const { results } = await runBoundedReads(
      {
        slow: read('slow', 1, 'first', 5),
        fast: read('fast', 1, ['second']),
        wide: read('wide', 3, new Map([['k', 3]])),
      },
      3,
    );
    expect(results.slow).toBe('first');
    expect(results.fast).toEqual(['second']);
    expect(results.wide.get('k')).toBe(3);
  });

  it('lets a lighter read go ahead of one that does not fit yet', async () => {
    const { read, state } = tracker();
    await runBoundedReads(
      {
        a: read('a', 2, null, 3),
        wide: read('wide', 3, null),
        b: read('b', 1, null),
      },
      3,
    );
    expect(state.started).toEqual(['a', 'b', 'wide']);
    expect(state.peak).toBe(3);
  });

  it('rejects with the first failure and starts nothing after it', async () => {
    const { read, state } = tracker();
    const failure = new Error('read failed');
    await expect(
      runBoundedReads(
        {
          bad: {
            weight: 3,
            run: async () => {
              throw failure;
            },
          },
          later: read('later', 1, null),
        },
        3,
      ),
    ).rejects.toBe(failure);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(state.started).toEqual([]);
  });

  it('rejects once when a read fails while others are in flight, and starts nothing more', async () => {
    const { read, state } = tracker();
    const failure = new Error('read failed');
    await expect(
      runBoundedReads(
        {
          slow: read('slow', 1, null, 6),
          bad: {
            weight: 1,
            run: () => {
              throw failure;
            },
          },
          alsoBad: {
            weight: 1,
            run: async () => {
              await new Promise((resolve) => setTimeout(resolve, 2));
              throw new Error('second failure');
            },
          },
          later: read('later', 3, null),
        },
        3,
      ),
    ).rejects.toBe(failure);
    // The read already in flight finishes on its own; wait for that, not for
    // a fixed time, so a loaded machine cannot fail this.
    await vi.waitFor(() => expect(state.inFlight).toBe(0));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(state.started).toEqual(['slow']);
    expect(state.inFlight).toBe(0);
  });

  it('refuses a weight that is not a whole number of at least one', async () => {
    const { read } = tracker();
    for (const weight of [0, 1.5, Number.NaN]) {
      await expect(
        runBoundedReads({ odd: read('odd', weight, null) }, 3),
      ).rejects.toThrow(/whole number/);
    }
  });

  it('refuses a read wider than the capacity instead of exceeding it', async () => {
    const { read, state } = tracker();
    await expect(
      runBoundedReads({ wide: read('wide', 4, null) }, 3),
    ).rejects.toThrow(/weight 4/);
    expect(state.started).toEqual([]);
  });

  it('resolves at once when there is nothing to read', async () => {
    const { results, timing } = await runBoundedReads({}, 3);
    expect(results).toEqual({});
    expect(timing.peakInFlight).toBe(0);
  });
});
