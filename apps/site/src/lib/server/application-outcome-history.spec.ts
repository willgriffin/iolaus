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

function audit(
  minute: number,
  toStatus: string,
  options: {
    blocked?: boolean;
    fromStatus?: string;
    note?: string;
    occurredOn?: string;
  } = {},
) {
  return {
    finishedAt: new Date(Date.UTC(2026, 5, 10, 12, minute)).toISOString(),
    inputJson: JSON.stringify({
      action: 'record_outcome',
      fromStatus: options.fromStatus ?? 'submitted',
      toStatus,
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

describe('recordedApplicationOutcomes', () => {
  it('lists outcomes newest first with their day and note', () => {
    expect(
      recordedApplicationOutcomes([
        audit(1, 'interviewing', {
          note: 'Fictional first call.',
          occurredOn: '2026-06-09',
        }),
        audit(5, 'rejected', {
          fromStatus: 'interviewing',
          occurredOn: '2026-06-20',
        }),
      ]),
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

  it('orders by time, not by the order the records arrive in', () => {
    expect(
      recordedApplicationOutcomes([
        audit(5, 'offer', { fromStatus: 'interviewing' }),
        audit(1, 'interviewing'),
      ]).map((outcome) => outcome.status),
    ).toEqual(['offer', 'interviewing']);
  });

  it('leaves out an attempt that was refused after its audit was written', () => {
    expect(
      recordedApplicationOutcomes([
        audit(1, 'interviewing', { note: 'Kept.' }),
        // A second attempt at the same move lost to another change.
        audit(2, 'interviewing', { note: 'Never recorded.' }),
        audit(3, 'interviewing', { blocked: true }),
        audit(4, 'offer', { fromStatus: 'interviewing' }),
      ]).map((outcome) => [outcome.status, outcome.note]),
    ).toEqual([
      ['offer', ''],
      ['interviewing', 'Kept.'],
    ]);
  });

  it('ignores other audits and unreadable records, and drops a malformed day', () => {
    expect(
      recordedApplicationOutcomes([
        { ...audit(1, 'interviewing'), runType: 'application_submission' },
        { ...audit(2, 'interviewing'), status: 'failed' },
        { ...audit(3, 'interviewing'), inputJson: 'not json' },
        { ...audit(4, 'interviewing'), inputJson: '[]' },
        audit(5, 'withdrawn', { occurredOn: 'yesterday' }),
      ]),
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

  beforeEach(() => {
    mocks.listPrivateRecords.mockReset();
  });

  it("reads only this application's outcome audits, for its owner", async () => {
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
      loadRecordedApplicationOutcomes('app-1', subject),
    ).resolves.toHaveLength(1);

    expect(mocks.listPrivateRecords.mock.calls).toEqual([
      [
        'AgentRun',
        subject,
        expect.objectContaining({
          where: { applicationId: 'app-1', runType: 'application_outcome' },
        }),
      ],
      [
        'AgentRun',
        subject,
        expect.objectContaining({
          where: {
            applicationId: 'app-1',
            runType: 'application_outcome_blocked',
          },
        }),
      ],
    ]);
  });

  it('reads nothing without an application', async () => {
    await expect(loadRecordedApplicationOutcomes('', subject)).resolves.toEqual(
      [],
    );
    expect(mocks.listPrivateRecords).not.toHaveBeenCalled();
  });
});
