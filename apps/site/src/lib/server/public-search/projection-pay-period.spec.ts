import { describe, expect, it } from 'vitest';
import { projectPublicOpportunity } from './index.js';

function row(compensation: Record<string, unknown>) {
  return {
    analysis_version: 'opportunity-analysis/v1',
    company_name: 'Example Co',
    compensation_json: JSON.stringify({ source: 'posted', ...compensation }),
    id: 'opp-1',
    posting_url: 'https://example.com/jobs/1',
    title: 'Synthetic gig',
    updated_at: '2026-10-07T00:00:00Z',
  };
}

describe('public projection pay period', () => {
  it('drops the yearly label from a stored amount too low to be a salary', () => {
    expect(
      projectPublicOpportunity(
        row({ currency: 'USD', max: 750, min: 250, period: 'year' }),
      )?.compensation,
    ).toMatchObject({ currency: 'USD', max: 750, min: 250, period: '' });
  });

  it('keeps the stored period on a salary and on an hourly rate', () => {
    expect(
      projectPublicOpportunity(
        row({ currency: 'USD', max: 150_000, min: 120_000, period: 'year' }),
      )?.compensation,
    ).toMatchObject({ max: 150_000, min: 120_000, period: 'year' });
    expect(
      projectPublicOpportunity(
        row({ currency: 'USD', max: 60, min: 40, period: 'hour' }),
      )?.compensation,
    ).toMatchObject({ max: 60, min: 40, period: 'hour' });
  });
});
