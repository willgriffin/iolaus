import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logHealthNotReady, resetHealthLog } from './health-log';
import {
  type RuntimeReadinessSteps,
  reportRuntimeReadiness,
} from './runtime-readiness';

const never = () => new Promise<never>(() => {});
const after = <T>(ms: number, value: T) =>
  new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));
const ready = { readiness: async () => ({ status: 'ready' }) };

function steps(
  overrides: Partial<RuntimeReadinessSteps>,
): RuntimeReadinessSteps {
  return {
    local: false,
    runtime: async () => ready,
    start: async () => {},
    timeoutMs: 5_000,
    ...overrides,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-06-10T12:00:00.000Z'));
});
afterEach(() => {
  vi.useRealTimers();
});

async function run(overrides: Partial<RuntimeReadinessSteps>) {
  const pending = reportRuntimeReadiness(steps(overrides));
  await vi.advanceTimersByTimeAsync(20_000);
  return await pending;
}

describe('reportRuntimeReadiness', () => {
  it('reports ready with the time each step took', async () => {
    await expect(
      run({
        runtime: async () => ({
          readiness: () => after(40, { status: 'ready' }),
        }),
        start: () => after(15, undefined),
      }),
    ).resolves.toEqual({
      notReady: [],
      probeMs: 40,
      ready: true,
      reason: 'ready',
      startMs: 15,
    });
  });

  it('names the start step when it runs out of time', async () => {
    await expect(run({ start: never })).resolves.toEqual({
      notReady: [],
      probeMs: null,
      ready: false,
      reason: 'start_timed_out',
      startMs: 5_000,
    });
  });

  it('names the probe step when it runs out of time, after a quick start', async () => {
    await expect(
      run({
        runtime: async () => ({ readiness: never }),
        start: () => after(20, undefined),
      }),
    ).resolves.toEqual({
      notReady: [],
      probeMs: 5_000,
      ready: false,
      reason: 'probe_timed_out',
      startMs: 20,
    });
  });

  it('tells a failed step from a slow one, without the error text', async () => {
    const failure = new Error('postgresql://user:secret@db.internal.example');
    const started = await run({
      start: async () => {
        throw failure;
      },
    });
    const probed = await run({
      runtime: async () => ({
        readiness: async () => {
          throw failure;
        },
      }),
    });

    expect(started.reason).toBe('start_failed');
    expect(probed.reason).toBe('probe_failed');
    expect(JSON.stringify([started, probed])).not.toMatch(/secret|internal/);
  });

  it('lists the components that are not ready, by name', async () => {
    await expect(
      run({
        runtime: async () => ({
          readiness: async () => ({
            components: {
              secrets: { status: 'ready' },
              database: { status: 'not-ready' },
              assets: { status: 'not-ready' },
            },
            status: 'not-ready',
          }),
        }),
      }),
    ).resolves.toMatchObject({
      notReady: ['assets', 'database'],
      ready: false,
      reason: 'not_ready',
    });
  });

  it('reports a runtime that never started, and passes a local profile without a probe', async () => {
    await expect(
      run({ runtime: async () => undefined }),
    ).resolves.toMatchObject({ probeMs: null, reason: 'not_started' });
    const probe = vi.fn(async () => ready);
    await expect(run({ local: true, runtime: probe })).resolves.toMatchObject({
      probeMs: null,
      ready: true,
    });
    expect(probe).not.toHaveBeenCalled();
  });
});

describe('logHealthNotReady', () => {
  const slow = {
    notReady: [],
    probeMs: 5_000,
    ready: false,
    reason: 'probe_timed_out' as const,
    startMs: 3,
  };
  const passed = {
    notReady: [],
    probeMs: 12,
    ready: true,
    reason: 'ready' as const,
    startMs: 1,
  };
  let lines: string[];
  const log = (line: string) => lines.push(line);

  beforeEach(() => {
    resetHealthLog();
    lines = [];
  });

  it('says nothing when the check passed', () => {
    logHealthNotReady(passed, true, 13, 1_000, log);
    expect(lines).toEqual([]);
  });

  it('prints one line per reason per minute, with the step times, and counts the repeats', () => {
    logHealthNotReady(slow, true, 5_003, 1_000, log);
    logHealthNotReady(slow, true, 5_003, 11_000, log);
    logHealthNotReady(slow, true, 5_003, 21_000, log);
    logHealthNotReady(passed, false, 13, 22_000, log);
    logHealthNotReady(slow, true, 5_004, 62_000, log);

    expect(lines.map((line) => JSON.parse(line))).toEqual([
      {
        event: 'health.not_ready',
        notReady: [],
        probeMs: 5_000,
        reason: 'probe_timed_out',
        repeatsSinceLastLine: 0,
        startMs: 3,
        totalMs: 5_003,
      },
      expect.objectContaining({
        probeMs: 12,
        reason: 'prime_not_settled',
        repeatsSinceLastLine: 0,
      }),
      expect.objectContaining({
        reason: 'probe_timed_out',
        repeatsSinceLastLine: 2,
        totalMs: 5_004,
      }),
    ]);
  });

  it('writes component names only when they are plain names', () => {
    logHealthNotReady(
      {
        ...slow,
        notReady: ['database', 'db.internal.example:5432'],
        reason: 'not_ready',
      },
      true,
      20,
      1_000,
      log,
    );

    expect(JSON.parse(lines[0]).notReady).toEqual(['database']);
    expect(lines[0]).not.toMatch(/internal/);
  });
});
