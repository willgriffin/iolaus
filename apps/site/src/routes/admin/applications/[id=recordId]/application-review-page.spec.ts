import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import ApplicationReviewPage from './+page.svelte';

function renderApplicationReview(
  requiresOverride: boolean,
  options: {
    application?: Record<string, unknown>;
    finalApprovalMaterialsCurrent?: boolean;
    form?: Record<string, unknown> | null;
  } = {},
) {
  return render(ApplicationReviewPage, {
    props: {
      form: options.form ?? null,
      data: {
        application: {
          applyMethod: 'company_site',
          id: 'demo-application',
          status: 'awaiting_user',
          ...options.application,
        },
        answersEditor: {
          ats: '',
          hasSchema: false,
          questions: [],
          reusableAnswerCount: 0,
        },
        autoSubmit: {
          ats: '',
          hasSchema: false,
          missingRequiredAnswers: [],
          requiredQuestions: [],
        },
        comments: [],
        company: { name: 'Acme' },
        finalApprovalMaterialsCurrent:
          options.finalApprovalMaterialsCurrent ?? false,
        materials: ['packet', 'resume', 'cover_letter', 'answers'].map(
          (materialType) => ({
            materialType,
            label:
              {
                packet: 'Packet',
                resume: 'Resume',
                cover_letter: 'Cover letter',
                answers: 'Answers',
              }[materialType] ?? materialType,
            body: '',
            href: '',
            materialRecordId: materialType,
            materialRecordType: 'ResumeAsset',
            materialVersion: '1',
            path: '',
            pdfHref: '',
            pdfPath: '',
            reviewStatus: 'not_reviewed' as const,
            title: '',
          }),
        ),
        opportunity: { title: 'Senior software engineer' },
        preflight: { requiresOverride },
        submissionOptions: { methods: [], roles: [] },
        submissionTaskId: '',
      },
    },
  });
}

describe('application review packet generation', () => {
  it('keeps the normal fictional-demo review header free of override controls', () => {
    const { body } = renderApplicationReview(false);

    expect(body).toMatch(/<header class="review-header(?: [^"]*)?">/);
    expect(body).toContain('Generate packet');
    expect(body).not.toContain('Posting needs your confirmation');
    expect(body).not.toContain('name="preflightOverrideReason"');
  });

  it('places the required owner override in a dedicated posting review section', () => {
    const { body } = renderApplicationReview(true);

    expect(body).toContain('Posting needs your confirmation');
    expect(body).toMatch(
      /<section class="preflight-review(?: [^"]*)?"[^>]*aria-label="Posting check review"/,
    );
    expect(body).toMatch(
      /<textarea[^>]*name="preflightOverrideReason"[^>]*required/,
    );
    expect(body).not.toMatch(
      /<header class="review-header(?: [^"]*)?">[\s\S]*name="preflightOverrideReason"[\s\S]*?<\/header>/,
    );
  });
});

it('defaults to Opportunity and hides internal packet and material-only actions', () => {
  const { body } = renderApplicationReview(false);
  const tabs =
    body.match(/<nav[^>]*class="material-tabs[^>]*>([\s\S]*?)<\/nav>/)?.[1] ??
    '';
  expect(tabs).toMatch(/aria-current="page"[^>]*>Opportunity/);
  expect(tabs).toMatch(
    /Opportunity[\s\S]*Resume[\s\S]*Cover letter[\s\S]*Q&amp;A/,
  );
  expect(tabs).not.toContain('Packet');
  expect(body).toContain('Opportunity overview');
  expect(body).not.toContain('Packet comments');
  expect(body).not.toContain('Mark material reviewed');
  expect(body).not.toContain('Save comments');
  expect(body).toContain('name="finalSubmissionIntent"');
  expect(body).toContain('value="final_submission"');
});

describe('final submission approval feedback', () => {
  const approvedApplication = {
    finalApprovalAt: '2026-11-02T15:12:00.000Z',
    finalApprovalKind: 'final_submission',
    finalApprovedByUserId: 'user-1',
    status: 'approved',
  };

  it('offers the approve control before approval', () => {
    const { body } = renderApplicationReview(false);
    expect(body).toContain('Approve final submission');
    expect(body).not.toContain('Approved for submission');
  });

  it('replaces the approve control with the recorded approval after it lands', () => {
    const { body } = renderApplicationReview(false, {
      application: approvedApplication,
      finalApprovalMaterialsCurrent: true,
    });
    expect(body).toContain('Approved for submission');
    expect(body).not.toContain('value="final_submission"');
    expect(body).not.toContain('Only final submission approval authorizes');
  });

  it('announces the approval result returned by the form action', () => {
    const { body } = renderApplicationReview(false, {
      application: approvedApplication,
      finalApprovalMaterialsCurrent: true,
      form: { status: 'approved' },
    });
    expect(body).toMatch(/role="status"[^>]*>[^<]*Final submission approved/);
  });
});
