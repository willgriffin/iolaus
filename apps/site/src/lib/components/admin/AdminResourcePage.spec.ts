import { render } from 'svelte/server';
import { describe, expect, it, vi } from 'vitest';
import { ADMIN_DOCK_CONTEXT } from '$lib/admin/dock';
import { createAdminListPagination } from '$lib/admin/pagination';
import { getAdminResource } from '$lib/admin/resources';
import { EMPTY_OPPORTUNITY_FILTER_OPTIONS } from '$lib/opportunity-filters';
import AdminResourcePage from './AdminResourcePage.svelte';

const pageData = vi.hoisted(() => ({
  inactiveOpportunitySweep: 'disabled',
}));

vi.mock('$app/state', () => ({
  page: { data: pageData, url: new URL('http://localhost/admin/tasks') },
}));

describe('Inactive-source sweep toolbar', () => {
  it.each([
    ['disabled', false, false, false],
    ['preview', false, true, false],
    ['preview', true, false, false],
    ['full', true, false, true],
  ])('renders the %s mode with a previous preview=%s', (mode, previewed, showPreview, showApply) => {
    const resource = getAdminResource('opportunities');
    if (!resource) throw new Error('Expected Opportunities resource');
    pageData.inactiveOpportunitySweep = mode;
    try {
      const { body } = render(AdminResourcePage, {
        props: {
          data: {
            activeTaskOwnerFilter: 'all',
            activeTaskStatusFilter: 'all',
            activeReviewFilter: 'unsorted',
            candidateSkills: [],
            comboOptions: {},
            opportunityFilterOptions: EMPTY_OPPORTUNITY_FILTER_OPTIONS,
            pagination: createAdminListPagination(0, 1, 100),
            records: [],
            referenceOptions: {},
            resource,
          },
          form: previewed ? { sweep: true, count: 3, notSeenDays: 30 } : null,
        },
        context: new Map([
          [ADMIN_DOCK_CONTEXT, { setResourceContext: () => undefined }],
        ]),
      });
      expect(body.includes('Sweep inactive</span>')).toBe(showPreview);
      expect(body.includes('?/applyInactiveOpportunitySweep')).toBe(showApply);
      if (mode === 'preview' && previewed)
        expect(body).toContain(
          'Shared catalog archival requires operator dispatch.',
        );
    } finally {
      pageData.inactiveOpportunitySweep = 'disabled';
    }
  });
});

describe('AdminResourcePage task loading', () => {
  it('makes Screening Questions discoverable from the actual Preferences list', () => {
    const resource = getAdminResource('preferences');
    if (!resource) throw new Error('Expected Preferences resource');
    const { body } = render(AdminResourcePage, {
      props: {
        data: {
          activeTaskOwnerFilter: 'all',
          activeTaskStatusFilter: 'all',
          activeReviewFilter: 'all',
          candidateSkills: [],
          comboOptions: {},
          opportunityFilterOptions: EMPTY_OPPORTUNITY_FILTER_OPTIONS,
          pagination: createAdminListPagination(0, 1, 250),
          records: [],
          referenceOptions: {},
          resource,
        },
      },
      context: new Map([
        [ADMIN_DOCK_CONTEXT, { setResourceContext: () => undefined }],
      ]),
    });
    expect(body).toContain('href="/admin/preferences/screening-questions"');
    expect(body).toContain('Screening Questions</a>');
  });

  it('shows a retryable error instead of empty workflow lanes', () => {
    const resource = getAdminResource('tasks');
    if (!resource) throw new Error('Expected tasks admin resource fixture');

    const { body } = render(AdminResourcePage, {
      props: {
        data: {
          activeReviewFilter: 'all',
          activeTaskOwnerFilter: 'all',
          activeTaskStatusFilter: 'all',
          candidateSkills: [],
          comboOptions: {},
          error: 'Unable to load tasks.',
          opportunityFilterOptions: EMPTY_OPPORTUNITY_FILTER_OPTIONS,
          pagination: createAdminListPagination(0, 1, 250),
          records: [],
          referenceOptions: {},
          resource,
        },
        onRetry: () => undefined,
      },
      context: new Map([
        [ADMIN_DOCK_CONTEXT, { setResourceContext: () => undefined }],
      ]),
    });

    expect(body).toContain('Unable to load tasks.');
    expect(body).toContain('Try again');
    expect(body).not.toContain('No tasks');
    expect(body.match(/Unable to load tasks\./g)).toHaveLength(1);
  });

  it('keeps stale generic rows visible with an error and retry control', () => {
    const resource = getAdminResource('skills');
    if (!resource) throw new Error('Expected skills admin resource fixture');

    const { body } = render(AdminResourcePage, {
      props: {
        data: {
          activeReviewFilter: 'all',
          activeTaskOwnerFilter: 'all',
          activeTaskStatusFilter: 'all',
          candidateSkills: [],
          comboOptions: {},
          error: 'Unable to refresh skills.',
          opportunityFilterOptions: EMPTY_OPPORTUNITY_FILTER_OPTIONS,
          pagination: createAdminListPagination(1, 1, 250),
          records: [{ id: 'skill-1', label: 'TypeScript' }],
          referenceOptions: {},
          resource,
          stale: true,
        },
        onRetry: () => undefined,
      },
      context: new Map([
        [ADMIN_DOCK_CONTEXT, { setResourceContext: () => undefined }],
      ]),
    });

    expect(body).toContain('Unable to refresh skills.');
    expect(body).toContain('Try again');
    expect(body).toContain('TypeScript');
    expect(body).toContain('resource-record-metadata');
    expect(body).toContain('href="/admin/skills/skill-1/edit"');
    expect(body).toContain('aria-label="Hide from resume"');
  });

  it('renders configured generic fields as labelled card metadata', () => {
    const resource = getAdminResource('skills');
    if (!resource) throw new Error('Expected skills admin resource fixture');

    const { body } = render(AdminResourcePage, {
      props: {
        data: {
          activeReviewFilter: 'all',
          activeTaskOwnerFilter: 'all',
          activeTaskStatusFilter: 'all',
          candidateSkills: [],
          comboOptions: {},
          opportunityFilterOptions: EMPTY_OPPORTUNITY_FILTER_OPTIONS,
          pagination: createAdminListPagination(1, 1, 250),
          referenceOptions: {},
          resource,
          records: [{ id: 'skill-1', label: 'TypeScript', useOnResume: false }],
        },
      },
      context: new Map([
        [ADMIN_DOCK_CONTEXT, { setResourceContext: () => undefined }],
      ]),
    });

    expect(body).toContain('>Label</dt>');
    expect(body).toContain('TypeScript');
    expect(body).toContain('aria-label="Show on resume"');
    expect(body).not.toContain('<table');
  });

  it('keeps application status filtering in the neutral filter dialog', () => {
    const resource = getAdminResource('applications');
    if (!resource)
      throw new Error('Expected applications admin resource fixture');

    const { body } = render(AdminResourcePage, {
      props: {
        data: {
          activeReviewFilter: 'all',
          activeTaskOwnerFilter: 'all',
          activeTaskStatusFilter: 'all',
          candidateSkills: [],
          comboOptions: {},
          opportunityFilterOptions: EMPTY_OPPORTUNITY_FILTER_OPTIONS,
          pagination: createAdminListPagination(0, 1, 250),
          records: [],
          referenceOptions: {},
          resource,
        },
      },
      context: new Map([
        [ADMIN_DOCK_CONTEXT, { setResourceContext: () => undefined }],
      ]),
    });

    expect(body).toContain('aria-label="Filters"');
    expect(body).toContain('id="application-filters-title"');
    expect(body).toContain('Application status');
    expect(body).toContain('value="archived"');
    expect(body).not.toContain('application-header-filters');
  });

  it('keeps Sources controls compact when no workspace header is available', () => {
    const resource = getAdminResource('sources');
    if (!resource) throw new Error('Expected Sources admin resource fixture');

    const { body } = render(AdminResourcePage, {
      props: {
        data: {
          activeReviewFilter: 'all',
          activeTaskOwnerFilter: 'all',
          activeTaskStatusFilter: 'all',
          candidateSkills: [],
          comboOptions: {},
          opportunityFilterOptions: EMPTY_OPPORTUNITY_FILTER_OPTIONS,
          pagination: createAdminListPagination(0, 1, 250),
          records: [],
          referenceOptions: {},
          resource,
        },
      },
      context: new Map([
        [ADMIN_DOCK_CONTEXT, { setResourceContext: () => undefined }],
      ]),
    });

    expect(body).toContain('aria-label="Sources controls"');
    expect(body).toContain('aria-label="Add URL"');
    expect(body).toContain('aria-label="Filters"');
    expect(body).toContain('aria-label="New job source"');
    expect(body).not.toContain('<h1>Sources</h1>');
    expect(body).not.toContain('Your job sources');
    expect(body).not.toContain('Add a job source');
  });
});

