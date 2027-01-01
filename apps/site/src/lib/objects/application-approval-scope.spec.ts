import { describe, expect, it } from 'vitest';
import {
  applicationApprovalScopeChanged,
  applicationDedicatedActionMessage,
  applicationSubmissionRequiresDedicatedAction,
  clearApplicationApprovalFields,
  hasFinalApplicationApproval,
} from './application-approval-scope';

describe('final application approval', () => {
  it('requires a dedicated final approval marker instead of scope text', () => {
    expect(
      hasFinalApplicationApproval({
        approvalScope: 'Résumé only',
        approvedAt: new Date('2026-08-26T12:00:00.000Z'),
        approvedByUserId: 'user-1',
      }),
    ).toBe(false);
    expect(
      hasFinalApplicationApproval({
        finalApprovalAt: new Date('2026-08-26T12:00:00.000Z'),
        finalApprovalKind: 'final_submission',
        finalApprovedByUserId: 'user-1',
      }),
    ).toBe(true);
  });

  it('clears final and legacy approval fields when scoped materials change', () => {
    const application: Record<string, unknown> = {
      approvalNotes: 'Ready',
      approvalScope: 'final_submission',
      approvedAt: new Date('2026-08-26T12:00:00.000Z'),
      approvedByProfileId: 'profile-1',
      approvedByUserId: 'user-1',
      finalApprovalAt: new Date('2026-08-26T12:00:00.000Z'),
      finalApprovalKind: 'final_submission',
      finalApprovedByUserId: 'user-1',
      finalApprovalMaterialsJson:
        '[{"materialRecordId":"resume-1","materialType":"resume","materialVersion":"v1"}]',
    };

    clearApplicationApprovalFields(application);

    expect(application).toMatchObject({
      approvalNotes: '',
      approvalScope: '',
      approvedAt: null,
      approvedByProfileId: '',
      approvedByUserId: '',
      finalApprovalAt: null,
      finalApprovalKind: '',
      finalApprovedByUserId: '',
      finalApprovalMaterialsJson: '[]',
    });
  });

  it('invalidates approval when the ATS target or answer schema changes', () => {
    const currentRecord = {
      requiredQuestionsJson: '{"ats":"greenhouse"}',
      resolvedApplyUrl: 'https://boards.greenhouse.io/acme/jobs/1',
      status: 'approved',
    };

    expect(
      applicationApprovalScopeChanged({
        currentRecord,
        payload: {
          resolvedApplyUrl: 'https://boards.greenhouse.io/acme/jobs/2',
        },
      }),
    ).toBe(true);
    expect(
      applicationApprovalScopeChanged({
        currentRecord,
        payload: { requiredQuestionsJson: '{"ats":"ashby"}' },
      }),
    ).toBe(true);
  });

  it('requires the dedicated workflow action to record a new submission', () => {
    expect(
      applicationSubmissionRequiresDedicatedAction({
        currentRecord: { status: 'approved' },
        payload: { status: 'submitted' },
      }),
    ).toBe(true);
    expect(
      applicationSubmissionRequiresDedicatedAction({
        currentRecord: { status: 'submitted' },
        payload: { submissionNotes: 'Retain audit note' },
      }),
    ).toBe(true);
    expect(
      applicationSubmissionRequiresDedicatedAction({
        currentRecord: { status: 'draft' },
        payload: { status: 'interviewing' },
      }),
    ).toBe(true);
    expect(
      applicationSubmissionRequiresDedicatedAction({
        currentRecord: { status: 'draft' },
        payload: { submittedAt: new Date() },
      }),
    ).toBe(true);
  });
});

describe('refusal of a generic write that needs a dedicated action', () => {
  const submitted = { status: 'submitted' };

  it.each([
    'interviewing',
    'offer',
    'rejected',
    'withdrawn',
  ])('points a move to %s at Record outcome', (status) => {
    const options = { currentRecord: submitted, payload: { status } };
    expect(applicationSubmissionRequiresDedicatedAction(options)).toBe(true);
    expect(applicationDedicatedActionMessage(options)).toContain(
      '"Record outcome" on the application page',
    );
  });

  it('points a declined offer at Record outcome (#469)', () => {
    const options = {
      currentRecord: { status: 'offer' },
      payload: { status: 'withdrawn' },
    };
    expect(applicationSubmissionRequiresDedicatedAction(options)).toBe(true);
    expect(applicationDedicatedActionMessage(options)).toContain(
      '"Record outcome" on the application page',
    );
  });

  it('does not name a control the page would not show for that status', () => {
    for (const [current, status] of [
      ['approved', 'rejected'],
      ['draft', 'withdrawn'],
      ['offer', 'interviewing'],
      [undefined, 'interviewing'],
    ] as const) {
      const message = applicationDedicatedActionMessage({
        currentRecord: current ? { status: current } : null,
        payload: { status },
      });
      expect(message, `${current} to ${status}`).toContain(
        'only after it has been submitted',
      );
    }
  });

  it('points archiving at the Archive action', () => {
    expect(
      applicationDedicatedActionMessage({
        currentRecord: submitted,
        payload: { status: 'archived' },
      }),
    ).toContain('Archive action');
  });

  it('still points a submission at the review page', () => {
    for (const payload of [
      { status: 'submitted' },
      { status: 'submitting' },
      { submittedAt: new Date('2026-06-04T12:00:00.000Z') },
      { status: 'interviewing', submissionMethod: 'company_site' },
    ]) {
      expect(
        applicationDedicatedActionMessage({
          currentRecord: { status: 'approved' },
          payload,
        }),
      ).toBe(
        'Application submission must be recorded from the application review page.',
      );
    }
  });
});
