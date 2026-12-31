import { render } from 'svelte/server';
import { describe, expect, it, vi } from 'vitest';
import ApplicationReviewPage from './+page.svelte';

vi.mock('$app/navigation', () => ({
  beforeNavigate: vi.fn(),
  goto: vi.fn(),
  invalidateAll: vi.fn(),
}));

function renderApplicationReview(
  requiresOverride: boolean,
  options: {
    application?: Record<string, unknown>;
    answersLocked?: boolean;
    finalApprovalMaterialsCurrent?: boolean;
    liveSubmissionAvailable?: boolean;
    outcomes?: {
      label: string;
      note: string;
      occurredOn: string;
      status: string;
    }[];
    questions?: Record<string, unknown>[];
    user?: { id: string } | null;
  } = {},
) {
  return render(ApplicationReviewPage, {
    props: {
      data: {
        ...(options.outcomes ? { outcomes: options.outcomes } : {}),
        application: {
          applyMethod: 'company_site',
          id: 'demo-application',
          status: 'awaiting_user',
          ...options.application,
        },
        answersEditor: {
          ats: '',
          hasSchema: Boolean(options.questions?.length),
          questions: (options.questions ?? []).map((question) => ({
            answered: false,
            control: 'text',
            id: 'q',
            label: 'Fictional question',
            options: [],
            rememberedByDefault: true,
            required: true,
            savedForReuse: false,
            source: 'missing',
            storedValue: '',
            suggested: false,
            value: '',
            ...question,
          })) as never,
          reusableAnswerCount: 0,
        },
        answersLocked: options.answersLocked ?? false,
        liveSubmissionAvailable: options.liveSubmissionAvailable ?? false,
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
        user: options.user,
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

describe('decision panel', () => {
  it('names the missing required answers and withholds approval', () => {
    const { body } = renderApplicationReview(false, {
      questions: [
        { id: 'q_one', label: 'Fictional first' },
        { answered: true, id: 'q_two', label: 'Fictional second', value: 'x' },
        { id: 'q_three', label: 'Fictional third', required: false },
        // A suggestion is not an answer until it is saved.
        {
          id: 'q_four',
          label: 'Fictional fourth',
          source: 'profile',
          suggested: true,
          value: 'Fictional suggestion',
        },
      ],
    });
    const missing = body.slice(
      body.indexOf('aria-label="Required answers missing"'),
      body.indexOf('decision-explainer'),
    );
    expect(missing).toContain('Fictional first');
    expect(missing).toContain('Fictional fourth');
    expect(missing).not.toContain('Fictional second');
    expect(missing).not.toContain('Fictional third');
    expect(body).toMatch(
      /<button class="primary-button[^>]*value="final_submission"[^>]*disabled/,
    );
  });

  it('offers approval once every required answer is stored', () => {
    const { body } = renderApplicationReview(false, {
      questions: [{ answered: true, storedValue: 'x', value: 'x' }],
    });
    expect(body).not.toContain('Required answers missing');
    expect(body).not.toMatch(/value="final_submission"[^>]*disabled/);
  });

  it('says the user submits on the employer’s site and links to it', () => {
    const { body } = renderApplicationReview(false, {
      application: { applicationUrl: 'https://example.invalid/fictional-job' },
    });
    expect(body).toContain('you submit on the employer');
    expect(body).toContain('href="https://example.invalid/fictional-job"');
    expect(body).not.toContain('Auto-submit');
    expect(
      renderApplicationReview(false, { liveSubmissionAvailable: true }).body,
    ).toContain('Approving authorizes sending this application');
  });

  it('shows the answers read-only once they can no longer change', () => {
    const { body } = renderApplicationReview(false, {
      answersLocked: true,
      questions: [{ answered: true, storedValue: 'x', value: 'x' }],
    });
    expect(body).toContain('These answers can no longer be changed.');
    expect(body).toMatch(/<input[^>]*name="answer:q"[^>]*disabled/);
  });

  it('shows only recorded answers once they can no longer change', () => {
    const { body } = renderApplicationReview(false, {
      answersLocked: true,
      questions: [
        {
          answered: false,
          source: 'library',
          suggested: true,
          value: 'Fictional suggestion',
        },
        {
          answered: false,
          control: 'yes_no',
          id: 'q2',
          label: 'Fictional yes or no',
          source: 'library',
          suggested: true,
          value: 'Yes',
        },
      ],
    });
    // A suggestion was never recorded on the application.
    expect(body).not.toContain('Fictional suggestion');
    expect(body).not.toMatch(/<input[^>]*type="radio"[^>]*checked/);
    expect(body).not.toContain('From a saved answer');
  });

  it('has one primary action, with the rest secondary', () => {
    const { body } = renderApplicationReview(false);
    const panel = body.slice(body.indexOf('aria-label="Review decision"'));
    const form = panel.slice(0, panel.indexOf('</form>'));
    expect(form.match(/class="primary-button/g)).toHaveLength(1);
    expect(form).toContain('Request tweaks');
  });

  it('shows the notes on a submitted application and does not offer to reopen it', () => {
    const { body } = renderApplicationReview(false, {
      application: {
        notes: 'Fictional first line.\nFictional second line.',
        status: 'submitted',
        submissionNotes: 'Sent outside the app and recorded afterwards.',
        submittedAt: '2026-11-02T15:12:00.000Z',
      },
    });
    const record = body.slice(body.indexOf('aria-label="Submission record"'));
    expect(body).toContain('class="own-notes');
    expect(body).toContain('Fictional first line.');
    expect(body).toContain('Fictional second line.');
    expect(record).toContain('Sent outside the app and recorded afterwards.');
    expect(body).not.toContain('Request tweaks');
    expect(body).not.toContain('Approve application');
  });

  it('leaves the notes row out when the application has none', () => {
    const { body } = renderApplicationReview(false, {
      application: {
        status: 'submitted',
        submittedAt: '2026-11-02T15:12:00.000Z',
      },
    });
    expect(body).toContain('aria-label="Submission record"');
    expect(body).not.toContain('own-notes');
  });

  it('does not offer to reopen a closed application either', () => {
    for (const status of ['interviewing', 'offer', 'rejected', 'withdrawn']) {
      const { body } = renderApplicationReview(false, {
        application: { status },
      });
      expect(body, status).not.toContain('Request tweaks');
    }
  });

  it('keeps the notes on the page after the application moves on', () => {
    const { body } = renderApplicationReview(false, {
      application: { notes: 'Fictional note.', status: 'interviewing' },
    });
    expect(body).toContain('Fictional note.');
  });

  it('still offers review actions and shows notes before submission', () => {
    const { body } = renderApplicationReview(false, {
      application: { notes: 'Fictional note.' },
    });
    expect(body).toContain('Request tweaks');
    expect(body).toContain('Fictional note.');
  });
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
    expect(body).toContain('Approve application');
    expect(body).not.toContain('Approved for submission');
  });

  it('replaces the approve control with the recorded approval after it lands', () => {
    const { body } = renderApplicationReview(true, {
      application: { ...approvedApplication, packetAssetId: 'packet-1' },
      finalApprovalMaterialsCurrent: true,
      user: { id: 'user-1' },
    });
    expect(body).toContain('Approved for submission');
    expect(body).toContain('datetime="2026-11-02T15:12:00.000Z"');
    expect(body).toContain('by you');
    expect(body).toContain('role="status"');
    expect(body).not.toContain('value="final_submission"');
    expect(body).not.toContain('Only final submission approval authorizes');
    expect(body).not.toContain('Final approval notes');
    expect(body).not.toContain('Posting needs your confirmation');
    expect(body).not.toContain('Regenerate packet');
    expect(body).toContain('action="?/recordSubmission"');
    expect(body).toContain('Mark submitted');
  });

  it('offers reapproval for stale materials without offering regeneration in the approved state', () => {
    const { body } = renderApplicationReview(true, {
      application: approvedApplication,
    });
    expect(body).toContain('Approve application');
    expect(body).not.toContain('Approved for submission');
    expect(body).not.toContain('Mark submitted');
    expect(body).not.toContain('Posting needs your confirmation');
  });

  it('shows the recorded approver when it differs from the signed-in user', () => {
    const { body } = renderApplicationReview(false, {
      application: approvedApplication,
      finalApprovalMaterialsCurrent: true,
      user: { id: 'user-2' },
    });
    expect(body).toContain('by user-1');
  });
});

describe('an application after it has been sent (#461)', () => {
  const submittedAt = '2026-11-02T15:12:00.000Z';
  const outcomes = (body: string) =>
    [...body.matchAll(/name="outcome"[^>]*value="([a-z_]+)"/g)].map(
      (match) => match[1],
    );

  it.each([
    'submitted',
    'interviewing',
    'offer',
    'rejected',
    'withdrawn',
    'archived',
  ])('keeps the submission record at %s', (status) => {
    const { body } = renderApplicationReview(false, {
      application: { status, submissionMethod: 'company_site', submittedAt },
    });
    const record = body.slice(body.indexOf('aria-label="Submission record"'));
    expect(body).toContain('aria-label="Submission record"');
    expect(record).toContain('company_site');
  });

  it('lists recorded outcomes with their day and note (#465)', () => {
    const { body } = renderApplicationReview(false, {
      application: { status: 'rejected', submittedAt },
      outcomes: [
        {
          label: 'Rejected',
          note: '',
          occurredOn: '2026-11-20',
          status: 'rejected',
        },
        {
          label: 'Interviewing',
          note: 'Fictional first call.\nSecond line.',
          occurredOn: '2026-11-09',
          status: 'interviewing',
        },
      ],
    });
    const history = body.slice(body.indexOf('aria-label="Recorded outcomes"'));
    expect(body).toContain('aria-label="Recorded outcomes"');
    // Newest first, as loaded; the day is the calendar day that was entered.
    expect(history.indexOf('Rejected')).toBeLessThan(
      history.indexOf('Interviewing'),
    );
    expect(history).toContain('datetime="2026-11-20"');
    expect(history).toContain('Nov 20, 2026');
    expect(history).toContain('Nov 9, 2026');
    expect(history).toContain('Fictional first call.');
    expect(history.match(/class="outcome-note/g)).toHaveLength(1);
  });

  it('shows no outcome list when nothing was recorded', () => {
    for (const outcomes of [undefined, []]) {
      const { body } = renderApplicationReview(false, {
        application: { status: 'submitted', submittedAt },
        outcomes,
      });
      expect(body).not.toContain('aria-label="Recorded outcomes"');
    }
  });

  it('shows no submission record when none was recorded', () => {
    for (const status of ['rejected', 'archived', 'awaiting_user']) {
      const { body } = renderApplicationReview(false, {
        application: { status },
      });
      expect(body, status).not.toContain('aria-label="Submission record"');
    }
  });

  it.each([
    'application_drafting',
    'manual_submission',
    'submitted',
    'interviewing',
    'offer',
    'rejected',
    'withdrawn',
    'archived',
  ])('does not offer an approval the server would refuse at %s', (status) => {
    const { body } = renderApplicationReview(false, {
      application: { status, submittedAt },
    });
    expect(body).not.toContain('Approve application');
    expect(body).not.toContain('formaction="?/approveFinal"');
    expect(body).not.toContain('Approval notes');
  });

  it.each([
    'draft',
    'awaiting_user',
  ])('still offers approval at %s', (status) => {
    const { body } = renderApplicationReview(false, {
      application: { status },
    });
    expect(body).toContain('formaction="?/approveFinal"');
  });

  it('offers only the outcomes the lifecycle allows from each status', () => {
    const at = (status: string) =>
      outcomes(
        renderApplicationReview(false, { application: { status, submittedAt } })
          .body,
      );
    expect(at('submitted')).toEqual([
      'interviewing',
      'offer',
      'rejected',
      'withdrawn',
    ]);
    expect(at('interviewing')).toEqual(['offer', 'rejected', 'withdrawn']);
    expect(at('offer')).toEqual(['rejected', 'withdrawn']);
    for (const status of [
      'draft',
      'awaiting_user',
      'approved',
      'rejected',
      'withdrawn',
      'archived',
    ]) {
      const { body } = renderApplicationReview(false, {
        application: { status },
      });
      expect(body, status).not.toContain('action="?/recordOutcome"');
    }
  });

  it('says which side ended it, in the control only (#469)', () => {
    const { body } = renderApplicationReview(false, {
      application: { status: 'offer', submittedAt },
    });
    expect(body).toContain('Rejected by the employer');
    expect(body).toContain('Withdrawn by you');
    const ended = renderApplicationReview(false, {
      application: { status: 'withdrawn', submittedAt },
      outcomes: [
        { label: 'Withdrawn', note: '', occurredOn: '', status: 'withdrawn' },
      ],
    });
    expect(ended.body).toContain('What happened next');
    expect(ended.body).not.toContain('Withdrawn by you');
  });

  it('asks for no confirmation until an ending outcome is chosen', () => {
    const { body } = renderApplicationReview(false, {
      application: { status: 'submitted', submittedAt },
    });
    expect(body).toContain('action="?/recordOutcome"');
    expect(body).toContain('name="outcomeDate"');
    expect(body).toContain('name="outcomeNote"');
    expect(body).not.toContain('name="confirmOutcome"');
  });
});
