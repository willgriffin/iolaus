import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ listPrivateRecords: vi.fn() }));
vi.mock('./private-workspace', () => ({
  listPrivateRecords: mocks.listPrivateRecords,
  requireWorkspaceSubject: (subject: unknown) => subject,
}));

import {
  loadRecordedApplicationOutcomes,
  recordedApplicationOutcomes,
} from './application-outcome-history';

let nextId = 0;
function audit(
  minute: number,
  toStatus: string,
  options: {
    attemptAuditId?: string;
    blocked?: boolean;
    date?: boolean;
    fromStatus?: string;
    id?: string;
    note?: string;
    occurredOn?: string;
  } = {},
) {
  const at = new Date(Date.UTC(2026, 5, 10, 12, minute));
  nextId += 1;
  return {
    // Stored rows carry dates; serialized ones carry strings.
    finishedAt: options.date ? at : at.toISOString(),
    id: options.id ?? `audit-${nextId}`,
    inputJson: JSON.stringify({
      action: 'record_outcome',
      fromStatus: options.fromStatus ?? 'submitted',
      toStatus,
      ...(options.attemptAuditId
        ? { attemptAuditId: options.attemptAuditId }
        : {}),
    }),
    outputJson: JSON.stringify(
      options.blocked
        ? { outcome: 'blocked' }
        : { note: options.note ?? '', occurredOn: options.occurredOn ?? '' },
    ),
    runType: options.blocked
      ? 'application_outcome_blocked'
      : 'application_outcome',
    status: options.blocked ? 'failed' : 'succeeded',
  };
}
const summary = (audits: Record<string, unknown>[], currentStatus: string) =>
  recordedApplicationOutcomes(audits, currentStatus).map((outcome) => [
    outcome.status,
    outcome.note,
  ]);

describe('recordedApplicationOutcomes', () => {
  it('lists outcomes newest first with their day and note', () => {
    expect(
      recordedApplicationOutcomes(
        [
          audit(1, 'interviewing', {
            note: 'Fictional first call.',
            occurredOn: '2026-06-09',
          }),
          audit(5, 'rejected', {
            fromStatus: 'interviewing',
            occurredOn: '2026-06-20',
          }),
        ],
        'rejected',
      ),
    ).toEqual([
      {
        label: 'Rejected',
        note: '',
        occurredOn: '2026-06-20',
        status: 'rejected',
      },
      {
        label: 'Interviewing',
        note: 'Fictional first call.',
        occurredOn: '2026-06-09',
        status: 'interviewing',
      },
    ]);
  });

  it('orders by time, with dates or strings, not by arrival order', () => {
    expect(
      summary(
        [
          audit(5, 'offer', { date: true, fromStatus: 'interviewing' }),
          audit(1, 'interviewing'),
        ],
        'offer',
      ),
    ).toEqual([
      ['offer', ''],
      ['interviewing', ''],
    ]);
  });

  it('leaves out the attempt a refusal names, and keeps the one that was recorded', () => {
    // Two attempts at the same move in the same moment: the second was
    // recorded, the first was refused.
    expect(
      summary(
        [
          audit(1, 'interviewing', { id: 'first', note: 'Refused.' }),
          audit(1, 'interviewing', { id: 'second', note: 'Recorded.' }),
          audit(1, 'interviewing', { attemptAuditId: 'first', blocked: true }),
        ],
        'interviewing',
      ),
    ).toEqual([['interviewing', 'Recorded.']]);
  });

  it('withdraws the latest attempt at the move for a refusal that names none', () => {
    expect(
      summary(
        [
          audit(1, 'interviewing', { note: 'Kept.' }),
          audit(2, 'interviewing', { note: 'Never recorded.' }),
          audit(3, 'interviewing', { blocked: true }),
          audit(4, 'offer', { fromStatus: 'interviewing' }),
        ],
        'offer',
      ),
    ).toEqual([
      ['offer', ''],
      ['interviewing', 'Kept.'],
    ]);
  });

  it('shows nothing for an attempt whose status was never written', () => {
    // The audit exists, the application is still submitted, and no refusal
    // was written.
    expect(summary([audit(1, 'interviewing')], 'submitted')).toEqual([]);
  });

  it('shows a retried outcome once, as it was recorded', () => {
    expect(
      summary(
        [
          audit(1, 'interviewing', { note: 'Lost.' }),
          audit(2, 'interviewing', { note: 'Recorded.' }),
        ],
        'interviewing',
      ),
    ).toEqual([['interviewing', 'Recorded.']]);
  });

  it('drops a later attempt that does not lead to the current status', () => {
    expect(
      summary(
        [
          audit(1, 'interviewing', { note: 'Recorded.' }),
          audit(2, 'offer', { fromStatus: 'interviewing', note: 'Lost.' }),
        ],
        'interviewing',
      ),
    ).toEqual([['interviewing', 'Recorded.']]);
  });

  it('keeps the outcomes of an application that was archived afterwards', () => {
    expect(
      summary(
        [
          audit(1, 'interviewing'),
          audit(2, 'rejected', { fromStatus: 'interviewing' }),
        ],
        'archived',
      ),
    ).toEqual([
      ['rejected', ''],
      ['interviewing', ''],
    ]);
  });

  it('ignores other audits and unreadable records, and drops a malformed day', () => {
    expect(
      recordedApplicationOutcomes(
        [
          { ...audit(1, 'withdrawn'), runType: 'application_submission' },
          { ...audit(2, 'withdrawn'), status: 'failed' },
          { ...audit(3, 'withdrawn'), inputJson: 'not json' },
          { ...audit(4, 'withdrawn'), inputJson: '[]' },
          audit(5, 'withdrawn', { occurredOn: 'yesterday' }),
        ],
        'withdrawn',
      ),
    ).toEqual([
      { label: 'Withdrawn', note: '', occurredOn: '', status: 'withdrawn' },
    ]);
  });
});

