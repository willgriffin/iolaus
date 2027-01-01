import { describe, expect, it } from 'vitest';
import { LOWEST_YEARLY_PAY_SHOWN, shownPayPeriod } from './pay-period';

describe('shownPayPeriod', () => {
  it('drops a yearly label from an amount too low to be a yearly salary', () => {
    expect(shownPayPeriod({ max: 750, min: 250, period: 'year' })).toBe('');
    expect(shownPayPeriod({ max: 30, min: 10, period: 'year' })).toBe('');
    expect(shownPayPeriod({ max: null, min: 1_500, period: 'year' })).toBe('');
    expect(
      shownPayPeriod({
        max: LOWEST_YEARLY_PAY_SHOWN - 1,
        min: 100,
        period: 'year',
      }),
    ).toBe('');
  });

  it('judges a range by its upper bound', () => {
    expect(shownPayPeriod({ max: 90_000, min: 0, period: 'year' })).toBe(
      'year',
    );
    expect(
      shownPayPeriod({ max: LOWEST_YEARLY_PAY_SHOWN, min: 1, period: 'year' }),
    ).toBe('year');
  });

  it('keeps every real yearly salary and every other period', () => {
    expect(shownPayPeriod({ max: 24_000, min: 18_000, period: 'year' })).toBe(
      'year',
    );
    expect(shownPayPeriod({ max: null, min: 120_000, period: 'year' })).toBe(
      'year',
    );
    expect(shownPayPeriod({ max: 60, min: 40, period: 'hour' })).toBe('hour');
    expect(shownPayPeriod({ max: 400, min: 300, period: 'day' })).toBe('day');
  });

  it('never invents a period', () => {
    expect(shownPayPeriod({ max: 500, min: 100, period: '' })).toBe('');
    expect(shownPayPeriod({ max: null, min: null, period: 'year' })).toBe(
      'year',
    );
    expect(shownPayPeriod({ max: 500 })).toBe('');
  });
});
