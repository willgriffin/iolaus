import type { OpportunityReviewOverlay } from './opportunity-review-overlay.js';

/**
 * The signed-in user's own review of an opportunity, as plain values. Pure:
 * no reads and no writes, so the record page, the list and their specs share
 * one definition.
 */
export interface OwnOpportunityReviewValues {
  humanRating: number | null;
  humanReviewNotes: string;
  humanReviewStatus: string;
}

const NO_REVIEW: OwnOpportunityReviewValues = {
  humanRating: null,
  humanReviewNotes: '',
  humanReviewStatus: 'needs_input',
};

/** The review a user has when they have never decided on the opportunity. */
export function ownReviewValues(
  overlay: OpportunityReviewOverlay | null | undefined,
): OwnOpportunityReviewValues {
  return overlay
    ? {
        humanRating: overlay.humanRating,
        humanReviewNotes: overlay.humanReviewNotes,
        humanReviewStatus: overlay.humanReviewStatus,
      }
    : { ...NO_REVIEW };
}

/**
 * Replace the review fields of a hydrated opportunity record with the
 * signed-in user's own review. The opportunity row is shared, so its review
 * columns are never that user's state: without a decision of their own the
 * user has not reviewed it, whatever the row says. This is a read projection
 * only. Call it only for a verified subject, and never save its result.
 */
export function projectOwnOpportunityReview<T extends Record<string, unknown>>(
  record: T,
  overlay: OpportunityReviewOverlay | null | undefined,
): T {
  return {
    ...record,
    ...ownReviewValues(overlay),
    reviewedAt: overlay?.reviewedAt ?? null,
    reviewedByProfileId: overlay?.reviewedByProfileId ?? '',
    reviewedByUserId: overlay?.reviewedByUserId ?? '',
  };
}

function sameReview(
  left: OwnOpportunityReviewValues,
  right: OwnOpportunityReviewValues,
): boolean {
  return (
    left.humanRating === right.humanRating &&
    left.humanReviewNotes.trim() === right.humanReviewNotes.trim() &&
    left.humanReviewStatus === right.humanReviewStatus
  );
}

/**
 * Decide what a submitted review form asks for. The form posts the values it
 * was seeded with (`baseline`) beside the values it holds now (`submitted`).
 * A field the user did not touch keeps the value the user's current decision
 * has, so a form seeded before another decision was made, or seeded from
 * nothing, can never replace that decision with "needs input" or blank its
 * notes. `changed` is false when nothing the user touched differs from the
 * current decision, and then nothing is written.
 */
export function resolveReviewSubmission(input: {
  baseline: OwnOpportunityReviewValues;
  current: OwnOpportunityReviewValues;
  submitted: OwnOpportunityReviewValues;
}): { changed: boolean; values: OwnOpportunityReviewValues } {
  const { baseline, current, submitted } = input;
  const values: OwnOpportunityReviewValues = {
    humanRating:
      submitted.humanRating === baseline.humanRating
        ? current.humanRating
        : submitted.humanRating,
    humanReviewNotes:
      submitted.humanReviewNotes.trim() === baseline.humanReviewNotes.trim()
        ? current.humanReviewNotes
        : submitted.humanReviewNotes,
    humanReviewStatus:
      submitted.humanReviewStatus === baseline.humanReviewStatus
        ? current.humanReviewStatus
        : submitted.humanReviewStatus,
  };
  return { changed: !sameReview(values, current), values };
}
