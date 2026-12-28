import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatAdminDate } from './date-display';

describe('admin date display', () => {
  const original = process.env.TZ;

  beforeEach(() => {
    // West of UTC: midnight UTC is still the previous evening here.
    process.env.TZ = 'America/Vancouver';
  });

  afterEach(() => {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  });

  it('runs under a time zone west of UTC', () => {
    expect(new Date('2015-10-01T00:00:00.000Z').getDate()).toBe(30);
  });

  it('shows a date-only value as its calendar date west of UTC', () => {
    expect(
      formatAdminDate('2015-10-01T00:00:00.000Z', { dateOnly: true }),
    ).toBe('Oct 1, 2015');
    expect(formatAdminDate('2020-03-01', { dateOnly: true })).toBe(
      'Mar 1, 2020',
    );
    expect(
      formatAdminDate(new Date('2020-03-01T00:00:00.000Z'), { dateOnly: true }),
    ).toBe('Mar 1, 2020');
  });

  it('shows the same calendar date east of UTC, with or without a zone in the text', () => {
    process.env.TZ = 'Europe/Berlin';
    for (const value of [
      '2015-10-01T00:00:00.000Z',
      '2015-10-01',
      '2015-10-01 00:00:00',
      '2015-10-01T00:00:00',
      '2015-10-01 00:00:00+00',
      '2015-10-01T00:00:00+00',
      '2015-10-01 00:00:00.000+00:00',
    ]) {
      expect(formatAdminDate(value, { dateOnly: true })).toBe('Oct 1, 2015');
    }
    process.env.TZ = 'America/Vancouver';
    expect(formatAdminDate('2015-10-01 00:00:00', { dateOnly: true })).toBe(
      'Oct 1, 2015',
    );
  });

  it('keeps timestamps in the viewer time zone', () => {
    expect(formatAdminDate('2015-10-01T00:30:00.000Z')).toBe(
      'Sep 30, 2015, 5:30 PM',
    );
  });

  it('returns unparseable text unchanged', () => {
    expect(formatAdminDate('not a date', { dateOnly: true })).toBe(
      'not a date',
    );
  });
});
