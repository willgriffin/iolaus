import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  listAdminRecords: vi.fn(),
  listPrivateRecords: vi.fn(),
}));

vi.mock('./admin-data', () => ({
  listAdminRecords: mocks.listAdminRecords,
  requireAdminResource: (slug: string) => ({ slug }),
}));
vi.mock('./private-workspace', () => ({
  listPrivateRecords: mocks.listPrivateRecords,
}));

import {
  presentTaskTitles,
  taskTitleWithContext,
  withTaskTitles,
} from './task-presentation';

const subject = {
  profileId: 'profile-1',
  tenantId: 'tenant-1',
  userId: 'user-1',
};

function task(overrides: Record<string, unknown> = {}) {
  return {
    applicationId: 'app-1',
    id: 'task-1',
    kanbanColumn: 'approved_to_submit',
    status: 'open',
    taskType: 'submit_application',
    title: 'Submit approved application: app-1',
    ...overrides,
  };
}

beforeEach(() => {
  mocks.listPrivateRecords.mockReset();
  mocks.listAdminRecords.mockReset();
  mocks.listPrivateRecords.mockResolvedValue([
    { id: 'app-1', opportunityId: 'opp-1', status: 'submitted' },
    { id: 'app-2', opportunityId: 'opp-2', status: 'approved' },
  ]);
  mocks.listAdminRecords.mockImplementation(
    async (resource: { slug: string }) =>
      resource.slug === 'opportunities'
        ? [
            { companyId: 'company-1', id: 'opp-1', title: 'Platform Engineer' },
            { companyId: '', id: 'opp-2', title: 'Data Engineer' },
          ]
        : [{ id: 'company-1', name: 'Example Co' }],
  );
});

describe('task titles', () => {
  it('replaces a trailing record id with the job and employer', () => {
    expect(
      taskTitleWithContext(
        'Check application status: app-1',
        'app-1',
        'Platform Engineer · Example Co',
      ),
    ).toBe('Check application status: Platform Engineer · Example Co');
  });

  it('drops the id when the job is unknown and leaves other titles alone', () => {
    expect(
      taskTitleWithContext('Check application status: app-1', 'app-1', ''),
    ).toBe('Check application status');
    expect(taskTitleWithContext('Call the recruiter', 'app-1', 'Job')).toBe(
      'Call the recruiter',
    );
    expect(taskTitleWithContext('Call the recruiter', '', 'Job')).toBe(
      'Call the recruiter',
    );
  });
});

describe('presentTaskTitles', () => {
  it('reads the applications owner-scoped and names each job', async () => {
    const titles = await presentTaskTitles(
      [
        task(),
        task({
          applicationId: 'app-2',
          id: 'task-2',
          title: 'Check application status: app-2',
        }),
      ],
      subject,
    );

    expect(mocks.listPrivateRecords).toHaveBeenCalledWith(
      'Application',
      subject,
      { limit: 2, where: { 'id in': ['app-1', 'app-2'] } },
    );
    expect(titles.get('task-1')).toBe(
      'Submit approved application: Platform Engineer · Example Co',
    );
    // No employer on record: the job title alone.
    expect(titles.get('task-2')).toBe(
      'Check application status: Data Engineer',
    );
  });

  it('reads nothing when no task belongs to an application', async () => {
    const titles = await presentTaskTitles(
      [task({ applicationId: '' })],
      subject,
    );
    expect(titles.size).toBe(0);
    expect(mocks.listPrivateRecords).not.toHaveBeenCalled();
    expect(mocks.listAdminRecords).not.toHaveBeenCalled();
  });

  it("resolves nothing for a task whose application is not the owner's", async () => {
    // The owner-scoped read returns no such application.
    mocks.listPrivateRecords.mockResolvedValue([]);
    const titles = await presentTaskTitles([task()], subject);
    expect(titles.size).toBe(0);
    expect(mocks.listAdminRecords).not.toHaveBeenCalled();
  });
});

describe('withTaskTitles', () => {
  it('adds the shown title and replaces no stored field', async () => {
    const stored = task({ status: 'done' });
    const [shown] = await withTaskTitles([stored], subject);
    expect(shown).toEqual({
      ...stored,
      displayTitle:
        'Submit approved application: Platform Engineer · Example Co',
    });
  });

  it('returns a task with no application as it is stored', async () => {
    const stored = task({ applicationId: '', title: '' });
    expect(await withTaskTitles([stored], subject)).toEqual([stored]);
  });

  it('returns the records unchanged without a candidate profile', async () => {
    const records = [task()];
    expect(await withTaskTitles(records, null)).toBe(records);
    expect(
      await withTaskTitles(records, { tenantId: 't', userId: 'u' } as never),
    ).toBe(records);
    expect(mocks.listPrivateRecords).not.toHaveBeenCalled();
  });
});
