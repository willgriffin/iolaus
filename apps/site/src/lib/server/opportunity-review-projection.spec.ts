import { describe, expect, it } from 'vitest';
import {
  ownReviewValues,
  projectOwnOpportunityReview,
  resolveReviewSubmission,
} from './opportunity-review-projection';

const decision = {
  humanRating: 8,
  humanReviewNotes: 'Worth a closer look.',
  humanReviewStatus: 'maybe' as const,
  reviewedAt: '2026-01-02T03:04:05.000Z',
  reviewedByProfileId: 'profile-1',
  reviewedByUserId: 'user-1',
};
const unreviewed = {
  humanRating: null,
  humanReviewNotes: '',
  humanReviewStatus: 'needs_input',
};

describe('own opportunity review projection', () => {
  it('shows the user’s decision instead of the shared row’s review columns', () => {
    const row = {
      humanRating: 2,
      humanReviewNotes: 'Someone else’s note.',
      humanReviewStatus: 'reject',
      id: 'opp-1',
      reviewedByUserId: 'user-2',
      title: 'Platform engineer',
    };

    expect(projectOwnOpportunityReview(row, decision)).toEqual({
      ...decision,
      id: 'opp-1',
      title: 'Platform engineer',
    });
    expect(row.humanReviewStatus).toBe('reject');
  });

  it('shows an unreviewed opportunity when the user has no decision, whatever the row says', () => {
    const row = {
      humanRating: 9,
      humanReviewNotes: 'Someone else’s note.',
      humanReviewStatus: 'apply',
      id: 'opp-1',
      reviewedAt: '2025-01-01T00:00:00.000Z',
      reviewedByProfileId: 'profile-2',
      reviewedByUserId: 'user-2',
    };

    expect(projectOwnOpportunityReview(row, null)).toEqual({
      ...unreviewed,
      id: 'opp-1',
      reviewedAt: null,
      reviewedByProfileId: '',
      reviewedByUserId: '',
    });
    expect(ownReviewValues(undefined)).toEqual(unreviewed);
  });
});

describe('review form submission', () => {
  const current = ownReviewValues(decision);

  it('changes nothing when the form is saved as it was seeded', () => {
    expect(
      resolveReviewSubmission({
        baseline: current,
        current,
        submitted: { ...current },
      }),
    ).toEqual({ changed: false, values: current });
  });

  it('keeps the current decision when a form seeded from nothing is saved untouched', () => {
    expect(
      resolveReviewSubmission({
        baseline: unreviewed,
        current,
        submitted: { ...unreviewed },
      }),
    ).toEqual({ changed: false, values: current });
  });

  it('applies only the field the user changed on a stale form', () => {
    expect(
      resolveReviewSubmission({
        baseline: unreviewed,
        current,
        submitted: { ...unreviewed, humanRating: 5 },
      }),
    ).toEqual({ changed: true, values: { ...current, humanRating: 5 } });
  });

  it('clears a decision only when the user chose to', () => {
    expect(
      resolveReviewSubmission({
        baseline: current,
        current,
        submitted: { ...current, humanReviewStatus: 'needs_input' },
      }),
    ).toEqual({
      changed: true,
      values: { ...current, humanReviewStatus: 'needs_input' },
    });
    expect(
      resolveReviewSubmission({
        baseline: current,
        current,
        submitted: { ...current, humanReviewNotes: '' },
      }),
    ).toEqual({ changed: true, values: { ...current, humanReviewNotes: '' } });
  });

  it('ignores surrounding whitespace in notes', () => {
    expect(
      resolveReviewSubmission({
        baseline: current,
        current,
        submitted: { ...current, humanReviewNotes: ' Worth a closer look. ' },
      }).changed,
    ).toBe(false);
  });
});
