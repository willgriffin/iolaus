import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  logOpportunityContextTiming,
  resetOpportunityContextTimingLog,
} from './opportunity-context-timing.js';

const timing = {
  capacity: 3,
  peakInFlight: 3,
  reads: { applications: 12, assessmentProjections: 340 },
  totalMs: 410,
};

describe('opportunity context timing log', () => {
  beforeEach(() => resetOpportunityContextTimingLog());

  it('writes durations and counts only', () => {
    const log = vi.fn();
    logOpportunityContextTiming(100, timing, 1_000, log);
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.parse(log.mock.calls[0]![0])).toEqual({
      event: 'opportunity_context.timing',
      page: 'list',
      rows: 100,
      totalMs: 410,
      capacity: 3,
      peakInFlight: 3,
      reads: { applications: 12, assessmentProjections: 340 },
      loadsSinceLastLine: 0,
    });
  });

  it('writes one line a minute for each kind of page and counts the rest', () => {
    const log = vi.fn();
    logOpportunityContextTiming(100, timing, 0, log);
    logOpportunityContextTiming(40, timing, 10_000, log);
    logOpportunityContextTiming(1, timing, 20_000, log);
    logOpportunityContextTiming(100, timing, 59_999, log);
    expect(log).toHaveBeenCalledTimes(2);
    expect(JSON.parse(log.mock.calls[1]![0]).page).toBe('detail');

    logOpportunityContextTiming(100, timing, 60_000, log);
    expect(log).toHaveBeenCalledTimes(3);
    expect(JSON.parse(log.mock.calls[2]![0])).toMatchObject({
      page: 'list',
      loadsSinceLastLine: 2,
    });
  });

  it('never throws when the line cannot be written', () => {
    expect(() =>
      logOpportunityContextTiming(1, timing, 0, () => {
        throw new Error('stdout closed');
      }),
    ).not.toThrow();
  });
});
