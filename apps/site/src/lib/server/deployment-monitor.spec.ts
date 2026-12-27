import { describe, expect, it } from 'vitest';
import { projectDeploymentMonitor } from './deployment-monitor.js';

describe('projectDeploymentMonitor', () => {
  it('reports aggregate queue and provider state without error payloads', () => {
    expect(
      projectDeploymentMonitor({
        jobs: [
          { count: 2, queue: 'source-crawl', status: 'pending' },
          { count: 1, queue: 'agents', status: 'running' },
        ],
        sourceCrawls: {
          active: 1,
          queued: 2,
          staleRunning: 0,
          timedOut: 0,
          timedOutRecent: 0,
        },
      }),
    ).toEqual({
      schemaVersion: 1,
      status: 'ready',
      jobs: [
        { count: 1, queue: 'agents', status: 'running' },
        { count: 2, queue: 'source-crawl', status: 'pending' },
      ],
      sourceCrawls: {
        active: 1,
        queued: 2,
        staleRunning: 0,
        timedOut: 0,
        timedOutRecent: 0,
      },
    });
  });

  it.each([
    [
      'stale provider work',
      { active: 0, queued: 0, staleRunning: 1, timedOut: 0, timedOutRecent: 0 },
    ],
    [
      'recently timed-out provider work',
      { active: 0, queued: 0, staleRunning: 0, timedOut: 1, timedOutRecent: 1 },
    ],
  ])('fails closed on %s', (_scenario, sourceCrawls) => {
    expect(
      projectDeploymentMonitor({
        jobs: [],
        sourceCrawls,
      }).status,
    ).toBe('degraded');
  });

  it('stays ready when the only timed-out crawls are historical', () => {
    // Recovering a backlog turns every stale crawl into a timed-out row that is
    // kept for audit. Those outcomes must not hold the monitor red forever.
    const report = projectDeploymentMonitor({
      jobs: [],
      sourceCrawls: {
        active: 0,
        queued: 0,
        staleRunning: 0,
        timedOut: 631,
        timedOutRecent: 0,
      },
    });

    expect(report.status).toBe('ready');
    expect(report.sourceCrawls).toMatchObject({
      timedOut: 631,
      timedOutRecent: 0,
    });
  });

  it('fails closed on stale work even when no timeout is recent', () => {
    expect(
      projectDeploymentMonitor({
        jobs: [],
        sourceCrawls: {
          active: 0,
          queued: 0,
          staleRunning: 3,
          timedOut: 40,
          timedOutRecent: 0,
        },
      }).status,
    ).toBe('degraded');
  });

  it('treats a missing or malformed recent count as zero, not as a fault', () => {
    expect(
      projectDeploymentMonitor({
        jobs: [],
        sourceCrawls: {
          active: 0,
          queued: 0,
          staleRunning: 0,
          timedOut: 2,
          timedOutRecent: Number.NaN,
        },
      }).sourceCrawls.timedOutRecent,
    ).toBe(0);
  });
});
