import { describe, expect, it } from 'vitest';
import {
  type ApplicationStatus,
  applicationStatusDefinitions,
  applicationStatuses,
  canTransitionApplicationStatus,
  opportunityStatusDefinitions,
  opportunityStatuses,
  validateApplicationStatusTransition,
} from './lifecycle';

describe('employment workflow lifecycle', () => {
  it('documents canonical opportunity and application statuses', () => {
    expect(opportunityStatuses).toEqual([
      'found',
      'recommended',
      'apply',
      'applied',
      'interviewing',
      'offer',
      'rejected',
      'archived',
    ]);
    expect(applicationStatuses).toEqual([
      'draft',
      'application_drafting',
      'awaiting_user',
      'approved',
      'submitting',
      'manual_submission',
      'submitted',
      'interviewing',
      'offer',
      'rejected',
      'withdrawn',
      'archived',
    ]);
    expect(
      applicationStatusDefinitions.every(
        (definition) => definition.description,
      ),
    ).toBe(true);
    expect(
      opportunityStatusDefinitions.every(
        (definition) => definition.description,
      ),
    ).toBe(true);
  });

  it('allows deliberate lifecycle transitions', () => {
    expect(
      canTransitionApplicationStatus('draft', 'application_drafting'),
    ).toBe(true);
    expect(
      canTransitionApplicationStatus('application_drafting', 'awaiting_user'),
    ).toBe(true);
    expect(canTransitionApplicationStatus('awaiting_user', 'approved')).toBe(
      true,
    );
    expect(canTransitionApplicationStatus('approved', 'submitting')).toBe(true);
    expect(canTransitionApplicationStatus('submitting', 'submitted')).toBe(
      true,
    );
    expect(canTransitionApplicationStatus('submitted', 'interviewing')).toBe(
      true,
    );
  });

  it('rejects unsafe or incoherent lifecycle jumps', () => {
    expect(canTransitionApplicationStatus('draft', 'submitted')).toBe(false);
    expect(canTransitionApplicationStatus('submitted', 'draft')).toBe(false);
    expect(canTransitionApplicationStatus('archived', 'approved')).toBe(false);
    expect(canTransitionApplicationStatus('draft', 'unknown')).toBe(false);
  });

  it('requires approval before approved/submitting/submitted states', () => {
    expect(
      validateApplicationStatusTransition({
        currentStatus: 'awaiting_user',
        nextStatus: 'approved',
      }),
    ).toBe('Application status approved requires explicit user approval.');
    expect(
      validateApplicationStatusTransition({
        approvedByUserId: 'user-1',
        currentStatus: 'awaiting_user',
        nextStatus: 'approved',
      }),
    ).toBeNull();
  });

  it('reports invalid status transitions with current and next status names', () => {
    expect(
      validateApplicationStatusTransition({
        approvedByUserId: 'user-1',
        currentStatus: 'draft',
        nextStatus: 'submitted',
      }),
    ).toBe('Application status cannot transition from draft to submitted.');
    expect(validateApplicationStatusTransition({ nextStatus: 'missing' })).toBe(
      'Invalid application status: missing.',
    );
  });
});

describe('outcomes that can be recorded after an application is sent', () => {
  it('offers only what the lifecycle allows from each status', async () => {
    const { applicationOutcomeOptions, applicationStatuses } = await import(
      './lifecycle'
    );
    const values = (status: string) =>
      applicationOutcomeOptions(status).map((option) => option.value);
    expect(values('submitted')).toEqual([
      'interviewing',
      'offer',
      'rejected',
      'withdrawn',
    ]);
    expect(values('interviewing')).toEqual(['offer', 'rejected', 'withdrawn']);
    // Declining an offer is recorded as withdrawn.
    expect(values('offer')).toEqual(['rejected', 'withdrawn']);
    // Not sent yet, or already ended: nothing to record.
    for (const status of applicationStatuses) {
      if (['submitted', 'interviewing', 'offer'].includes(status)) continue;
      expect(values(status), status).toEqual([]);
    }
    expect(values('not a status')).toEqual([]);
  });

  it('marks the outcomes that end the application', async () => {
    const { applicationOutcomeOptions } = await import('./lifecycle');
    expect(
      applicationOutcomeOptions('submitted').map((option) => [
        option.label,
        option.choiceLabel,
        option.closes,
      ]),
    ).toEqual([
      ['Interviewing', 'Interviewing', false],
      ['Offer', 'Offer', false],
      // The control says which side ended it; the status name is unchanged.
      ['Rejected', 'Rejected by the employer', true],
      ['Withdrawn', 'Withdrawn by you', true],
    ]);
  });

  it('never returns to an earlier status once an application is sent', async () => {
    const { applicationStatusTransitions } = await import('./lifecycle');
    // The recorded-outcomes list keys its rows by status and walks back from
    // the current one. If this fails, the list needs a different key first.
    const visit = (path: ApplicationStatus[]): void => {
      for (const next of applicationStatusTransitions[path[path.length - 1]]) {
        expect(path, [...path, next].join(' > ')).not.toContain(next);
        visit([...path, next]);
      }
    };
    visit(['submitted']);
  });
});