describe('AdminResourcePage task list scope and labels', () => {
  function renderTasks(
    statusFilter: string,
    records: Array<Record<string, unknown> & { id: string }>,
  ) {
    const resource = getAdminResource('tasks');
    if (!resource) throw new Error('Expected Tasks resource');
    return render(AdminResourcePage, {
      props: {
        data: {
          activeTaskOwnerFilter: 'all',
          activeTaskStatusFilter: statusFilter,
          activeReviewFilter: 'all',
          candidateSkills: [],
          comboOptions: {},
          opportunityFilterOptions: EMPTY_OPPORTUNITY_FILTER_OPTIONS,
          pagination: createAdminListPagination(records.length, 1, 100),
          records,
          referenceOptions: {},
          resource,
        },
        form: null,
      },
      context: new Map([
        [ADMIN_DOCK_CONTEXT, { setResourceContext: () => undefined }],
      ]),
    }).body;
  }
  const tasks = [
    {
      applicationId: 'application-1',
      displayTitle: 'Check application status: Fictional Role · Fictional Co',
      id: 'task-1',
      kanbanColumn: 'submitted',
      status: 'open',
      title: 'Check application status: application-1',
    },
    {
      id: 'task-2',
      kanbanColumn: 'submitted',
      status: 'done',
      title: 'Fictional finished task',
    },
    {
      created_at: '2026-11-02T15:12:00.000Z',
      id: 'task-3',
      kanbanColumn: 'inbox',
      status: 'open',
      title: '',
    },
  ];

  it('lists open work only by default and offers the finished tasks', () => {
    const body = renderTasks('active', tasks);
    expect(body).toContain('Open work only.');
    expect(body).toContain('href="/admin/tasks?status=all"');
    expect(body).toContain('Show done');
    expect(body).not.toContain('Fictional finished task');
    // The job is named, the stored title with its id is not shown, and the
    // card links to the application.
    expect(body).toContain('Fictional Role · Fictional Co');
    expect(body).not.toContain('Check application status: application-1');
    expect(body).toContain('href="/admin/applications/application-1"');
    // A task stored without a title gets a label from what it does hold.
    expect(body).toContain('Untitled task added 2026-11-02');
  });

  it('lists finished tasks under "all" and offers the way back', () => {
    const body = renderTasks('all', tasks);
    expect(body).toContain('All tasks, including done.');
    expect(body).toContain('href="/admin/tasks"');
    expect(body).toContain('Show open work only');
    expect(body).toContain('Fictional finished task');
  });
});