describe('loadRecordedApplicationOutcomes', () => {
  const subject = {
    profileId: 'profile-1',
    tenantId: 'tenant-1',
    userId: 'user-1',
  } as never;
  const application = { id: 'app-1', status: 'interviewing' };

  beforeEach(() => {
    mocks.listPrivateRecords.mockReset();
  });

  it("reads only this application's outcome audits, with the owner's subject", async () => {
    mocks.listPrivateRecords.mockImplementation(
      async (
        _model: string,
        _subject: unknown,
        query: { where: { runType: string } },
      ) =>
        query.where.runType === 'application_outcome'
          ? [audit(1, 'interviewing')]
          : [],
    );

    await expect(
      loadRecordedApplicationOutcomes(application, subject),
    ).resolves.toHaveLength(1);

    expect(mocks.listPrivateRecords.mock.calls).toEqual([
      [
        'AgentRun',
        subject,
        {
          limit: 50,
          orderBy: 'created_at DESC',
          where: { applicationId: 'app-1', runType: 'application_outcome' },
        },
      ],
      [
        'AgentRun',
        subject,
        {
          limit: 50,
          orderBy: 'created_at DESC',
          where: {
            applicationId: 'app-1',
            runType: 'application_outcome_blocked',
          },
        },
      ],
    ]);
  });

  it('shows no list, and does not fail the page, when the read fails', async () => {
    mocks.listPrivateRecords.mockRejectedValue(new Error('fictional detail'));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(
      loadRecordedApplicationOutcomes(application, subject),
    ).resolves.toEqual([]);
    // The line names the kind of error only.
    expect(logged.mock.calls).toEqual([
      ['{"error":"Error","event":"application_outcomes.unavailable"}'],
    ]);
    logged.mockRestore();
  });

  it('reads nothing without an application', async () => {
    await expect(loadRecordedApplicationOutcomes({}, subject)).resolves.toEqual(
      [],
    );
    expect(mocks.listPrivateRecords).not.toHaveBeenCalled();
  });
});
