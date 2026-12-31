import { beforeEach, describe, expect, it, vi } from 'vitest';
import { questionScreeningFixture } from '../question-screening-projection.test-support.js';

const taskPresentationMock = vi.hoisted(() => ({
  withTaskTitles: vi.fn(async (records: unknown[]) => records),
}));
vi.mock('./task-presentation.js', () => taskPresentationMock);

const mocks = vi.hoisted(() => {
  const collections = new Map<
    string,
    { get?: ReturnType<typeof vi.fn>; list: ReturnType<typeof vi.fn> }
  >();

  return {
    collections,
    digDeeperOnOpportunity: vi.fn(),
    sweepInactiveSourceOpportunities: vi.fn(),
    effectivePermissions: [] as string[],
    countAdminResourceRecords: vi.fn(),
    countOpportunityRecords: vi.fn(),
    createAdminRecord: vi.fn(),
    createOpportunityQueryFingerprint: vi.fn(() => 'query-fingerprint'),
    createDraftApplicationForOpportunity: vi.fn(),
    createFactIntakeFromText: vi.fn(),
    deleteAdminRecord: vi.fn(),
    enqueueOpportunityIntelligence: vi.fn(),
    enqueueSourceCrawl: vi.fn(),
    getCollection: vi.fn(async (className: string) => {
      return (
        collections.get(className) ?? {
          list: vi.fn(async () => []),
        }
      );
    }),
    getAdminRecord: vi.fn(),
    listAdminRecords: vi.fn(),
    listCurrentDiscoveryMatches: vi.fn(
      async (ids: string[]) =>
        new Map(ids.map((id) => [id, { score: 85, reasons: [] }])),
    ),
    listAdminFormOptions: vi.fn(),
    listComboOptions: vi.fn(),
    listOpportunityFilterOptions: vi.fn(),
    listOpportunityPageIds: vi.fn(),
    listPageReferenceOptions: vi.fn(),
    listPrivateRecords: vi.fn(),
    listReferenceOptions: vi.fn(),
    processRecommendationTask: vi.fn(),
    requireAdminResource: vi.fn(),
    acceptOpportunityForApplication: vi.fn(),
    ensureOpportunityForSentApplication: vi.fn(),
    getPrivateRecord: vi.fn(),
    recordApplicationOutcome: vi.fn(),
    recordApplicationSubmission: vi.fn(),
    recordApplicationSubmissionBlocker: vi.fn(),
    recordSentApplication: vi.fn(),
    bulkUpdateOpportunityReviews: vi.fn(),
    ensureCompanyResearch: vi.fn(),
    updateOpportunityReview: vi.fn(),
    serializeRecord: vi.fn((record: unknown) => record),
    syncRecommendedOpportunityDecisionTasks: vi.fn(),
    updateAdminRecord: vi.fn(),
    isOpportunityIntelligenceEnqueueError: vi.fn(),
    loadCurrentScreeningQuestionAssessmentProjections: vi.fn(async () =>
      Object.assign(new Map(), {
        questionScreeningEnabled: false,
        questionScreeningStatuses: new Map(),
      }),
    ),
    loadCurrentOpportunityAssessmentProjections: vi.fn(),
    loadCurrentPartialOpportunityAssessmentProjections: vi.fn(
      async () => new Map(),
    ),
    loadOpportunityAssessmentQueryContext: vi.fn(async () => ({
      assessmentCandidateMaterialFingerprint: 'candidate-material-test',
      assessmentPreferencesFingerprint: 'preferences-test',
    })),
    loadCurrentOpportunityReviewOverlays: vi.fn(async () => new Map()),
    loadOpportunityScreeningProjectionPages: vi.fn(async () => new Map()),
    loadCurrentOpportunityVideoRequirementsProjections: vi.fn(
      async () => new Map(),
    ),
    loadCurrentSourceEligibilityProjections: vi.fn(async () => new Map()),
    loadCurrentOpportunityResumeFitReviewProjections: vi.fn(async () =>
      Object.assign(new Map(), { completeReviewStatuses: new Map() }),
    ),
    latestPostingPreflightStatus: vi.fn(async (id: string) => ({
      checkedAt: '2026-09-01T00:00:00.000Z',
      reason: 'http_ok',
      state: id === 'opp-1' ? 'live' : 'never_preflighted',
    })),
    loadTriageQueue: vi.fn(async () => ({
      candidates: [{ id: 'opp-1', title: 'Staff engineer' }],
      limit: 3,
      offset: 0,
      total: 3,
    })),
  };
});

vi.mock('./opportunity-deep-dive.js', () => ({
  digDeeperOnOpportunity: mocks.digDeeperOnOpportunity,
}));

vi.mock('./opportunity-sweep', () => ({
  sweepInactiveSourceOpportunities: mocks.sweepInactiveSourceOpportunities,
}));

vi.mock('./admin-data', () => ({
  countAdminResourceRecords: mocks.countAdminResourceRecords,
  createAdminRecord: mocks.createAdminRecord,
  DEFAULT_ADMIN_RECORD_PAGE_SIZE: 250,
  deleteAdminRecord: mocks.deleteAdminRecord,
  getAdminRecord: mocks.getAdminRecord,
  listAdminRecords: mocks.listAdminRecords,
  listAdminFormOptions: mocks.listAdminFormOptions,
  listComboOptions: mocks.listComboOptions,
  listPageReferenceOptions: mocks.listPageReferenceOptions,
  listReferenceOptions: mocks.listReferenceOptions,
  requireAdminResource: mocks.requireAdminResource,
  serializeRecord: mocks.serializeRecord,
  updateAdminRecord: mocks.updateAdminRecord,
}));

vi.mock('./opportunity-intelligence-job', () => ({
  enqueueOpportunityIntelligenceWithStatus:
    mocks.enqueueOpportunityIntelligence,
  isOpportunityIntelligenceEnqueueError:
    mocks.isOpportunityIntelligenceEnqueueError,
}));

vi.mock('./private-workspace', () => ({
  getPrivateRecord: mocks.getPrivateRecord,
  listPrivateRecords: mocks.listPrivateRecords,
}));

vi.mock('./screening-question-assessment-service', () => ({
  loadCurrentScreeningQuestionAssessmentProjections:
    mocks.loadCurrentScreeningQuestionAssessmentProjections,
}));
vi.mock('./opportunity-assessment-store', () => ({
  loadCurrentOpportunityAssessmentProjections:
    mocks.loadCurrentOpportunityAssessmentProjections,
  loadOpportunityAssessmentQueryContext:
    mocks.loadOpportunityAssessmentQueryContext,
}));

vi.mock('./opportunity-assessment-partial-projection', () => ({
  loadCurrentPartialOpportunityAssessmentProjections:
    mocks.loadCurrentPartialOpportunityAssessmentProjections,
}));

vi.mock('./opportunity-review-overlay', () => ({
  loadCurrentOpportunityReviewOverlays:
    mocks.loadCurrentOpportunityReviewOverlays,
}));

vi.mock('./opportunity-source-eligibility-projection.js', () => ({
  loadCurrentSourceEligibilityProjections:
    mocks.loadCurrentSourceEligibilityProjections,
}));

vi.mock('./opportunity-resume-fit-review-projection.js', () => ({
  loadCurrentOpportunityResumeFitReviewProjections:
    mocks.loadCurrentOpportunityResumeFitReviewProjections,
}));

vi.mock('./opportunity-video-requirements-projection', () => ({
  loadCurrentOpportunityVideoRequirementsProjections:
    mocks.loadCurrentOpportunityVideoRequirementsProjections,
}));

vi.mock('./application-workflow', () => ({
  acceptOpportunityForApplication: mocks.acceptOpportunityForApplication,
  recordApplicationOutcome: mocks.recordApplicationOutcome,
  recordApplicationSubmission: mocks.recordApplicationSubmission,
  recordApplicationSubmissionBlocker: mocks.recordApplicationSubmissionBlocker,
  recordSentApplication: mocks.recordSentApplication,
  ensureCompanyResearch: mocks.ensureCompanyResearch,
  processRecommendationTask: mocks.processRecommendationTask,
  syncRecommendedOpportunityDecisionTasks:
    mocks.syncRecommendedOpportunityDecisionTasks,
}));

vi.mock('./job-search-webmcp.js', () => ({
  ensureOpportunityForSentApplication:
    mocks.ensureOpportunityForSentApplication,
}));

vi.mock('./fact-workflow', () => ({
  acceptFactCandidate: vi.fn(),
  createFactIntakeFromText: mocks.createFactIntakeFromText,
}));

vi.mock('./application-package', () => ({
  bulkUpdateOpportunityReviews: mocks.bulkUpdateOpportunityReviews,
  createDraftApplicationForOpportunity:
    mocks.createDraftApplicationForOpportunity,
  updateOpportunityReview: mocks.updateOpportunityReview,
}));

// These route units retain the native principal/operation gate, while identity
// rows and the resolver result are explicit fixtures. Native RBAC revocation
// is exercised against real tables in owner-principal.spec.ts.
vi.mock('@happyvertical/smrt-users', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@happyvertical/smrt-users')>();
  return {
    ...actual,
    UserCollection: {
      create: async () => ({
        get: async ({ id }: { id: string }) =>
          id === 'user-1' ? { id, isActive: () => true } : null,
      }),
    },
    TenantCollection: {
      create: async () => ({
        get: async ({ id }: { id: string }) =>
          id === 'tenant-1' ? { id, isActive: () => true } : null,
      }),
    },
    MembershipCollection: {
      create: async () => ({
        findByUserAndTenant: async (userId: string, tenantId: string) =>
          userId === 'user-1' && tenantId === 'tenant-1'
            ? { roleId: 'role-1', status: 'active', userId, tenantId }
            : null,
      }),
    },
  };
});

vi.mock('./smrt', () => ({
  getCollection: mocks.getCollection,
  getRequestScopedSmrtOptions: vi.fn(() => ({ db: ':memory:' })),
}));

vi.mock('./source-schedules', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./source-schedules')>()),
  enqueueSourceCrawl: mocks.enqueueSourceCrawl,
}));

vi.mock('./posting-preflight-status', () => ({
  latestPostingPreflightStatus: mocks.latestPostingPreflightStatus,
}));

// The triage preset itself stays real, so the queue request the action builds
// is asserted against the shared filter model rather than against a stub.
vi.mock('./opportunity-triage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./opportunity-triage')>()),
  loadTriageQueue: mocks.loadTriageQueue,
}));

vi.mock('./matching-projection-read.js', () => ({
  getMatchingDiscoveryProgress: vi.fn(async () => ({
    status: 'ready',
    qualified: 0,
  })),
}));
vi.mock('./admin-opportunity-query', () => ({
  discoveryMatchForRecord: (
    matches: Map<string, unknown>,
    record: { id: string },
  ) => matches.get(record.id),
  listCurrentDiscoveryMatches: mocks.listCurrentDiscoveryMatches,
  countOpportunityRecords: mocks.countOpportunityRecords,
  createOpportunityQueryFingerprint: mocks.createOpportunityQueryFingerprint,
  listOpportunityFilterOptions: mocks.listOpportunityFilterOptions,
  listOpportunityPageIds: mocks.listOpportunityPageIds,
  loadOpportunityScreeningProjectionPages:
    mocks.loadOpportunityScreeningProjectionPages,
  OPPORTUNITY_TABLE_PAGE_SIZE: 100,
}));

function formRequest(opportunityIds: string[]): Request {
  const form = new FormData();
  for (const opportunityId of opportunityIds) {
    form.append('opportunityId', opportunityId);
  }
  return new Request('http://localhost/admin/opportunities', {
    body: form,
    method: 'POST',
  });
}

function postForm(path: string, fields: Record<string, string>): Request {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  return new Request(`http://localhost${path}`, { body: form, method: 'POST' });
}

/** Native catalog permissions required by the tested route actions. */
const ownerPermissions = [
  ...['opportunityplaces', 'opportunityroles', 'opportunitytags'].flatMap(
    (collection) =>
      ['create', 'delete', 'read'].map((action) => `${collection}.${action}`),
  ),
  'companies.create',
  'opportunities.create',
  'opportunities.update',
  'workflow.application.prepare',
  'workflow.application.review',
  'workflow.assessment.execute',
  'workflow.audit.record',
  'workflow.profile.manage',
  'workflow.task.sync',
];

function without(...denied: string[]): string[] {
  return ownerPermissions.filter((slug) => !denied.includes(slug));
}

const workspaceSubject = {
  profileId: 'profile-1',
  tenantId: 'tenant-1',
  userId: 'user-1',
};

function ownerLocals(permissions: string[] = ownerPermissions) {
  mocks.effectivePermissions = [...permissions];
  return {
    membership: {
      roleId: 'role-1',
      status: 'active',
      tenantId: 'tenant-1',
      userId: 'user-1',
    },
    permissions,
    tenantId: 'tenant-1',
    user: { id: 'user-1' },
    workspaceSubject,
  };
}

function auditEntries(info: { mock: { calls: unknown[][] } }) {
  return info.mock.calls
    .map(([line]) => {
      try {
        return JSON.parse(String(line)) as Record<string, unknown>;
      } catch {
        return null;
      }
    })
    .filter(
      (entry): entry is Record<string, unknown> =>
        entry?.event === 'owner_principal.audit',
    );
}

// SMRT dependencies load their native runtime outside the app module mock, so
// intercept its actual resolver method, rather than replacing the app export.
// Its result is fixture-owned; the native context and exact operation catalog
// assertion still run, and each deny case removes its required capability.
beforeEach(async () => {
  const { PermissionResolver } = await import('@happyvertical/smrt-users');
  vi.spyOn(
    PermissionResolver.prototype,
    'resolvePermissions',
  ).mockImplementation(async (userId: string, tenantId: string) => ({
    permissions: new Set(
      userId === 'user-1' && tenantId === 'tenant-1'
        ? mocks.effectivePermissions
        : [],
    ),
    membershipId: 'membership-fixture',
    roleId: 'role-1',
    groupIds: [],
    deniedPermissionIds: [],
    inheritedFromTenantId: null,
    ancestorReadFromTenantIds: [],
  }));
});

describe('admin-resource-route', () => {
  beforeEach(() => {
    mocks.countAdminResourceRecords.mockReset();
    mocks.countOpportunityRecords.mockReset();
    mocks.createAdminRecord.mockReset();
    mocks.createDraftApplicationForOpportunity.mockReset();
    mocks.createFactIntakeFromText.mockReset();
    mocks.collections.clear();
    mocks.collections.set('CandidateProfile', {
      get: vi.fn(async () => ({
        active: true,
        id: workspaceSubject.profileId,
        ownerUserId: workspaceSubject.userId,
        tenantId: workspaceSubject.tenantId,
      })),
      list: vi.fn(async () => []),
    });
    mocks.deleteAdminRecord.mockReset();
    mocks.enqueueOpportunityIntelligence.mockReset();
    mocks.enqueueSourceCrawl.mockReset();
    mocks.getCollection.mockClear();
    mocks.getAdminRecord.mockReset();
    mocks.isOpportunityIntelligenceEnqueueError.mockReset();
    mocks.loadCurrentPartialOpportunityAssessmentProjections.mockReset();
    mocks.loadCurrentPartialOpportunityAssessmentProjections.mockResolvedValue(
      new Map(),
    );
    mocks.loadCurrentScreeningQuestionAssessmentProjections.mockReset();
    mocks.loadCurrentScreeningQuestionAssessmentProjections.mockResolvedValue(
      Object.assign(new Map(), {
        questionScreeningEnabled: false,
        questionScreeningStatuses: new Map(),
      }),
    );
    mocks.loadCurrentOpportunityAssessmentProjections.mockReset();
    mocks.loadCurrentOpportunityAssessmentProjections.mockResolvedValue(
      new Map(),
    );
    mocks.loadOpportunityAssessmentQueryContext.mockReset();
    mocks.loadOpportunityAssessmentQueryContext.mockResolvedValue({
      assessmentCandidateMaterialFingerprint: 'candidate-material-test',
      assessmentPreferencesFingerprint: 'preferences-test',
    });
    mocks.loadCurrentOpportunityReviewOverlays.mockReset();
    mocks.loadCurrentOpportunityReviewOverlays.mockResolvedValue(new Map());
    mocks.loadOpportunityScreeningProjectionPages.mockReset();
    mocks.loadOpportunityScreeningProjectionPages.mockResolvedValue(new Map());
    mocks.loadCurrentOpportunityVideoRequirementsProjections.mockReset();
    mocks.loadCurrentOpportunityVideoRequirementsProjections.mockResolvedValue(
      new Map(),
    );
    mocks.listAdminRecords.mockReset();
    mocks.listAdminFormOptions.mockReset();
    mocks.listAdminFormOptions.mockImplementation(
      async (resources: readonly unknown[]) =>
        resources.map(() => ({ comboOptions: {}, referenceOptions: {} })),
    );
    mocks.listComboOptions.mockReset();
    mocks.listOpportunityFilterOptions.mockReset();
    mocks.listOpportunityFilterOptions.mockResolvedValue({
      employmentTypes: [],
      freshness: [],
      seniorities: [],
      skills: [],
      statuses: [],
      workModes: [],
    });
    mocks.listOpportunityPageIds.mockReset();
    mocks.listReferenceOptions.mockReset();
    mocks.listPageReferenceOptions.mockReset();
    mocks.listPageReferenceOptions.mockResolvedValue({});
    mocks.listPrivateRecords.mockReset();
    mocks.listPrivateRecords.mockResolvedValue([]);
    mocks.processRecommendationTask.mockReset();
    mocks.requireAdminResource.mockReset();
    mocks.acceptOpportunityForApplication.mockReset();
    mocks.bulkUpdateOpportunityReviews.mockReset();
    mocks.ensureCompanyResearch.mockReset();
    mocks.updateOpportunityReview.mockReset();
    mocks.serializeRecord.mockClear();
    mocks.syncRecommendedOpportunityDecisionTasks.mockReset();
    mocks.updateAdminRecord.mockReset();
  });

  describe('triage deep-dive authority', () => {
    const permissions = [
      'opportunities.read',
      'companies.read',
      'workflow.application.review',
    ];
    beforeEach(() => {
      mocks.digDeeperOnOpportunity.mockReset();
      mocks.digDeeperOnOpportunity.mockResolvedValue({
        humanReviewStatus: 'maybe',
        failed: [],
        steps: [],
      });
    });
    it('allows the curated review workflow and preserves omitted fields', async () => {
      const { digDeeperOpportunityAction } = await import(
        './admin-resource-route'
      );
      await digDeeperOpportunityAction(
        postForm('/admin/opportunities', { opportunityId: 'opp-1' }),
        ownerLocals(permissions),
      );
      expect(mocks.digDeeperOnOpportunity).toHaveBeenCalledWith({
        opportunityId: 'opp-1',
        subject: workspaceSubject,
        user: { id: 'user-1' },
        humanRating: undefined,
        humanReviewNotes: undefined,
      });
    });
    it.each(
      permissions,
    )('refuses missing %s before writing a decision', async (denied) => {
      const { digDeeperOpportunityAction } = await import(
        './admin-resource-route'
      );
      await expect(
        digDeeperOpportunityAction(
          postForm('/admin/opportunities', { opportunityId: 'opp-1' }),
          ownerLocals(permissions.filter((p) => p !== denied)),
        ),
      ).rejects.toMatchObject({ status: 403 });
      expect(mocks.digDeeperOnOpportunity).not.toHaveBeenCalled();
    });
    it('refuses revoked authority and a foreign profile', async () => {
      const { digDeeperOpportunityAction } = await import(
        './admin-resource-route'
      );
      const locals = ownerLocals(permissions);
      mocks.effectivePermissions = [];
      await expect(
        digDeeperOpportunityAction(
          postForm('/admin/opportunities', { opportunityId: 'opp-1' }),
          locals,
        ),
      ).rejects.toMatchObject({ status: 403 });
      const foreign = ownerLocals(permissions);
      foreign.workspaceSubject = {
        ...workspaceSubject,
        profileId: 'foreign-profile',
      };
      await expect(
        digDeeperOpportunityAction(
          postForm('/admin/opportunities', { opportunityId: 'opp-1' }),
          foreign,
        ),
      ).rejects.toBeDefined();
      expect(mocks.digDeeperOnOpportunity).not.toHaveBeenCalled();
    });
  });

  describe('inactive sweep authority', () => {
    const permissions = [
      'opportunities.read',
      'opportunities.update',
      'sources.read',
      'workflow.audit.record',
    ];
    beforeEach(() => {
      mocks.sweepInactiveSourceOpportunities.mockReset();
      mocks.sweepInactiveSourceOpportunities.mockResolvedValue({
        applied: false,
        archivedCount: 0,
        count: 0,
        message: 'Nothing matches',
        filter: { notSeenDays: 30 },
        reviewTasksClosed: 0,
        sample: [],
        skippedCount: 0,
      });
    });
    it.each([
      true,
      false,
    ])('uses curated authority with dryRun=%s', async (dryRun) => {
      const actions = await import('./admin-resource-route');
      const action = dryRun
        ? actions.previewInactiveOpportunitySweepAction
        : actions.applyInactiveOpportunitySweepAction;
      await action(
        postForm('/admin/opportunities', { notSeenDays: '30' }),
        ownerLocals(permissions),
      );
      expect(mocks.sweepInactiveSourceOpportunities).toHaveBeenCalledWith({
        allowSharedOperatorPreview: dryRun,
        dryRun,
        notSeenDays: '30',
        user: { id: 'user-1' },
      });
    });
    it.each(
      permissions,
    )('refuses missing %s before service access', async (denied) => {
      const { previewInactiveOpportunitySweepAction } = await import(
        './admin-resource-route'
      );
      await expect(
        previewInactiveOpportunitySweepAction(
          postForm('/admin/opportunities', {}),
          ownerLocals(permissions.filter((p) => p !== denied)),
        ),
      ).rejects.toMatchObject({ status: 403 });
      expect(mocks.sweepInactiveSourceOpportunities).not.toHaveBeenCalled();
    });
    it('refuses revoked permission and mismatched profile', async () => {
      const { previewInactiveOpportunitySweepAction } = await import(
        './admin-resource-route'
      );
      const locals = ownerLocals(permissions);
      mocks.effectivePermissions = [];
      await expect(
        previewInactiveOpportunitySweepAction(
          postForm('/admin/opportunities', {}),
          locals,
        ),
      ).rejects.toMatchObject({ status: 403 });
      const foreign = ownerLocals(permissions);
      foreign.workspaceSubject = {
        ...workspaceSubject,
        profileId: 'foreign-profile',
      };
      await expect(
        previewInactiveOpportunitySweepAction(
          postForm('/admin/opportunities', {}),
          foreign,
        ),
      ).rejects.toBeDefined();
      expect(mocks.sweepInactiveSourceOpportunities).not.toHaveBeenCalled();
    });
  });

  it('queues only native assessment for the verified selected subject from the detail action', async () => {
    const { processOpportunityAction } = await import('./admin-resource-route');
    const { getCurrentWorkspaceSubject } = await import('./workspace-subject');
    mocks.collections.set('CandidateProfile', {
      get: vi.fn(async () => ({
        active: true,
        id: workspaceSubject.profileId,
        ownerUserId: workspaceSubject.userId,
        tenantId: workspaceSubject.tenantId,
      })),
      list: vi.fn(async () => []),
    });
    mocks.enqueueOpportunityIntelligence.mockImplementation(async () => {
      expect(getCurrentWorkspaceSubject()).toEqual(workspaceSubject);
      return {
        enqueued: true,
        job: { id: 'assessment-job-1' },
        stage: 'private_assessment',
      };
    });
    const result = await processOpportunityAction(
      postForm('/admin/opportunities/opp-1', {
        opportunityId: 'opp-1',
        profileId: 'foreign-profile',
        modes: 'all',
      }),
      ownerLocals(),
    );
    expect(mocks.enqueueOpportunityIntelligence).toHaveBeenCalledWith('opp-1', {
      modes: 'assessment',
    });
    expect(result).toMatchObject({
      jobId: 'assessment-job-1',
      stage: 'private_assessment',
      status: 'queued',
    });
  });

  it('reports source preparation pending without claiming private assessment was queued', async () => {
    const { processOpportunityAction } = await import('./admin-resource-route');
    mocks.collections.set('CandidateProfile', {
      get: vi.fn(async () => ({
        active: true,
        id: workspaceSubject.profileId,
        ownerUserId: workspaceSubject.userId,
        tenantId: workspaceSubject.tenantId,
      })),
      list: vi.fn(async () => []),
    });
    const sourceDependency = {
      kind: 'requirement_coverage',
      sourceContentFingerprint: 'source-fp',
      sourceContentVersion: 1,
      dedupeKey: 'requirement-coverage/v1:opp-1:source-fp:1',
    };
    mocks.enqueueOpportunityIntelligence.mockResolvedValue({
      enqueued: true,
      job: { id: 'source-job-1' },
      sourceDependency,
      stage: 'source_preparation',
    });
    const result = await processOpportunityAction(
      postForm('/admin/opportunities/opp-1', { opportunityId: 'opp-1' }),
      ownerLocals(),
    );
    expect(result).toMatchObject({
      jobId: 'source-job-1',
      sourceDependency,
      stage: 'source_preparation',
      status: 'queued',
    });
    expect(result.message).toContain('Source preparation queued');
    expect(result.message).toContain('will follow');
  });

  it('denies detail assessment without its native workflow permission', async () => {
    const { processOpportunityAction } = await import('./admin-resource-route');
    await expect(
      processOpportunityAction(
        formRequest(['opp-1']),
        ownerLocals(without('workflow.assessment.execute')),
      ),
    ).rejects.toMatchObject({ body: { message: 'Forbidden' }, status: 403 });
    expect(mocks.enqueueOpportunityIntelligence).not.toHaveBeenCalled();
  });

  it('denies detail assessment with no verified selected candidate profile', async () => {
    const { processOpportunityAction } = await import('./admin-resource-route');
    await expect(
      processOpportunityAction(formRequest(['opp-1']), {
        ...ownerLocals(),
        workspaceSubject: {
          tenantId: workspaceSubject.tenantId,
          userId: workspaceSubject.userId,
        },
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(mocks.enqueueOpportunityIntelligence).not.toHaveBeenCalled();
  });

  it('revalidates selected candidate ownership before queueing detail assessment', async () => {
    const { processOpportunityAction } = await import('./admin-resource-route');
    mocks.collections.set('CandidateProfile', {
      get: vi.fn(async () => ({
        active: true,
        id: workspaceSubject.profileId,
        ownerUserId: 'foreign-user',
        tenantId: workspaceSubject.tenantId,
      })),
      list: vi.fn(async () => []),
    });
    await expect(
      processOpportunityAction(formRequest(['opp-1']), ownerLocals()),
    ).rejects.toMatchObject({ status: 403 });
    expect(mocks.enqueueOpportunityIntelligence).not.toHaveBeenCalled();
  });

  it("forwards the owner's explicit inconclusive-posting override to a recommendation decision", async () => {
    mocks.processRecommendationTask.mockResolvedValue({ status: 'accepted' });
    const form = new FormData();
    form.set('deciderProfileId', 'profile-1');
    form.set('decision', 'accept_to_apply');
    form.set(
      'preflightOverrideReason',
      'I checked the employer posting and it remains open.',
    );
    form.set('reason', 'Proceed with this role.');
    form.set('taskId', 'task-1');

    const { processRecommendationTaskAction } = await import(
      './admin-resource-route'
    );
    await processRecommendationTaskAction(
      new Request('http://localhost/admin/tasks', {
        body: form,
        method: 'POST',
      }),
      ownerLocals(),
    );

    expect(mocks.processRecommendationTask).toHaveBeenCalledWith({
      decision: 'accept_to_apply',
      preflightOverrideReason:
        'I checked the employer posting and it remains open.',
      reason: 'Proceed with this role.',
      subject: workspaceSubject,
      taskId: 'task-1',
      user: { id: 'user-1' },
    });
  }, 15_000);

  it('runs recommendation decisions as the owner principal and audits them', async () => {
    mocks.processRecommendationTask.mockResolvedValue({ status: 'deferred' });
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const { processRecommendationTaskAction } = await import(
      './admin-resource-route'
    );

    const result = await processRecommendationTaskAction(
      postForm('/admin/tasks', { decision: 'defer', taskId: 'task-1' }),
      ownerLocals(),
    );

    expect(result).toEqual({ status: 'deferred' });
    expect(mocks.processRecommendationTask).toHaveBeenCalledWith(
      expect.objectContaining({
        decision: 'defer',
        subject: workspaceSubject,
        taskId: 'task-1',
        user: { id: 'user-1' },
      }),
    );
    expect(auditEntries(info)).toContainEqual(
      expect.objectContaining({
        action: 'admin.processRecommendationTask',
        actorUserId: 'user-1',
        agentClass: 'iolaus/owner',
        metadata: {
          operations: [
            { action: 'application.review', collection: 'workflow' },
            { action: 'task.sync', collection: 'workflow' },
          ],
        },
        onBehalfOfUserId: 'user-1',
        tenantId: 'tenant-1',
      }),
    );
    info.mockRestore();
  });

  it('refuses recommendation decisions without decisions.create', async () => {
    const { processRecommendationTaskAction } = await import(
      './admin-resource-route'
    );

    await expect(
      processRecommendationTaskAction(
        postForm('/admin/tasks', { decision: 'defer', taskId: 'task-1' }),
        ownerLocals(without('workflow.application.review')),
      ),
    ).rejects.toMatchObject({ body: { message: 'Forbidden' }, status: 403 });
    expect(mocks.processRecommendationTask).not.toHaveBeenCalled();
  });

  it('refuses accepted recommendation decisions without applications.create', async () => {
    const { processRecommendationTaskAction } = await import(
      './admin-resource-route'
    );

    await expect(
      processRecommendationTaskAction(
        postForm('/admin/tasks', {
          decision: 'accept_to_apply',
          taskId: 'task-1',
        }),
        ownerLocals(without('workflow.application.prepare')),
      ),
    ).rejects.toMatchObject({ body: { message: 'Forbidden' }, status: 403 });
    expect(mocks.processRecommendationTask).not.toHaveBeenCalled();
  });

  it('refuses accepted recommendation decisions without the AgentRun audit surrogate', async () => {
    const { processRecommendationTaskAction } = await import(
      './admin-resource-route'
    );

    await expect(
      processRecommendationTaskAction(
        postForm('/admin/tasks', {
          decision: 'accept_to_apply',
          taskId: 'task-1',
        }),
        ownerLocals(without('workflow.task.sync')),
      ),
    ).rejects.toMatchObject({ body: { message: 'Forbidden' }, status: 403 });
    expect(mocks.processRecommendationTask).not.toHaveBeenCalled();
  });

  it('permits non-apply recommendation decisions without apply-only permissions', async () => {
    const { processRecommendationTaskAction } = await import(
      './admin-resource-route'
    );
    // A non-apply decision records no AgentRun and does not require them.
    mocks.processRecommendationTask.mockResolvedValue({ status: 'rejected' });
    await processRecommendationTaskAction(
      postForm('/admin/tasks', { decision: 'reject', taskId: 'task-1' }),
      ownerLocals(without('workflow.application.prepare')),
    );
    expect(mocks.processRecommendationTask).toHaveBeenCalledTimes(1);
  });

  it('runs draft application creation as the owner principal and audits it', async () => {
    const { getCurrentWorkspaceSubject } = await import('./workspace-subject');
    const { getCurrentTenant } = await import('@happyvertical/smrt-tenancy');
    mocks.createDraftApplicationForOpportunity.mockImplementation(async () => {
      expect(getCurrentWorkspaceSubject()).toEqual(workspaceSubject);
      expect(getCurrentTenant()?.metadata?.workspaceSubject).toEqual(
        workspaceSubject,
      );
      return { id: 'app-1' };
    });
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const { createDraftApplicationAction } = await import(
      './admin-resource-route'
    );

    const result = await createDraftApplicationAction(
      postForm('/admin/opportunities/opp-1', {
        opportunityId: 'opp-1',
        preflightOverrideReason: 'Checked the posting by hand.',
        resumeMode: 'default',
      }),
      ownerLocals(),
    );

    expect(result).toEqual({ id: 'app-1' });
    expect(mocks.createDraftApplicationForOpportunity).toHaveBeenCalledWith(
      expect.objectContaining({
        opportunityId: 'opp-1',
        preflightOverrideReason: 'Checked the posting by hand.',
        resumeMode: 'default',
        subject: workspaceSubject,
        user: { id: 'user-1' },
      }),
    );
    expect(auditEntries(info)).toContainEqual(
      expect.objectContaining({
        action: 'admin.createDraftApplication',
        actorUserId: 'user-1',
        onBehalfOfUserId: 'user-1',
      }),
    );
    info.mockRestore();
  });

  it.each([
    { active: true, ownerUserId: 'foreign-owner', tenantId: 'tenant-1' },
    { active: true, ownerUserId: 'user-1', tenantId: 'foreign-tenant' },
    { active: false, ownerUserId: 'user-1', tenantId: 'tenant-1' },
  ])('denies native draft after the selected profile changes ownership or active state: %j', async (profile) => {
    mocks.collections.set('CandidateProfile', {
      get: vi.fn(async () => ({ id: workspaceSubject.profileId, ...profile })),
      list: vi.fn(async () => []),
    });
    const { createDraftApplicationAction } = await import(
      './admin-resource-route'
    );
    await expect(
      createDraftApplicationAction(
        postForm('/admin/opportunities/opp-1', {
          opportunityId: 'opp-1',
          profileId: 'forged-profile',
        }),
        ownerLocals(),
      ),
    ).rejects.toMatchObject({ status: 403 });
    expect(mocks.createDraftApplicationForOpportunity).not.toHaveBeenCalled();
  });

  it('rejects a non-active hook membership before entering the native draft workflow', async () => {
    const { createDraftApplicationAction } = await import(
      './admin-resource-route'
    );
    const locals = ownerLocals();
    await expect(
      createDraftApplicationAction(
        postForm('/admin/opportunities/opp-1', { opportunityId: 'opp-1' }),
        {
          ...locals,
          membership: { ...locals.membership, status: 'suspended' },
        },
      ),
    ).rejects.toMatchObject({ status: 403 });
    expect(mocks.createDraftApplicationForOpportunity).not.toHaveBeenCalled();
  });
  it('refuses draft application creation the owner principal lacks permission for', async () => {
    const { createDraftApplicationAction } = await import(
      './admin-resource-route'
    );

    for (const denied of [
      'workflow.application.prepare',
      'workflow.task.sync',
    ]) {
      await expect(
        createDraftApplicationAction(
          postForm('/admin/opportunities/opp-1', { opportunityId: 'opp-1' }),
          ownerLocals(without(denied)),
        ),
        denied,
      ).rejects.toMatchObject({ body: { message: 'Forbidden' }, status: 403 });
    }
    expect(mocks.createDraftApplicationForOpportunity).not.toHaveBeenCalled();
  });

  it('runs fact intake creation as the owner principal and audits it', async () => {
    mocks.createFactIntakeFromText.mockResolvedValue({
      candidates: [],
      intake: { id: 'intake-1' },
    });
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const { createFactIntakeAction } = await import('./admin-resource-route');

    const result = await createFactIntakeAction(
      postForm('/admin/experiences/exp-1', {
        rawText: 'Shipped the platform.',
        targetEntityId: 'exp-1',
        targetEntityType: 'Experience',
      }),
      ownerLocals(),
    );

    expect(result).toEqual({ candidates: [], intake: { id: 'intake-1' } });
    expect(mocks.createFactIntakeFromText).toHaveBeenCalledWith(
      expect.objectContaining({
        rawText: 'Shipped the platform.',
        targetEntityId: 'exp-1',
        targetEntityType: 'Experience',
        subject: workspaceSubject,
      }),
    );
    expect(auditEntries(info)).toContainEqual(
      expect.objectContaining({
        action: 'admin.createFactIntake',
        actorUserId: 'user-1',
        onBehalfOfUserId: 'user-1',
      }),
    );
    info.mockRestore();
  });

  it('refuses fact intake creation the owner principal lacks permission for', async () => {
    const { createFactIntakeAction } = await import('./admin-resource-route');

    for (const denied of ['workflow.profile.manage']) {
      await expect(
        createFactIntakeAction(
          postForm('/admin/experiences/exp-1', { rawText: 'Shipped it.' }),
          ownerLocals(without(denied)),
        ),
      ).rejects.toMatchObject({ body: { message: 'Forbidden' }, status: 403 });
    }
    expect(mocks.createFactIntakeFromText).not.toHaveBeenCalled();
  });

  it('creates opportunity membership joins with the route opportunity id fixed server-side', async () => {
    const tagResource = {
      className: 'OpportunityTag',
      fields: [],
      label: 'Opportunity tags',
      singularLabel: 'Opportunity tag',
      slug: 'opportunity-tags',
      tableColumns: [],
    };
    mocks.requireAdminResource.mockImplementation((slug: string) => {
      if (slug === 'opportunity-tags') return tagResource;
      throw new Error(`unexpected resource ${slug}`);
    });
    mocks.createAdminRecord.mockResolvedValue({ id: 'link-1' });
    const form = new FormData();
    form.set('relation', 'tags');
    form.set('opportunityId', 'someone-elses-opportunity');
    form.set('tagId', 'tag-1');
    form.set('tagRole', 'required_skill');

    const { createOpportunityRelationAction } = await import(
      './admin-resource-route'
    );
    const result = await createOpportunityRelationAction(
      'opp-1',
      new Request('http://localhost/admin/opportunities/opp-1', {
        body: form,
        method: 'POST',
      }),
      ownerLocals(),
    );

    expect(result).toEqual({ id: 'link-1' });
    expect(mocks.createAdminRecord).toHaveBeenCalledTimes(1);
    const [resource, submitted, user] = mocks.createAdminRecord.mock.calls[0];
    expect(resource).toBe(tagResource);
    expect((submitted as FormData).get('opportunityId')).toBe('opp-1');
    expect((submitted as FormData).get('tagRole')).toBe('required_skill');
    expect(user).toEqual({ id: 'user-1' });
  });

  it('rejects unknown opportunity relations before touching the database', async () => {
    const form = new FormData();
    form.set('relation', 'attachments');

    const { createOpportunityRelationAction } = await import(
      './admin-resource-route'
    );
    await expect(
      createOpportunityRelationAction(
        'opp-1',
        new Request('http://localhost/admin/opportunities/opp-1', {
          body: form,
          method: 'POST',
        }),
        ownerLocals(),
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(mocks.requireAdminResource).not.toHaveBeenCalled();
    expect(mocks.createAdminRecord).not.toHaveBeenCalled();
  });

  it('accepts an opportunity only under the full accept-to-apply operation set', async () => {
    mocks.acceptOpportunityForApplication.mockResolvedValue({
      applicationId: 'app-1',
      status: 'accepted',
    });
    const { acceptOpportunityAction } = await import('./admin-resource-route');
    const fields = {
      humanReviewNotes: 'Strong platform fit',
      opportunityId: 'opp-1',
      preflightOverrideReason: 'Posting verified by hand',
      reviewedByProfileId: 'profile-1',
    };
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});

    for (const denied of [
      'workflow.application.review',
      'workflow.application.prepare',
      'workflow.task.sync',
    ]) {
      await expect(
        acceptOpportunityAction(
          postForm('/admin/opportunities', fields),
          ownerLocals(without(denied)),
        ),
        denied,
      ).rejects.toMatchObject({ body: { message: 'Forbidden' }, status: 403 });
    }
    expect(mocks.acceptOpportunityForApplication).not.toHaveBeenCalled();

    const result = await acceptOpportunityAction(
      postForm('/admin/opportunities', fields),
      ownerLocals(),
    );

    expect(result).toEqual({
      applicationId: 'app-1',
      message: 'Application started.',
      status: 'accepted',
    });
    expect(mocks.acceptOpportunityForApplication).toHaveBeenCalledWith({
      opportunityId: 'opp-1',
      preflightOverrideReason: 'Posting verified by hand',
      reason: 'Strong platform fit',
      subject: workspaceSubject,
      user: { id: 'user-1' },
    });
    expect(auditEntries(info)).toContainEqual(
      expect.objectContaining({ action: 'admin.acceptOpportunity' }),
    );
    info.mockRestore();
    // Nine principal runs through the real authorization machinery: ~2s on an
    // idle machine, but past the 5s default under a loaded CI pool. Give it
    // headroom rather than letting a slow runner read as a failure.
  }, 30_000);

  it('records an application already sent, owner-scoped, from the typed fields', async () => {
    mocks.ensureOpportunityForSentApplication.mockReset();
    mocks.ensureOpportunityForSentApplication.mockResolvedValue({
      created: true,
      fetched: false,
      opportunityId: 'opp-9',
    });
    mocks.recordSentApplication.mockReset();
    mocks.recordSentApplication.mockResolvedValue({
      applicationId: 'app-9',
      existing: false,
    });
    const { recordSentApplicationAction } = await import(
      './admin-resource-route'
    );
    const fields = {
      employer: ' Example Co ',
      notes: 'A note.',
      salary: '10 to 20',
      sentOn: '2026-06-02',
      title: 'Synthetic role',
      url: 'https://careers.example.com/jobs/1?utm_source=feed&trackingId=abc&gclid=1#apply',
    };
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});

    for (const denied of [
      'workflow.application.review',
      'workflow.task.sync',
      'workflow.audit.record',
      'opportunities.create',
      'opportunities.update',
      'companies.create',
    ]) {
      await expect(
        recordSentApplicationAction(
          postForm('/admin/applications/sent', fields),
          ownerLocals(without(denied)),
        ),
        denied,
      ).rejects.toMatchObject({ body: { message: 'Forbidden' }, status: 403 });
    }
    expect(mocks.ensureOpportunityForSentApplication).not.toHaveBeenCalled();
    expect(mocks.recordSentApplication).not.toHaveBeenCalled();

    const result = await recordSentApplicationAction(
      postForm('/admin/applications/sent', fields),
      ownerLocals(),
    );

    expect(result).toEqual({ applicationId: 'app-9', existing: false });
    expect(mocks.ensureOpportunityForSentApplication).toHaveBeenCalledWith(
      {
        employer: 'Example Co',
        pastedUrl: 'https://careers.example.com/jobs/1?trackingId=abc&gclid=1',
        title: 'Synthetic role',
        url: 'https://careers.example.com/jobs/1',
      },
      { id: 'user-1' },
    );
    expect(mocks.recordSentApplication).toHaveBeenCalledWith({
      applicationUrl: 'https://careers.example.com/jobs/1',
      notes:
        'Applied for: Synthetic role at Example Co\nPay as stated: 10 to 20\nA note.',
      opportunityId: 'opp-9',
      sentAt: new Date('2026-06-02T12:00:00.000Z'),
      subject: workspaceSubject,
      user: { id: 'user-1' },
    });
    expect(auditEntries(info)).toContainEqual(
      expect.objectContaining({ action: 'admin.recordSentApplication' }),
    );
    info.mockRestore();
  }, 30_000);

  it.each([
    {
      action: 'recordApplicationSubmissionAction',
      audit: 'admin.recordApplicationSubmission',
      expected: {
        applicationId: 'app-9',
        evidenceUrl: 'https://careers.example.com/confirmation/1',
        notes: 'A note.',
        submissionMethod: 'manual',
        subject: workspaceSubject,
        submittedByRole: 'owner',
        taskId: 'task-1',
        user: { id: 'user-1' },
      },
      fields: {
        submissionEvidenceUrl: 'https://careers.example.com/confirmation/1',
        submissionMethod: 'manual',
        submissionNotes: 'A note.',
        submittedByRole: 'owner',
        taskId: 'task-1',
      },
      result: { status: 'submission_recorded' },
      service: 'recordApplicationSubmission',
    },
    {
      action: 'reportApplicationSubmissionBlockerAction',
      audit: 'admin.reportApplicationSubmissionBlocker',
      expected: {
        applicationId: 'app-9',
        blockerOwnerRole: 'owner',
        blockerReason: 'A reason.',
        blockerType: 'other',
        notes: 'A note.',
        subject: workspaceSubject,
        taskId: 'task-1',
        user: { id: 'user-1' },
      },
      fields: {
        blockerNotes: 'A note.',
        blockerOwnerRole: 'owner',
        blockerReason: 'A reason.',
        blockerType: 'other',
        taskId: 'task-1',
      },
      result: { status: 'submission_blocked' },
      service: 'recordApplicationSubmissionBlocker',
    },
  ] as const)("$action runs only with the workflow rights, for the owner's own application", async ({
    action,
    audit,
    expected,
    fields,
    result,
    service,
  }) => {
    const serviceMock = mocks[service];
    const form = Object.fromEntries(Object.entries(fields)) as Record<
      string,
      string
    >;
    serviceMock.mockReset();
    mocks.getPrivateRecord.mockReset();
    mocks.getPrivateRecord.mockResolvedValue({ id: 'app-9' });
    const route = await import('./admin-resource-route');
    const run = route[action];
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});

    for (const denied of [
      'workflow.application.review',
      'workflow.task.sync',
      'workflow.audit.record',
    ]) {
      await expect(
        run(
          'app-9',
          postForm('/admin/applications/app-9', form),
          ownerLocals(without(denied)),
        ),
        denied,
      ).rejects.toMatchObject({
        body: { message: 'Forbidden' },
        status: 403,
      });
    }
    expect(mocks.getPrivateRecord).not.toHaveBeenCalled();
    expect(serviceMock).not.toHaveBeenCalled();

    // Another owner's application is not found, and nothing is recorded.
    mocks.getPrivateRecord.mockResolvedValueOnce(null);
    await expect(
      run('app-9', postForm('/admin/applications/app-9', form), ownerLocals()),
    ).rejects.toMatchObject({ status: 404 });
    expect(serviceMock).not.toHaveBeenCalled();

    await expect(
      run('app-9', postForm('/admin/applications/app-9', form), ownerLocals()),
    ).resolves.toEqual(result);
    expect(mocks.getPrivateRecord).toHaveBeenLastCalledWith(
      'Application',
      'app-9',
      workspaceSubject,
    );
    expect(serviceMock).toHaveBeenCalledWith(expected);
    expect(auditEntries(info)).toContainEqual(
      expect.objectContaining({ action: audit }),
    );
    info.mockRestore();
  }, 30_000);

  it('records an outcome only with the workflow rights, as the signed-in owner', async () => {
    mocks.recordApplicationOutcome.mockReset();
    mocks.recordApplicationOutcome.mockResolvedValue({
      id: 'app-9',
      status: 'rejected',
    });
    const { recordApplicationOutcomeAction } = await import(
      './admin-resource-route'
    );
    const fields = {
      confirmOutcome: 'on',
      outcome: 'rejected',
      outcomeDate: '2026-06-10',
      outcomeNote: 'A note.',
    };
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});

    for (const denied of [
      'workflow.application.review',
      'workflow.task.sync',
      'workflow.audit.record',
    ]) {
      await expect(
        recordApplicationOutcomeAction(
          'app-9',
          postForm('/admin/applications/app-9', fields),
          ownerLocals(without(denied)),
        ),
        denied,
      ).rejects.toMatchObject({ body: { message: 'Forbidden' }, status: 403 });
    }
    expect(mocks.recordApplicationOutcome).not.toHaveBeenCalled();

    const result = await recordApplicationOutcomeAction(
      'app-9',
      postForm('/admin/applications/app-9', fields),
      ownerLocals(),
    );

    expect(result).toEqual({ outcome: 'rejected', status: 'outcome_recorded' });
    expect(mocks.recordApplicationOutcome).toHaveBeenCalledWith({
      applicationId: 'app-9',
      confirmed: true,
      note: 'A note.',
      occurredOn: '2026-06-10',
      outcome: 'rejected',
      subject: workspaceSubject,
      user: { id: 'user-1' },
    });
    expect(auditEntries(info)).toContainEqual(
      expect.objectContaining({ action: 'admin.recordApplicationOutcome' }),
    );
    info.mockRestore();
  }, 30_000);

  it('returns the typed values with the field to fix, and writes nothing', async () => {
    mocks.ensureOpportunityForSentApplication.mockReset();
    mocks.recordSentApplication.mockReset();
    const { recordSentApplicationAction } = await import(
      './admin-resource-route'
    );
    const valid = {
      employer: 'Example Co',
      sentOn: '2026-06-02',
      title: 'Synthetic role',
      url: 'https://careers.example.com/jobs/1',
    };

    for (const [fields, field] of [
      [{ ...valid, url: 'http://careers.example.com/jobs/1' }, 'url'],
      [{ ...valid, url: 'https://localhost/jobs/1' }, 'url'],
      [{ ...valid, url: 'https://careers.example.com/?token=abc' }, 'url'],
      [
        { ...valid, url: `https://careers.example.com/${'a'.repeat(2048)}` },
        'url',
      ],
      [{ ...valid, title: ' ' }, 'title'],
      [{ ...valid, employer: '' }, 'employer'],
      [{ ...valid, sentOn: '02/06/2026' }, 'sentOn'],
      [{ ...valid, sentOn: '2026-13-40' }, 'sentOn'],
      [{ ...valid, sentOn: '2999-01-01' }, 'sentOn'],
    ] as const) {
      const result = await recordSentApplicationAction(
        postForm('/admin/applications/sent', fields),
        ownerLocals(),
      );
      expect(result, JSON.stringify(fields)).toMatchObject({
        data: { field, values: { employer: fields.employer.trim() } },
        status: 400,
      });
    }
    expect(mocks.ensureOpportunityForSentApplication).not.toHaveBeenCalled();
    expect(mocks.recordSentApplication).not.toHaveBeenCalled();
  });

  it('refuses relation deletion before any lookup when the caller lacks read or delete authority', async () => {
    mocks.requireAdminResource.mockReturnValue({
      className: 'OpportunityRole',
      fields: [],
      label: 'Opportunity roles',
      singularLabel: 'Opportunity role',
      slug: 'opportunity-roles',
      tableColumns: [],
    });
    mocks.getAdminRecord.mockResolvedValue({
      id: 'link-2',
      opportunityId: 'opp-other',
    });
    const { deleteOpportunityRelationAction } = await import(
      './admin-resource-route'
    );

    for (const denied of ['opportunityroles.read', 'opportunityroles.delete']) {
      const form = new FormData();
      form.set('relation', 'roles');
      form.set('id', 'link-2');
      await expect(
        deleteOpportunityRelationAction(
          'opp-1',
          new Request('http://localhost/admin/opportunities/opp-1', {
            body: form,
            method: 'POST',
          }),
          ownerLocals(without(denied)),
        ),
        denied,
      ).rejects.toMatchObject({ body: { message: 'Forbidden' }, status: 403 });
    }
    // A missing id is refused the same way: nothing about the request is
    // examined before authorization.
    const missingIdForm = new FormData();
    missingIdForm.set('relation', 'roles');
    await expect(
      deleteOpportunityRelationAction(
        'opp-1',
        new Request('http://localhost/admin/opportunities/opp-1', {
          body: missingIdForm,
          method: 'POST',
        }),
        ownerLocals(without('opportunityroles.delete')),
      ),
    ).rejects.toMatchObject({ status: 403 });

    expect(mocks.getAdminRecord).not.toHaveBeenCalled();
    expect(mocks.deleteAdminRecord).not.toHaveBeenCalled();
  });

  it('only deletes membership joins that belong to the route opportunity', async () => {
    const roleResource = {
      className: 'OpportunityRole',
      fields: [],
      label: 'Opportunity roles',
      singularLabel: 'Opportunity role',
      slug: 'opportunity-roles',
      tableColumns: [],
    };
    mocks.requireAdminResource.mockReturnValue(roleResource);
    mocks.getAdminRecord.mockResolvedValue({
      id: 'link-2',
      opportunityId: 'opp-other',
    });
    const form = new FormData();
    form.set('relation', 'roles');
    form.set('id', 'link-2');

    const { deleteOpportunityRelationAction } = await import(
      './admin-resource-route'
    );
    await expect(
      deleteOpportunityRelationAction(
        'opp-1',
        new Request('http://localhost/admin/opportunities/opp-1', {
          body: form,
          method: 'POST',
        }),
        ownerLocals(),
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(mocks.deleteAdminRecord).not.toHaveBeenCalled();

    mocks.getAdminRecord.mockResolvedValueOnce(null);
    const missingForm = new FormData();
    missingForm.set('relation', 'roles');
    missingForm.set('id', 'link-missing');
    await expect(
      deleteOpportunityRelationAction(
        'opp-1',
        new Request('http://localhost/admin/opportunities/opp-1', {
          body: missingForm,
          method: 'POST',
        }),
        ownerLocals(),
      ),
    ).rejects.toMatchObject({ status: 404 });
    expect(mocks.getAdminRecord).toHaveBeenLastCalledWith(
      roleResource,
      'link-missing',
    );
    expect(mocks.deleteAdminRecord).not.toHaveBeenCalled();

    mocks.getAdminRecord.mockResolvedValue({
      id: 'link-2',
      opportunityId: 'opp-1',
    });
    mocks.deleteAdminRecord.mockResolvedValue({ deleted: true });
    const okForm = new FormData();
    okForm.set('relation', 'roles');
    okForm.set('id', 'link-2');
    await deleteOpportunityRelationAction(
      'opp-1',
      new Request('http://localhost/admin/opportunities/opp-1', {
        body: okForm,
        method: 'POST',
      }),
      ownerLocals(),
    );
    expect(mocks.deleteAdminRecord).toHaveBeenCalledWith(
      roleResource,
      expect.any(FormData),
    );
  });

  it('hydrates only the current server-paged opportunity page', async () => {
    const records = Array.from({ length: 339 }, (_, index) => ({
      id: `opp-${index + 1}`,
      title: `Opportunity ${index + 1}`,
    }));
    const pageIds = records.slice(100, 200).map((record) => record.id);
    mocks.countOpportunityRecords.mockResolvedValue(records.length);
    mocks.listOpportunityPageIds.mockResolvedValue(pageIds);
    mocks.listAdminRecords.mockImplementation(async () =>
      [...records].reverse(),
    );
    mocks.listComboOptions.mockResolvedValue({});
    mocks.listReferenceOptions.mockResolvedValue({});
    mocks.requireAdminResource.mockReturnValue({
      className: 'Opportunity',
      description: '',
      fields: [],
      icon: 'briefcase',
      label: 'Opportunities',
      orderBy: 'updated_at DESC',
      singularLabel: 'Opportunity',
      slug: 'opportunities',
      tableColumns: ['title'],
    });

    const { loadAdminResourcePageData } = await import(
      './admin-resource-route'
    );
    const data = await loadAdminResourcePageData(
      'opportunities',
      new URL('http://localhost/admin/opportunities?page=2'),
      workspaceSubject,
    );

    expect(mocks.listOpportunityPageIds).toHaveBeenCalledWith(
      expect.objectContaining({
        limit: 100,
        offset: 100,
        reviewFilter: 'unsorted',
      }),
    );
    expect(mocks.listAdminRecords).toHaveBeenCalledWith(
      expect.objectContaining({ slug: 'opportunities' }),
      {
        limit: 100,
        where: { 'id in': pageIds },
        select: expect.arrayContaining([
          'title',
          'sourceContentFingerprint',
          'sourceContentVersion',
        ]),
      },
    );
    expect(data.records).toHaveLength(100);
    expect(data.records[0]?.id).toBe('opp-101');
    expect(data.records.at(-1)?.id).toBe('opp-200');
    expect(mocks.listPrivateRecords).toHaveBeenCalledWith(
      'Application',
      workspaceSubject,
      {
        orderBy: 'updated_at DESC',
        where: { 'opportunityId in': pageIds },
      },
    );
    expect(data.pagination).toMatchObject({
      page: 2,
      pageSize: 100,
      recordCount: 100,
      totalRecords: 339,
    });
    expect(mocks.listOpportunityFilterOptions).not.toHaveBeenCalled();
    expect(mocks.listComboOptions).not.toHaveBeenCalled();
    expect(mocks.listReferenceOptions).not.toHaveBeenCalled();
  });

  it('loads one selected match with its captured description and rechecks eligibility', async () => {
    const { getAdminResource } = await import('$lib/admin/resources');
    const { triageOpportunityAction } = await import('./admin-resource-route');
    mocks.requireAdminResource.mockReturnValue(
      getAdminResource('opportunities'),
    );
    mocks.listAdminRecords.mockResolvedValue([
      {
        id: 'posting',
        descriptionRaw: 'Legacy summary',
        sourceContentJson: JSON.stringify({
          descriptionRaw: 'Full captured requirements',
        }),
      },
    ]);
    const request = () =>
      postForm('/admin/opportunities', { opportunityId: 'posting' });

    await expect(
      triageOpportunityAction(request(), workspaceSubject),
    ).resolves.toMatchObject({
      record: {
        id: 'posting',
        descriptionRaw: 'Full captured requirements',
        discoveryMatchScore: 85,
      },
    });
    expect(mocks.listAdminRecords).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ slug: 'opportunities' }),
      { limit: 1, where: { id: 'posting' } },
    );
    expect(mocks.listCurrentDiscoveryMatches).toHaveBeenCalledWith(
      ['posting'],
      workspaceSubject,
    );

    mocks.listCurrentDiscoveryMatches.mockResolvedValueOnce(new Map());
    await expect(
      triageOpportunityAction(request(), workspaceSubject),
    ).resolves.toEqual({ record: null });
  });

  it('retains normalized q in the same count, page and fingerprint query, and narrows rows', async () => {
    const { getAdminResource } = await import('$lib/admin/resources');
    const { loadAdminResourcePageData } = await import(
      './admin-resource-route'
    );
    const records = [
      { id: 'platform-role', title: 'Platform Engineer' },
      { id: 'design-role', title: 'Product Designer' },
    ];
    const matching = (query: { search?: string }) =>
      records.filter((record) =>
        record.title.toLowerCase().includes((query.search ?? '').toLowerCase()),
      );
    mocks.requireAdminResource.mockReturnValue(
      getAdminResource('opportunities'),
    );
    mocks.countOpportunityRecords.mockImplementation(
      async (query) => matching(query).length,
    );
    mocks.listOpportunityPageIds.mockImplementation(async (query) =>
      matching(query).map(({ id }) => id),
    );
    mocks.listAdminRecords.mockImplementation(async (_resource, options) =>
      records.filter(({ id }) => options.where['id in'].includes(id)),
    );
    const filtered = await loadAdminResourcePageData(
      'opportunities',
      new URL(
        'http://localhost/admin/opportunities?review=all&q=%20Platform%20',
      ),
      workspaceSubject,
    );
    expect(filtered.records.map(({ id }) => id)).toEqual(['platform-role']);
    expect(filtered.pagination.totalRecords).toBe(1);
    const query = mocks.countOpportunityRecords.mock.calls[0]?.[0];
    expect(query).toMatchObject({
      search: 'Platform',
      reviewFilter: 'all',
      workspaceSubject,
    });
    expect(mocks.createOpportunityQueryFingerprint).toHaveBeenCalledWith(query);
    expect(mocks.listOpportunityPageIds).toHaveBeenCalledWith({
      ...query,
      limit: 100,
      offset: 0,
    });
    const unfiltered = await loadAdminResourcePageData(
      'opportunities',
      new URL('http://localhost/admin/opportunities?review=all'),
      workspaceSubject,
    );
    expect(unfiltered.records).toHaveLength(2);
    expect(unfiltered.pagination.totalRecords).toBe(2);
  });

  it('keeps the opportunity context within its read budget and returns the same context however the reads finish', async () => {
    const reads = { inFlight: 0, peak: 0, total: 0 };
    // Each stand-in counts for the database reads the real loader can have
    // open at once, and stays open for some turns of the event loop.
    const tracked =
      <T>(weight: number, value: T, turns = 1) =>
      async (): Promise<T> => {
        reads.inFlight += weight;
        reads.total += 1;
        reads.peak = Math.max(reads.peak, reads.inFlight);
        try {
          for (let turn = 0; turn < turns; turn += 1) {
            await new Promise((resolve) => setTimeout(resolve, 0));
          }
          return value;
        } finally {
          reads.inFlight -= weight;
        }
      };
    const opportunity = {
      companyId: 'company-1',
      id: 'opp-1',
      title: 'Synthetic role',
    };
    const overlay = { humanReviewStatus: 'apply' };
    const screening = { mode: 'coarse_screen', status: 'clear_mismatch' };
    const video = { status: 'required' };
    const questions = () =>
      Object.assign(new Map([['opp-1', { status: 'current' }]]), {
        questionScreeningEnabled: true,
        questionScreeningStatuses: new Map([['opp-1', 'current']]),
      });
    const arrange = (slow: boolean) => {
      const turns = (n: number) => (slow ? n : 1);
      mocks.listPrivateRecords.mockImplementation(tracked(1, [], turns(2)));
      mocks.loadCurrentOpportunityReviewOverlays.mockImplementation(
        tracked(1, new Map([['opp-1', overlay]]), turns(7)),
      );
      mocks.loadOpportunityScreeningProjectionPages.mockImplementation(
        tracked(1, new Map([['opp-1', screening]]), turns(5)),
      );
      mocks.loadCurrentPartialOpportunityAssessmentProjections.mockImplementation(
        tracked(2, new Map(), turns(3)),
      );
      mocks.loadCurrentOpportunityAssessmentProjections.mockImplementation(
        tracked(3, new Map(), turns(4)),
      );
      mocks.loadCurrentOpportunityVideoRequirementsProjections.mockImplementation(
        tracked(4, new Map([['opp-1', video]]), turns(1)),
      );
      mocks.loadCurrentScreeningQuestionAssessmentProjections.mockImplementation(
        tracked(4, questions(), turns(6)),
      );
      mocks.loadCurrentSourceEligibilityProjections.mockImplementation(
        tracked(4, new Map(), turns(2)),
      );
      // Two reviews at a time, each two reads wide: its widest here.
      mocks.loadCurrentOpportunityResumeFitReviewProjections.mockImplementation(
        tracked(
          4,
          Object.assign(new Map(), { completeReviewStatuses: new Map() }),
          turns(8),
        ),
      );
    };
    const { attachOpportunityContext, OPPORTUNITY_CONTEXT_READ_CAPACITY } =
      await import('./admin-resource-route');

    arrange(false);
    const [plain] = await attachOpportunityContext([opportunity], {
      workspaceSubject,
    });
    arrange(true);
    reads.peak = 0;
    reads.total = 0;
    const [staggered] = await attachOpportunityContext([opportunity], {
      workspaceSubject,
    });

    expect(OPPORTUNITY_CONTEXT_READ_CAPACITY).toBe(4);
    expect(reads.total).toBeGreaterThanOrEqual(11);
    expect(reads.peak).toBeLessThanOrEqual(OPPORTUNITY_CONTEXT_READ_CAPACITY);
    expect(staggered).toEqual(plain);
    expect(staggered?.reviewOverlay).toEqual(overlay);
    expect(staggered?.screeningProjection).toEqual(screening);
    expect(staggered?.videoRequirements).toEqual(video);
    // The loaders that run their own workers are told to stay inside the
    // same budget.
    expect(
      mocks.loadCurrentOpportunityVideoRequirementsProjections,
    ).toHaveBeenLastCalledWith([opportunity], { concurrency: 4 });
    expect(
      mocks.loadCurrentScreeningQuestionAssessmentProjections,
    ).toHaveBeenLastCalledWith(expect.objectContaining({ concurrency: 4 }));
    expect(
      mocks.loadCurrentSourceEligibilityProjections,
    ).toHaveBeenLastCalledWith(expect.objectContaining({ concurrency: 4 }));
    expect(
      mocks.loadCurrentOpportunityResumeFitReviewProjections,
    ).toHaveBeenLastCalledWith(expect.objectContaining({ concurrency: 2 }));
  });

  it('attaches cited coarse screening separately from assessment and human decisions', async () => {
    const opportunity = {
      id: 'opp-1',
      sourceContentFingerprint: 'source-v1',
      sourceContentVersion: 1,
      title: 'Platform Engineer',
    };
    const screening = {
      mode: 'coarse_screen',
      sourceStatus: 'current',
      sourceContentFingerprint: 'source-v1',
      sourceContentVersion: 1,
      status: 'clear_mismatch',
      excludeFromDefaultTriage: true,
      evidence: [{ witness: { text: 'Must work in the stated location.' } }],
    };
    mocks.loadOpportunityScreeningProjectionPages.mockResolvedValue(
      new Map([['opp-1', screening]]),
    );
    const humanReview = {
      humanReviewStatus: 'apply',
      humanReviewNotes: 'Human choice.',
    };
    mocks.loadCurrentOpportunityReviewOverlays.mockResolvedValue(
      new Map([['opp-1', humanReview]]),
    );
    const { attachOpportunityContext } = await import('./admin-resource-route');
    const [record] = await attachOpportunityContext([opportunity], {
      workspaceSubject,
    });
    expect(mocks.loadOpportunityScreeningProjectionPages).toHaveBeenCalledWith(
      [opportunity],
      workspaceSubject,
    );
    expect(record?.screeningProjection).toEqual(screening);
    expect(record?.reviewOverlay).toEqual(humanReview);
    expect(record?.assessmentProjection).toBeNull();
    expect(record?.latestScore).toBeNull();
    expect(record?.latestRecommendation).toBe('');
    const [staleRecord] = await attachOpportunityContext(
      [{ ...opportunity, sourceContentVersion: 2 }],
      { workspaceSubject },
    );
    expect(staleRecord?.screeningProjection).toBeNull();
    expect(staleRecord?.reviewOverlay).toEqual(humanReview);
  });

  it('shows the signed-in user’s own review on the record, and the stored row without a subject', async () => {
    const row = {
      humanRating: 2,
      humanReviewNotes: 'Shared row note.',
      humanReviewStatus: 'reject',
      id: 'opp-1',
      reviewedByUserId: 'user-2',
    };
    const own = {
      humanRating: 8,
      humanReviewNotes: 'Mine.',
      humanReviewStatus: 'maybe',
      reviewedAt: '2026-01-02T03:04:05.000Z',
      reviewedByProfileId: 'profile-1',
      reviewedByUserId: 'user-1',
    };
    mocks.loadCurrentOpportunityReviewOverlays.mockResolvedValue(
      new Map([['opp-1', own]]),
    );
    const { attachOpportunityContext } = await import('./admin-resource-route');

    const [reviewed] = await attachOpportunityContext([row], {
      workspaceSubject,
    });
    expect(reviewed).toMatchObject(own);

    // No decision of the user's own: unreviewed, never the row's columns.
    mocks.loadCurrentOpportunityReviewOverlays.mockResolvedValue(new Map());
    const [unreviewed] = await attachOpportunityContext([row], {
      workspaceSubject,
    });
    expect(unreviewed).toMatchObject({
      humanRating: null,
      humanReviewNotes: '',
      humanReviewStatus: 'needs_input',
      reviewedByUserId: '',
    });

    // The edit form loads without a subject and saves what it shows, so it
    // must keep the stored row.
    mocks.loadCurrentOpportunityReviewOverlays.mockResolvedValue(
      new Map([['opp-1', own]]),
    );
    const [stored] = await attachOpportunityContext([row]);
    expect(stored).toMatchObject(row);
  });

  it('gives the application a confirmation when Apply resolves a recommendation task', async () => {
    mocks.acceptOpportunityForApplication.mockResolvedValue({
      decision: { id: 'decision-1' },
      task: { applicationId: 'app-2', id: 'task-1' },
    });
    const { acceptOpportunityAction } = await import('./admin-resource-route');
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});

    const result = await acceptOpportunityAction(
      postForm('/admin/opportunities', { opportunityId: 'opp-1' }),
      ownerLocals(),
    );

    expect(result).toMatchObject({
      applicationId: 'app-2',
      message: 'Application started.',
      task: { applicationId: 'app-2', id: 'task-1' },
    });
    info.mockRestore();
  });

  describe('Save review on the record page', () => {
    const existing = {
      humanRating: 8,
      humanReviewNotes: 'Worth a closer look.',
      humanReviewStatus: 'maybe',
      reviewedAt: '2026-01-02T03:04:05.000Z',
      reviewedByProfileId: 'profile-1',
      reviewedByUserId: 'user-1',
    };
    const seededFromDecision = {
      baseHumanRating: '8',
      baseHumanReviewNotes: 'Worth a closer look.',
      baseHumanReviewStatus: 'maybe',
      humanRating: '8',
      humanReviewNotes: 'Worth a closer look.',
      humanReviewStatus: 'maybe',
      opportunityId: 'opp-1',
    };
    const seededFromNothing = {
      baseHumanRating: '',
      baseHumanReviewNotes: '',
      baseHumanReviewStatus: 'needs_input',
      humanRating: '',
      humanReviewNotes: '',
      humanReviewStatus: 'needs_input',
      opportunityId: 'opp-1',
    };
    const save = async (fields: Record<string, string>) => {
      const { reviewOpportunityAction } = await import(
        './admin-resource-route'
      );
      const info = vi.spyOn(console, 'info').mockImplementation(() => {});
      try {
        return await reviewOpportunityAction(
          postForm('/admin/opportunities/opp-1', fields),
          ownerLocals(),
        );
      } finally {
        info.mockRestore();
      }
    };

    beforeEach(() => {
      mocks.loadCurrentOpportunityReviewOverlays.mockResolvedValue(
        new Map([['opp-1', existing]]),
      );
      mocks.updateOpportunityReview.mockResolvedValue({ id: 'decision-2' });
    });

    it('leaves an existing decision unchanged when the form is untouched', async () => {
      const result = await save(seededFromDecision);

      expect(mocks.updateOpportunityReview).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        humanRating: 8,
        humanReviewNotes: 'Worth a closer look.',
        humanReviewStatus: 'maybe',
        unchanged: true,
      });
      expect(mocks.loadCurrentOpportunityReviewOverlays).toHaveBeenCalledWith({
        opportunityIds: ['opp-1'],
        subject: workspaceSubject,
      });
    });

    it('leaves an existing decision unchanged when an untouched form was seeded before it existed', async () => {
      const result = await save(seededFromNothing);

      expect(mocks.updateOpportunityReview).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        humanReviewStatus: 'maybe',
        unchanged: true,
      });
    });

    it('writes only what the user changed over the current decision', async () => {
      await save({ ...seededFromNothing, humanRating: '5' });

      expect(mocks.updateOpportunityReview).toHaveBeenCalledWith({
        humanRating: 5,
        humanReviewNotes: 'Worth a closer look.',
        humanReviewStatus: 'maybe',
        opportunityId: 'opp-1',
        subject: workspaceSubject,
        user: { id: 'user-1' },
      });
    });

    it('clears the decision when the user chose needs input', async () => {
      await save({ ...seededFromDecision, humanReviewStatus: 'needs_input' });

      expect(mocks.updateOpportunityReview).toHaveBeenCalledWith(
        expect.objectContaining({
          humanRating: 8,
          humanReviewNotes: 'Worth a closer look.',
          humanReviewStatus: 'needs_input',
        }),
      );
    });

    it('still writes a decision a caller states without a baseline', async () => {
      await save({ humanReviewStatus: 'reject', opportunityId: 'opp-1' });

      expect(mocks.updateOpportunityReview).toHaveBeenCalledWith({
        humanRating: '',
        humanReviewNotes: '',
        humanReviewStatus: 'reject',
        opportunityId: 'opp-1',
        subject: workspaceSubject,
        user: { id: 'user-1' },
      });
    });
  });

  it('attaches only the verified workspace assessment projection', async () => {
    const subject = {
      profileId: 'profile-1',
      tenantId: 'tenant-1',
      userId: 'user-1',
    };
    const opportunity = {
      id: 'opp-1',
      sourceContentFingerprint: 'source-v1',
      sourceContentVersion: 1,
      title: 'Platform Engineer',
    };
    const projection = {
      personalEligibility: 'eligible_without_sponsorship',
      sourceStatus: 'current',
    };
    mocks.collections.set('Application', { list: vi.fn(async () => []) });
    mocks.loadCurrentOpportunityAssessmentProjections.mockResolvedValue(
      new Map([['opp-1', projection]]),
    );

    const { attachOpportunityContext } = await import('./admin-resource-route');
    const [record] = await attachOpportunityContext([opportunity], {
      workspaceSubject: subject,
    });

    expect(
      mocks.loadCurrentOpportunityAssessmentProjections,
    ).toHaveBeenCalledWith({
      opportunities: [
        {
          id: opportunity.id,
          sourceContentFingerprint: opportunity.sourceContentFingerprint,
          sourceContentVersion: opportunity.sourceContentVersion,
        },
      ],
      subject,
    });
    expect(record?.assessmentProjection).toEqual(projection);
  });

  it('attaches only the current persisted video projection and keeps absent or stale receipts unknown', async () => {
    const opportunity = {
      id: 'opp-1',
      sourceContentFingerprint: 'source-v1',
      sourceContentVersion: 1,
      title: 'Platform Engineer',
    };
    const required = {
      version: 'opportunity-video-requirements/v2',
      provenance: { model: 'jev-test', provider: 'typesafe' },
      recordedSubmission: { status: 'required', evidence: [] },
      liveInterview: { status: 'unknown', evidence: [] },
    };
    mocks.loadCurrentOpportunityVideoRequirementsProjections.mockResolvedValueOnce(
      new Map([['opp-1', required]]),
    );

    const { attachOpportunityContext } = await import('./admin-resource-route');
    const [persisted] = await attachOpportunityContext([opportunity], {
      includeActivity: false,
    });
    expect(
      mocks.loadCurrentOpportunityVideoRequirementsProjections,
    ).toHaveBeenCalledWith([opportunity], { concurrency: 4 });
    expect(persisted?.videoRequirements).toEqual(required);

    const [unknown] = await attachOpportunityContext([opportunity], {
      includeActivity: false,
    });
    expect(unknown?.videoRequirements).toMatchObject({
      recordedSubmission: { status: 'unknown' },
      liveInterview: { status: 'unknown' },
    });

    const [stale] = await attachOpportunityContext(
      [{ ...opportunity, sourceContentVersion: 2 }],
      { includeActivity: false },
    );
    expect(stale?.videoRequirements).toMatchObject({
      recordedSubmission: { status: 'unknown' },
      liveInterview: { status: 'unknown' },
    });
  });

  it('attaches current private partial evidence separately and clears it on a stale reload', async () => {
    const { attachOpportunityContext } = await import('./admin-resource-route');
    const subject = {
      profileId: 'profile-1',
      tenantId: 'tenant-1',
      userId: 'user-1',
    };
    const opportunity = {
      id: 'opp-1',
      title: 'Engineer',
      sourceContentFingerprint: 'source',
      sourceContentVersion: 1,
    };
    const partial = {
      version: 'opportunity-assessment-partial-projection/v1',
      mode: 'partial',
      sourceStatus: 'current',
      criterionCount: 1,
    };
    mocks.loadCurrentPartialOpportunityAssessmentProjections
      .mockResolvedValueOnce(new Map([['opp-1', partial]]))
      .mockResolvedValueOnce(new Map());
    const [first] = await attachOpportunityContext([opportunity], {
      workspaceSubject: subject,
      includeActivity: false,
    });
    expect(first?.partialAssessmentProjection).toEqual(partial);
    expect(first?.assessmentProjection).toBeNull();
    expect(
      mocks.loadCurrentPartialOpportunityAssessmentProjections,
    ).toHaveBeenCalledWith({ opportunities: [opportunity], subject });
    const [reload] = await attachOpportunityContext([opportunity], {
      workspaceSubject: subject,
      includeActivity: false,
    });
    expect(reload?.partialAssessmentProjection).toBeNull();
  });

  it('serializes private agent run models before returning opportunity detail data', async () => {
    const { attachOpportunityContext } = await import('./admin-resource-route');
    const { serializeRecord } = await import('./admin-data');
    class AgentRunModel {
      id = 'run-1';
      opportunityId = 'opp-1';
      runType = 'opportunity_intelligence';
      status = 'completed';
    }
    const run = new AgentRunModel();
    mocks.listPrivateRecords.mockImplementation(async (className: string) =>
      className === 'AgentRun' ? [run] : [],
    );
    const plainRun = JSON.parse(JSON.stringify(run));
    mocks.serializeRecord.mockImplementationOnce(() => plainRun);
    const [record] = await attachOpportunityContext([{ id: 'opp-1' }], {
      workspaceSubject,
    });
    expect(serializeRecord).toHaveBeenCalledWith(run);
    expect(record?.agentRuns).toEqual([plainRun]);
    expect(
      (record?.agentRuns as unknown[] | undefined)?.[0],
    ).not.toBeInstanceOf(AgentRunModel);
  });

  it('attaches current native question results and shared enabled status to the selected private detail', async () => {
    const { loadAdminRecordPageData } = await import('./admin-resource-route');
    const { getAdminResource } = await import('$lib/admin/resources');
    const projection = await questionScreeningFixture();
    const opportunity = {
      id: 'opp-1',
      sourceContentFingerprint: 'posting-fingerprint',
      sourceContentVersion: 1,
      title: 'Staff engineer',
    };
    mocks.requireAdminResource.mockReturnValue(
      getAdminResource('opportunities'),
    );
    mocks.getAdminRecord.mockResolvedValue(opportunity);
    mocks.listComboOptions.mockResolvedValue({});
    mocks.listReferenceOptions.mockResolvedValue({});
    mocks.loadCurrentScreeningQuestionAssessmentProjections.mockResolvedValue(
      Object.assign(new Map([['opp-1', projection]]), {
        questionScreeningEnabled: true,
        questionScreeningStatuses: new Map([['opp-1', 'current']]),
      }),
    );
    const data = await loadAdminRecordPageData('opportunities', 'opp-1', {
      workspaceSubject,
    });
    expect(
      mocks.loadCurrentScreeningQuestionAssessmentProjections,
    ).toHaveBeenCalledWith({
      concurrency: 4,
      opportunities: [opportunity],
      subject: workspaceSubject,
    });
    expect(data.record.questionScreeningProjection).toEqual(projection);
    expect(data.record.questionScreeningStatus).toBe('current');
    expect(data.record.questionScreeningEnabled).toBe(true);
  });

  it('passes the verified selected subject through the opportunity detail loader', async () => {
    const { loadAdminRecordPageData } = await import('./admin-resource-route');
    const { getAdminResource } = await import('$lib/admin/resources');
    const opportunity = {
      id: 'opp-1',
      sourceContentFingerprint: 'posting-fingerprint',
      sourceContentVersion: 1,
      title: 'Staff engineer',
    };
    const projection = {
      eligibilityBucket: 'unknown',
      ranking: { eligibilityPriority: 2, fitScore: 15 },
      reason: 'Eligibility needs clarification',
      sourceStatus: 'current',
    };
    mocks.requireAdminResource.mockReturnValue(
      getAdminResource('opportunities'),
    );
    mocks.getAdminRecord.mockResolvedValue(opportunity);
    mocks.listComboOptions.mockResolvedValue({});
    mocks.listReferenceOptions.mockResolvedValue({});
    mocks.loadCurrentOpportunityAssessmentProjections.mockResolvedValue(
      new Map([['opp-1', projection]]),
    );
    const data = await loadAdminRecordPageData('opportunities', 'opp-1', {
      workspaceSubject,
      includePrivateMatchingEvidence: true,
    });
    expect(mocks.listCurrentDiscoveryMatches).toHaveBeenCalledWith(
      ['opp-1'],
      workspaceSubject,
      { includePrivateEvidence: true },
    );
    expect(
      mocks.loadCurrentOpportunityAssessmentProjections,
    ).toHaveBeenCalledWith({
      opportunities: [
        {
          id: 'opp-1',
          sourceContentFingerprint: 'posting-fingerprint',
          sourceContentVersion: 1,
        },
      ],
      subject: workspaceSubject,
    });
    expect(data.record.assessmentProjection).toEqual(projection);
    expect(data.postingSupport).toEqual({
      relocationSupported: 'Unknown',
      visaOrEorPossible: 'Unknown',
    });
  });

  it('derives posting support from independently fingerprint-verified source while retaining raw model booleans', async () => {
    const { loadAdminRecordPageData } = await import('./admin-resource-route');
    const { getAdminResource } = await import('$lib/admin/resources');
    const { fingerprintOpportunitySourceContent } = await import(
      './opportunity-source-content'
    );
    const source = { descriptionRaw: 'We offer visa sponsorship.' };
    const record = {
      id: 'opp-1',
      relocationSupported: false,
      visaOrEorPossible: false,
      sourceContentJson: JSON.stringify(source),
      sourceContentVersion: 1,
      sourceContentFingerprint: fingerprintOpportunitySourceContent(source),
    };
    mocks.requireAdminResource.mockReturnValue(
      getAdminResource('opportunities'),
    );
    mocks.getAdminRecord.mockResolvedValue(record);
    mocks.listComboOptions.mockResolvedValue({});
    mocks.listReferenceOptions.mockResolvedValue({});
    const valid = await loadAdminRecordPageData('opportunities', 'opp-1', {
      workspaceSubject,
    });
    expect(valid.postingSupport).toEqual({
      relocationSupported: 'Unknown',
      visaOrEorPossible:
        'Visa sponsorship: yes (explicit posting evidence); EOR: Unknown',
    });
    expect(valid.record.visaOrEorPossible).toBe(false);
    record.sourceContentFingerprint = 'tampered';
    const tampered = await loadAdminRecordPageData('opportunities', 'opp-1', {
      workspaceSubject,
    });
    expect(tampered.postingSupport).toEqual({
      relocationSupported: 'Unknown',
      visaOrEorPossible: 'Unknown',
    });
  });

  it('does not read a private assessment from a detail loader without a selected subject', async () => {
    const { loadAdminRecordPageData } = await import('./admin-resource-route');
    const { getAdminResource } = await import('$lib/admin/resources');
    mocks.requireAdminResource.mockReturnValue(
      getAdminResource('opportunities'),
    );
    mocks.getAdminRecord.mockResolvedValue({
      id: 'opp-1',
      title: 'Staff engineer',
    });
    mocks.listComboOptions.mockResolvedValue({});
    mocks.listReferenceOptions.mockResolvedValue({});
    mocks.listCurrentDiscoveryMatches.mockClear();
    const data = await loadAdminRecordPageData('opportunities', 'opp-1', {
      includePrivateMatchingEvidence: true,
    });
    expect(mocks.listCurrentDiscoveryMatches).not.toHaveBeenCalled();
    expect(
      mocks.loadCurrentOpportunityAssessmentProjections,
    ).not.toHaveBeenCalled();
    expect(data.record.assessmentProjection).toBeNull();
  });

  it('loads compact opportunity facets only when the filter drawer requests them', async () => {
    const pageIds = ['opp-101', 'opp-102'];
    const pageRecords = pageIds.map((id) => ({ id, title: id }));
    mocks.countOpportunityRecords.mockResolvedValue(339);
    mocks.listOpportunityPageIds.mockResolvedValue(pageIds);
    mocks.listAdminRecords.mockResolvedValue([...pageRecords].reverse());
    mocks.listOpportunityFilterOptions.mockResolvedValue({
      employmentTypes: [],
      freshness: [],
      seniorities: [],
      skills: ['Rust', 'SvelteKit'],
      statuses: ['found', 'recommended'],
      workModes: [],
    });
    mocks.listComboOptions.mockResolvedValue({});
    mocks.listReferenceOptions.mockResolvedValue({});
    mocks.requireAdminResource.mockReturnValue({
      className: 'Opportunity',
      description: '',
      fields: [],
      icon: 'briefcase',
      label: 'Opportunities',
      orderBy: 'updated_at DESC',
      singularLabel: 'Opportunity',
      slug: 'opportunities',
      tableColumns: ['title'],
    });

    const { loadAdminResourcePageData } = await import(
      './admin-resource-route'
    );
    const data = await loadAdminResourcePageData(
      'opportunities',
      new URL('http://localhost/admin/opportunities?facets&page=2'),
      workspaceSubject,
    );

    expect(mocks.listOpportunityPageIds).toHaveBeenCalledWith(
      expect.objectContaining({
        filters: expect.objectContaining({ sort: 'best' }),
        limit: 100,
        offset: 100,
        reviewFilter: 'unsorted',
      }),
    );
    expect(mocks.listAdminRecords).toHaveBeenCalledTimes(1);
    expect(mocks.listAdminRecords).toHaveBeenCalledWith(
      expect.objectContaining({ slug: 'opportunities' }),
      {
        limit: 2,
        where: { 'id in': pageIds },
        select: expect.arrayContaining([
          'title',
          'sourceContentFingerprint',
          'sourceContentVersion',
        ]),
      },
    );
    expect(data.records.map((record) => record.id)).toEqual(pageIds);
    expect(mocks.listPrivateRecords).toHaveBeenCalledWith(
      'Application',
      workspaceSubject,
      {
        orderBy: 'updated_at DESC',
        where: { 'opportunityId in': pageIds },
      },
    );
    expect(data.opportunityFilterOptions.skills).toEqual(['Rust', 'SvelteKit']);
    expect(mocks.listOpportunityFilterOptions).toHaveBeenCalledWith(
      'unsorted',
      workspaceSubject,
      true,
    );
    expect(data.pagination).toMatchObject({
      page: 2,
      pageSize: 100,
      recordCount: 2,
      totalRecords: 339,
    });
  });

  it('applies opportunity drawer filters before pagination', async () => {
    const records = Array.from({ length: 300 }, (_, index) => ({
      id: `opp-${index + 1}`,
      requiredSkills: index === 299 ? 'SvelteKit' : 'Rust',
      title: `Opportunity ${index + 1}`,
    }));
    mocks.collections.set('Application', { list: vi.fn(async () => []) });
    mocks.countOpportunityRecords.mockResolvedValue(1);
    mocks.listOpportunityPageIds.mockResolvedValue(['opp-300']);
    mocks.listAdminRecords.mockResolvedValue([records[299]]);
    mocks.listComboOptions.mockResolvedValue({});
    mocks.listReferenceOptions.mockResolvedValue({});
    mocks.requireAdminResource.mockReturnValue({
      className: 'Opportunity',
      description: '',
      fields: [],
      icon: 'briefcase',
      label: 'Opportunities',
      orderBy: 'updated_at DESC',
      singularLabel: 'Opportunity',
      slug: 'opportunities',
      tableColumns: ['title'],
    });

    const { loadAdminResourcePageData } = await import(
      './admin-resource-route'
    );
    const data = await loadAdminResourcePageData(
      'opportunities',
      new URL('http://localhost/admin/opportunities?skill=SvelteKit'),
      workspaceSubject,
    );

    expect(data.records).toHaveLength(1);
    expect(data.records[0]?.id).toBe('opp-300');
    expect(data.pagination).toMatchObject({
      page: 1,
      recordCount: 1,
      totalRecords: 1,
    });
    expect(mocks.listOpportunityPageIds).toHaveBeenCalledWith(
      expect.objectContaining({
        filters: expect.objectContaining({ skills: ['SvelteKit'] }),
      }),
    );
  });

  it('defaults opportunity review filtering to unsorted decisions', async () => {
    const records = [
      { humanReviewStatus: '', id: 'opp-empty', title: 'Empty' },
      {
        humanReviewStatus: 'needs_input',
        id: 'opp-needs-input',
        title: 'Needs input',
      },
      { humanReviewStatus: 'reviewed', id: 'opp-reviewed', title: 'Reviewed' },
      { humanReviewStatus: 'apply', id: 'opp-apply', title: 'Apply' },
      { humanReviewStatus: 'maybe', id: 'opp-maybe', title: 'Maybe' },
      { humanReviewStatus: 'reject', id: 'opp-reject', title: 'Reject' },
    ];
    const pageIds = ['opp-empty', 'opp-needs-input', 'opp-reviewed'];
    mocks.countOpportunityRecords.mockResolvedValue(pageIds.length);
    mocks.listOpportunityPageIds.mockResolvedValue(pageIds);
    mocks.listAdminRecords.mockResolvedValue(records);
    mocks.listComboOptions.mockResolvedValue({});
    mocks.listReferenceOptions.mockResolvedValue({});
    mocks.requireAdminResource.mockReturnValue({
      className: 'Opportunity',
      description: '',
      fields: [],
      icon: 'briefcase',
      label: 'Opportunities',
      orderBy: 'updated_at DESC',
      singularLabel: 'Opportunity',
      slug: 'opportunities',
      tableColumns: ['title'],
    });

    const { loadAdminResourcePageData } = await import(
      './admin-resource-route'
    );
    const data = await loadAdminResourcePageData(
      'opportunities',
      new URL('http://localhost/admin/opportunities'),
      workspaceSubject,
    );

    expect(data.activeReviewFilter).toBe('unsorted');
    expect(data.records.map((record) => record.id)).toEqual([
      'opp-empty',
      'opp-needs-input',
      'opp-reviewed',
    ]);
    expect(data.pagination).toMatchObject({
      recordCount: 3,
      totalRecords: 3,
    });
    expect(mocks.countOpportunityRecords).toHaveBeenCalledWith(
      expect.objectContaining({ reviewFilter: 'unsorted' }),
    );
  });

  it('supports explicitly viewing matches across review statuses', async () => {
    const records = [
      { humanReviewStatus: '', id: 'opp-empty', title: 'Empty' },
      { humanReviewStatus: 'apply', id: 'opp-apply', title: 'Apply' },
      { humanReviewStatus: 'maybe', id: 'opp-maybe', title: 'Maybe' },
      { humanReviewStatus: 'reject', id: 'opp-reject', title: 'Reject' },
    ];
    mocks.countOpportunityRecords.mockResolvedValue(records.length);
    mocks.listOpportunityPageIds.mockResolvedValue(
      records.map((record) => record.id),
    );
    mocks.listAdminRecords.mockResolvedValue(records);
    mocks.listComboOptions.mockResolvedValue({});
    mocks.listReferenceOptions.mockResolvedValue({});
    mocks.requireAdminResource.mockReturnValue({
      className: 'Opportunity',
      description: '',
      fields: [],
      icon: 'briefcase',
      label: 'Opportunities',
      orderBy: 'updated_at DESC',
      singularLabel: 'Opportunity',
      slug: 'opportunities',
      tableColumns: ['title'],
    });

    const { loadAdminResourcePageData } = await import(
      './admin-resource-route'
    );
    const data = await loadAdminResourcePageData(
      'opportunities',
      new URL('http://localhost/admin/opportunities?review=all'),
      workspaceSubject,
    );

    expect(data.activeReviewFilter).toBe('all');
    expect(mocks.countOpportunityRecords).toHaveBeenCalledWith(
      expect.objectContaining({ currentQualified: true }),
    );
    expect(
      mocks.loadOpportunityScreeningProjectionPages,
    ).not.toHaveBeenCalled();
    expect(data.records[0]?.discoveryMatchScore).toBe(85);
    expect(data.records.map((record) => record.id)).toEqual([
      'opp-empty',
      'opp-apply',
      'opp-maybe',
      'opp-reject',
    ]);
  });

  it('applies task owner and status filters before pagination', async () => {
    const records = [
      {
        assigneeRole: 'owner',
        id: 'task-owner-open',
        status: 'open',
        title: 'Owner open',
      },
      {
        assigneeRole: 'agent',
        id: 'task-agent-done',
        status: 'done',
        title: 'Agent done',
      },
    ];
    mocks.countAdminResourceRecords.mockResolvedValue(1);
    mocks.listAdminRecords.mockResolvedValue([records[0]]);
    mocks.listComboOptions.mockResolvedValue({});
    mocks.listReferenceOptions.mockResolvedValue({});
    mocks.requireAdminResource.mockReturnValue({
      className: 'Task',
      description: '',
      fields: [],
      icon: 'check-square',
      label: 'Tasks',
      orderBy: 'updated_at DESC',
      singularLabel: 'Task',
      slug: 'tasks',
      tableColumns: ['title'],
    });

    const { loadAdminResourcePageData } = await import(
      './admin-resource-route'
    );
    const data = await loadAdminResourcePageData(
      'tasks',
      new URL('http://localhost/admin/tasks?owner=owner&status=open'),
    );

    expect(data.activeTaskOwnerFilter).toBe('owner');
    expect(data.activeTaskStatusFilter).toBe('open');
    // Lists label only the references on the page (#86); the full picker
    // option load stays on form paths.
    expect(mocks.listReferenceOptions).not.toHaveBeenCalled();
    expect(mocks.listPageReferenceOptions).toHaveBeenCalledWith(
      expect.objectContaining({ slug: 'tasks' }),
      [records[0]],
    );
    expect(data.records.map((record) => record.id)).toEqual([
      'task-owner-open',
    ]);
    expect(data.pagination).toMatchObject({
      recordCount: 1,
      totalRecords: 1,
    });
    expect(mocks.countAdminResourceRecords).toHaveBeenCalledWith(
      expect.objectContaining({ slug: 'tasks' }),
      {
        where: {
          assigneeRole: 'owner',
          status: 'open',
        },
      },
    );
    expect(mocks.listAdminRecords).toHaveBeenCalledWith(
      expect.objectContaining({ slug: 'tasks' }),
      {
        limit: 250,
        offset: 0,
        where: {
          assigneeRole: 'owner',
          status: 'open',
        },
      },
    );
  });

  it('lists open work by default, with counts from the same filter, and names the job', async () => {
    const subject = {
      profileId: 'profile-1',
      tenantId: 'tenant-1',
      userId: 'user-1',
    };
    const stored = [{ id: 'task-1', status: 'open', title: 'Stored title' }];
    mocks.countAdminResourceRecords.mockResolvedValue(1);
    mocks.listAdminRecords.mockResolvedValue(stored);
    mocks.listComboOptions.mockResolvedValue({});
    mocks.requireAdminResource.mockReturnValue({
      className: 'Task',
      description: '',
      fields: [],
      icon: 'check-square',
      label: 'Tasks',
      orderBy: 'updated_at DESC',
      singularLabel: 'Task',
      slug: 'tasks',
      tableColumns: ['title'],
    });
    taskPresentationMock.withTaskTitles.mockClear();
    taskPresentationMock.withTaskTitles.mockResolvedValueOnce([
      { ...stored[0], displayTitle: 'Named title' },
    ]);
    const { loadAdminResourcePageData } = await import(
      './admin-resource-route'
    );
    const whereOf = (mock: { mock: { calls: unknown[][] } }) =>
      (mock.mock.calls.at(-1)?.[1] as { where?: unknown })?.where;
    const openWork = { 'status in': ['open', 'in_progress', 'blocked'] };

    // No status chosen: open work only.
    const byDefault = await loadAdminResourcePageData(
      'tasks',
      new URL('http://localhost/admin/tasks'),
      subject,
    );
    expect(byDefault.activeTaskStatusFilter).toBe('active');
    expect(whereOf(mocks.listAdminRecords)).toEqual(openWork);
    expect(whereOf(mocks.countAdminResourceRecords)).toEqual(openWork);
    expect(byDefault.records).toEqual([
      { ...stored[0], displayTitle: 'Named title' },
    ]);
    expect(taskPresentationMock.withTaskTitles).toHaveBeenLastCalledWith(
      stored,
      subject,
    );

    // "All" lists finished tasks too.
    const all = await loadAdminResourcePageData(
      'tasks',
      new URL('http://localhost/admin/tasks?status=all'),
      subject,
    );
    expect(all.activeTaskStatusFilter).toBe('all');
    expect(whereOf(mocks.listAdminRecords)).toBeUndefined();
    expect(whereOf(mocks.countAdminResourceRecords)).toBeUndefined();

    // One status.
    await loadAdminResourcePageData(
      'tasks',
      new URL('http://localhost/admin/tasks?status=done'),
      subject,
    );
    expect(whereOf(mocks.listAdminRecords)).toEqual({ status: 'done' });
    expect(whereOf(mocks.countAdminResourceRecords)).toEqual({
      status: 'done',
    });
  });

  it('loads latest evaluation scores in one batch for deliberate review history', async () => {
    const records = [
      {
        id: 'opp-1',
        scoringMaterialFingerprint: 'material-opp-1',
        sourceContentFingerprint: 'fingerprint-opp-1',
        title: 'Opportunity 1',
      },
      {
        id: 'opp-2',
        scoringMaterialFingerprint: 'material-opp-2',
        sourceContentFingerprint: 'fingerprint-opp-2',
        title: 'Opportunity 2',
      },
      {
        id: 'opp-3',
        sourceContentFingerprint: 'fingerprint-opp-3',
        title: 'Opportunity 3',
      },
      {
        id: 'opp-4',
        sourceContentFingerprint: '',
        title: 'Opportunity 4',
      },
    ];
    const evaluationScoreList = vi.fn(
      async (_options?: Record<string, unknown>) => [
        {
          id: 'score-opp-2-stale',
          opportunityId: 'opp-2',
          score: 99,
          sourceContentFingerprint: 'fingerprint-opp-2-old',
          updated_at: '2026-01-03T00:00:00.000Z',
        },
        {
          id: 'score-opp-2-legacy',
          opportunityId: 'opp-2',
          score: 98,
          sourceContentFingerprint: '',
          updated_at: '2026-01-02T12:00:00.000Z',
        },
        {
          id: 'score-opp-2-newer',
          opportunityId: 'opp-2',
          score: 92,
          scoringMaterialFingerprint: 'material-opp-2',
          sourceContentFingerprint: 'fingerprint-opp-2',
          updated_at: '2026-01-02T00:00:00.000Z',
        },
        {
          id: 'score-opp-1',
          opportunityId: 'opp-1',
          score: 91,
          scoringMaterialFingerprint: 'material-opp-1',
          sourceContentFingerprint: 'fingerprint-opp-1',
          updated_at: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'score-opp-3-legacy',
          opportunityId: 'opp-3',
          score: 90,
          sourceContentFingerprint: '',
          updated_at: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'score-opp-4-legacy',
          opportunityId: 'opp-4',
          score: 88,
          sourceContentFingerprint: '',
          updated_at: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'score-opp-2-older',
          createdByProfileId: 'profile-human',
          opportunityId: 'opp-2',
          score: 72,
          sourceContentFingerprint: 'fingerprint-opp-2',
          updated_at: '2025-12-31T00:00:00.000Z',
        },
      ],
    );
    mocks.listPrivateRecords.mockImplementation(async (className: string) =>
      className === 'EvaluationScore' ? await evaluationScoreList() : [],
    );
    mocks.countOpportunityRecords.mockResolvedValue(records.length);
    mocks.listOpportunityPageIds.mockResolvedValue([
      'opp-2',
      'opp-1',
      'opp-4',
      'opp-3',
    ]);
    mocks.listAdminRecords.mockResolvedValue(records);
    mocks.listComboOptions.mockResolvedValue({});
    mocks.listReferenceOptions.mockResolvedValue({});
    mocks.requireAdminResource.mockReturnValue({
      className: 'Opportunity',
      description: '',
      fields: [],
      icon: 'briefcase',
      label: 'Opportunities',
      orderBy: 'updated_at DESC',
      singularLabel: 'Opportunity',
      slug: 'opportunities',
      tableColumns: ['title'],
    });

    const { loadAdminResourcePageData } = await import(
      './admin-resource-route'
    );
    const data = await loadAdminResourcePageData(
      'opportunities',
      new URL('http://localhost/admin/opportunities?review=apply'),
      workspaceSubject,
    );

    expect(
      data.records.map((record) => [record.id, record.latestScore]),
    ).toEqual([
      ['opp-2', 72],
      ['opp-1', 91],
      ['opp-4', null],
      ['opp-3', null],
    ]);
    expect(mocks.listPrivateRecords).toHaveBeenCalledWith(
      'EvaluationScore',
      workspaceSubject,
      {
        orderBy: 'updated_at DESC',
        where: { 'opportunityId in': ['opp-2', 'opp-1', 'opp-4', 'opp-3'] },
      },
    );
  });

  it('loads project names onto experience rows so projects are visible in the experience list', async () => {
    const records = [
      {
        experienceKey: 'happy-vertical',
        id: 'experience-1',
      },
      {
        experienceKey: 'other',
        id: 'experience-2',
      },
    ];
    const projectList = vi.fn(async () => [
      {
        experienceId: 'experience-1',
        name: 's-m-r-t',
        projectKey: 'smrt',
      },
      {
        experienceId: 'experience-1',
        name: 'AI applications',
        projectKey: 'ai-apps',
      },
    ]);
    mocks.collections.set('Project', { list: projectList });
    mocks.countAdminResourceRecords.mockResolvedValue(records.length);
    mocks.listAdminRecords.mockResolvedValue(records);
    mocks.listComboOptions.mockResolvedValue({});
    mocks.listReferenceOptions.mockResolvedValue({});
    mocks.requireAdminResource.mockReturnValue({
      className: 'Experience',
      description: '',
      fields: [],
      icon: 'briefcase',
      label: 'Experience',
      orderBy: 'sortOrder ASC',
      singularLabel: 'experience item',
      slug: 'experience',
      tableColumns: ['experienceKey', 'projectNames'],
    });

    const { loadAdminResourcePageData } = await import(
      './admin-resource-route'
    );
    const data = await loadAdminResourcePageData(
      'experience',
      new URL('http://localhost/admin/experience'),
    );

    expect(projectList).toHaveBeenCalledWith({
      orderBy: 'sortOrder ASC',
      where: { 'experienceId in': ['experience-1', 'experience-2'] },
    });
    expect(data.records).toEqual([
      {
        experienceKey: 'happy-vertical',
        id: 'experience-1',
        projectNames: 's-m-r-t, AI applications',
      },
      {
        experienceKey: 'other',
        id: 'experience-2',
        projectNames: '',
      },
    ]);
  });

  it('loads inline editor data for projects associated with an experience record', async () => {
    const projectRecords = [
      {
        endPrecision: 'year',
        experienceId: 'experience-1',
        id: 'project-1',
        name: 's-m-r-t',
        projectKey: 'smrt',
        startPrecision: 'year',
        summary: 'Schema and domain knowledge tooling.',
      },
      {
        endPrecision: 'year',
        experienceId: 'experience-1',
        id: 'project-2',
        name: '',
        projectKey: 'ai-apps',
        startPrecision: 'year',
        summary: '',
      },
    ];
    const achievementRecords = [
      {
        body: 'Generated schema-aware code review context.',
        experienceId: 'experience-1',
        id: 'achievement-1',
        metric: '',
        projectId: 'project-1',
        title: 'Domain review context',
      },
      {
        body: 'Captured architecture decisions.',
        experienceId: 'experience-1',
        id: 'achievement-2',
        metric: '3 workflows',
        projectId: 'project-1',
        title: '',
      },
    ];
    const projectList = vi.fn(async () => projectRecords);
    const achievementList = vi.fn(async () => achievementRecords);
    const experienceResource = {
      className: 'Experience',
      description: '',
      fields: [],
      icon: 'briefcase',
      label: 'Experience',
      orderBy: 'sortOrder ASC',
      singularLabel: 'experience item',
      slug: 'experience',
      tableColumns: ['experienceKey', 'projectNames'],
    };
    const projectResource = {
      className: 'Project',
      description: '',
      fields: [{ key: 'experienceId', kind: 'combo', label: 'Experience' }],
      icon: 'layers',
      label: 'Projects',
      orderBy: 'sortOrder ASC',
      singularLabel: 'project',
      slug: 'projects',
      tableColumns: ['name'],
    };
    const achievementResource = {
      className: 'Achievement',
      description: '',
      fields: [
        { key: 'experienceId', kind: 'combo', label: 'Experience' },
        { key: 'projectId', kind: 'combo', label: 'Project' },
        { key: 'title', kind: 'text', label: 'Title' },
        { key: 'body', kind: 'textarea', label: 'Body' },
      ],
      icon: 'file-text',
      label: 'Achievements',
      orderBy: 'sortOrder ASC',
      singularLabel: 'achievement',
      slug: 'achievements',
      tableColumns: ['title'],
    };
    mocks.collections.set('Project', { list: projectList });
    mocks.collections.set('Achievement', { list: achievementList });
    mocks.getAdminRecord.mockResolvedValue({
      experienceKey: 'happy-vertical',
      id: 'experience-1',
    });
    mocks.listComboOptions.mockResolvedValue({});
    mocks.listReferenceOptions.mockResolvedValue({});
    mocks.requireAdminResource.mockImplementation((slug: string) => {
      if (slug === 'projects') return projectResource;
      if (slug === 'achievements') return achievementResource;
      return experienceResource;
    });

    const { loadAdminRecordPageData } = await import('./admin-resource-route');
    const data = await loadAdminRecordPageData('experience', 'experience-1', {
      includeRelatedProjects: true,
      returnTo: 'https://example.test/admin/experience',
    });

    // One bounded option plan for the record's own form, one for both
    // related editors; none of the per-kind loaders that used to be fired
    // side by side.
    expect(mocks.listAdminFormOptions.mock.calls).toEqual([
      [[experienceResource]],
      [[projectResource, achievementResource]],
    ]);
    expect(mocks.listComboOptions).not.toHaveBeenCalled();
    expect(mocks.listReferenceOptions).not.toHaveBeenCalled();
    expect(projectList).toHaveBeenCalledWith({
      orderBy: 'sortOrder ASC',
      where: { experienceId: 'experience-1' },
    });
    expect(achievementList).toHaveBeenCalledWith({
      orderBy: 'sortOrder ASC',
      where: { 'projectId in': ['project-1', 'project-2'] },
    });
    expect(data.relatedProjects).toEqual([
      {
        achievements: [
          {
            body: 'Generated schema-aware code review context.',
            href: '/admin/achievements/achievement-1',
            id: 'achievement-1',
            label: 'Generated schema-aware code review context.',
            metric: '',
            record: achievementRecords[0],
          },
          {
            body: 'Captured architecture decisions.',
            href: '/admin/achievements/achievement-2',
            id: 'achievement-2',
            label: 'Captured architecture decisions.',
            metric: '3 workflows',
            record: achievementRecords[1],
          },
        ],
        href: '/admin/projects/project-1',
        id: 'project-1',
        label: 's-m-r-t',
        record: projectRecords[0],
        summary: 'Schema and domain knowledge tooling.',
      },
      {
        achievements: [],
        href: '/admin/projects/project-2',
        id: 'project-2',
        label: 'ai-apps',
        record: projectRecords[1],
        summary: '',
      },
    ]);
    expect(data.relatedProjectBulletEditor).toMatchObject({
      createRecord: {
        experienceId: 'experience-1',
        sortOrder: 0,
      },
      resource: achievementResource,
    });
    expect(data.relatedProjectEditor).toMatchObject({
      createRecord: {
        endPrecision: 'year',
        experienceId: 'experience-1',
        sortOrder: 2,
        startPrecision: 'year',
      },
      resource: projectResource,
    });
    expect(data.returnTo).toBe('');
  });

  it('creates a related project against the current experience item', async () => {
    const projectResource = {
      className: 'Project',
      description: '',
      fields: [],
      icon: 'layers',
      label: 'Projects',
      orderBy: 'sortOrder ASC',
      singularLabel: 'project',
      slug: 'projects',
      tableColumns: ['name'],
    };
    const form = new FormData();
    form.set('experienceId', 'other-experience');
    form.set('name', 'Inline project');
    mocks.createAdminRecord.mockResolvedValue({ id: 'project-1' });
    mocks.requireAdminResource.mockReturnValue(projectResource);

    const { createExperienceProjectAction } = await import(
      './admin-resource-route'
    );
    await createExperienceProjectAction(
      'experience-1',
      new Request('http://localhost/admin/experience/experience-1/edit', {
        body: form,
        method: 'POST',
      }),
      { id: 'user-1' },
    );

    const [, submittedForm, user] = mocks.createAdminRecord.mock.calls[0];
    expect(submittedForm.get('experienceId')).toBe('experience-1');
    expect(submittedForm.get('name')).toBe('Inline project');
    expect(user).toEqual({ id: 'user-1' });
  });

  it('updates a related project only when it belongs to the current experience item', async () => {
    const projectResource = {
      className: 'Project',
      description: '',
      fields: [],
      icon: 'layers',
      label: 'Projects',
      orderBy: 'sortOrder ASC',
      singularLabel: 'project',
      slug: 'projects',
      tableColumns: ['name'],
    };
    const form = new FormData();
    form.set('experienceId', 'other-experience');
    form.set('id', 'project-1');
    form.set('name', 'Updated project');
    mocks.getAdminRecord.mockResolvedValue({
      experienceId: 'experience-1',
      id: 'project-1',
    });
    mocks.requireAdminResource.mockReturnValue(projectResource);
    mocks.updateAdminRecord.mockResolvedValue({ id: 'project-1' });

    const { updateExperienceProjectAction } = await import(
      './admin-resource-route'
    );
    await updateExperienceProjectAction(
      'experience-1',
      new Request('http://localhost/admin/experience/experience-1/edit', {
        body: form,
        method: 'POST',
      }),
      { id: 'user-1' },
    );

    const [, submittedForm, user] = mocks.updateAdminRecord.mock.calls[0];
    expect(submittedForm.get('experienceId')).toBe('experience-1');
    expect(submittedForm.get('id')).toBe('project-1');
    expect(submittedForm.get('name')).toBe('Updated project');
    expect(user).toEqual({ id: 'user-1' });
  });

  it('creates a project bullet against a project on the current experience item', async () => {
    const projectResource = {
      className: 'Project',
      description: '',
      fields: [],
      icon: 'layers',
      label: 'Projects',
      orderBy: 'sortOrder ASC',
      singularLabel: 'project',
      slug: 'projects',
      tableColumns: ['name'],
    };
    const achievementResource = {
      className: 'Achievement',
      description: '',
      fields: [
        { key: 'experienceId', kind: 'combo', label: 'Experience' },
        { key: 'projectId', kind: 'combo', label: 'Project' },
        { key: 'title', kind: 'text', label: 'Title' },
        { key: 'body', kind: 'textarea', label: 'Body' },
      ],
      icon: 'file-text',
      label: 'Achievements',
      orderBy: 'sortOrder ASC',
      singularLabel: 'achievement',
      slug: 'achievements',
      tableColumns: ['title'],
    };
    const form = new FormData();
    form.set('experienceId', 'other-experience');
    form.set('projectId', 'project-1');
    form.set('title', 'Project bullet');
    form.set('body', 'Created without a title.');
    mocks.getAdminRecord.mockResolvedValue({
      experienceId: 'experience-1',
      id: 'project-1',
    });
    mocks.createAdminRecord.mockResolvedValue({ id: 'achievement-1' });
    mocks.requireAdminResource.mockImplementation((slug: string) =>
      slug === 'projects' ? projectResource : achievementResource,
    );

    const { createExperienceProjectBulletAction } = await import(
      './admin-resource-route'
    );
    await createExperienceProjectBulletAction(
      'experience-1',
      new Request('http://localhost/admin/experience/experience-1/edit', {
        body: form,
        method: 'POST',
      }),
      { id: 'user-1' },
    );

    const [, submittedForm, user] = mocks.createAdminRecord.mock.calls[0];
    expect(submittedForm.get('experienceId')).toBe('experience-1');
    expect(submittedForm.get('projectId')).toBe('project-1');
    expect(submittedForm.get('title')).toBe('');
    expect(submittedForm.get('body')).toBe('Created without a title.');
    expect(user).toEqual({ id: 'user-1' });
  });

  it('updates a project bullet only when its project belongs to the current experience item', async () => {
    const projectResource = {
      className: 'Project',
      description: '',
      fields: [],
      icon: 'layers',
      label: 'Projects',
      orderBy: 'sortOrder ASC',
      singularLabel: 'project',
      slug: 'projects',
      tableColumns: ['name'],
    };
    const achievementResource = {
      className: 'Achievement',
      description: '',
      fields: [
        { key: 'experienceId', kind: 'combo', label: 'Experience' },
        { key: 'projectId', kind: 'combo', label: 'Project' },
        { key: 'title', kind: 'text', label: 'Title' },
        { key: 'body', kind: 'textarea', label: 'Body' },
      ],
      icon: 'file-text',
      label: 'Achievements',
      orderBy: 'sortOrder ASC',
      singularLabel: 'achievement',
      slug: 'achievements',
      tableColumns: ['title'],
    };
    const form = new FormData();
    form.set('experienceId', 'other-experience');
    form.set('id', 'achievement-1');
    form.set('projectId', 'other-project');
    form.set('title', 'Updated bullet');
    form.set('body', 'Updated without a title.');
    mocks.getAdminRecord
      .mockResolvedValueOnce({
        experienceId: 'experience-1',
        id: 'achievement-1',
        projectId: 'project-1',
      })
      .mockResolvedValueOnce({
        experienceId: 'experience-1',
        id: 'project-1',
      });
    mocks.updateAdminRecord.mockResolvedValue({ id: 'achievement-1' });
    mocks.requireAdminResource.mockImplementation((slug: string) =>
      slug === 'projects' ? projectResource : achievementResource,
    );

    const { updateExperienceProjectBulletAction } = await import(
      './admin-resource-route'
    );
    await updateExperienceProjectBulletAction(
      'experience-1',
      new Request('http://localhost/admin/experience/experience-1/edit', {
        body: form,
        method: 'POST',
      }),
      { id: 'user-1' },
    );

    const [, submittedForm, user] = mocks.updateAdminRecord.mock.calls[0];
    expect(submittedForm.get('experienceId')).toBe('experience-1');
    expect(submittedForm.get('id')).toBe('achievement-1');
    expect(submittedForm.get('projectId')).toBe('project-1');
    expect(submittedForm.get('title')).toBe('');
    expect(submittedForm.get('body')).toBe('Updated without a title.');
    expect(user).toEqual({ id: 'user-1' });
  });

  it.each([
    {
      action: 'reviewOpportunityAction',
      auditAction: 'admin.reviewOpportunity',
      fields: { humanReviewStatus: 'maybe', opportunityId: 'opp-1' },
      handler: 'updateOpportunityReview',
    },
    {
      action: 'bulkReviewOpportunitiesAction',
      auditAction: 'admin.bulkReviewOpportunities',
      fields: { humanReviewStatus: 'maybe', opportunityId: 'opp-1' },
      handler: 'bulkUpdateOpportunityReviews',
    },
  ] as const)('$action asserts the opportunity read its workflow performs', async ({
    action,
    fields,
    handler,
    auditAction,
  }) => {
    const route = await import('./admin-resource-route');
    mocks[handler].mockResolvedValue({ id: 'job-1' } as never);
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});

    for (const denied of ['workflow.application.review']) {
      await expect(
        route[action](
          postForm('/admin/opportunities', fields),
          ownerLocals(without(denied)),
        ),
        denied,
      ).rejects.toMatchObject({
        body: { message: 'Forbidden' },
        status: 403,
      });
    }
    expect(mocks[handler]).not.toHaveBeenCalled();

    await route[action](
      postForm('/admin/opportunities', fields),
      ownerLocals(),
    );

    expect(mocks[handler]).toHaveBeenCalledWith(
      expect.objectContaining({ subject: workspaceSubject }),
    );
    expect(auditEntries(info)).toContainEqual(
      expect.objectContaining({
        action: auditAction,
        actorUserId: 'user-1',
      }),
    );
    info.mockRestore();
  });

  it('returns a bounded row error for an inactive source crawl refusal', async () => {
    mocks.requireAdminResource.mockReturnValue({ className: 'Source' });
    mocks.enqueueSourceCrawl.mockRejectedValue(
      new Error(
        `Source is not explicitly active. ${'Enable it first. '.repeat(40)}`,
      ),
    );
    const form = new FormData();
    form.set('sourceId', 'source-1');
    const { crawlSourceNowAction } = await import('./admin-resource-route');
    const result = await crawlSourceNowAction(
      'sources',
      new Request('http://localhost/admin/sources', {
        body: form,
        method: 'POST',
      }),
    );

    expect(result.status).toBe('error');
    expect(result.message).toContain('not explicitly active');
    expect(result.message).toHaveLength(300);
  });
});

/**
 * The triage deck is a modal over the opportunity list, so it has no page load
 * of its own: it posts the list's filter parameters to this action and gets one
 * window of the queue back.
 */
describe('triageQueueAction', () => {
  beforeEach(() => {
    mocks.loadTriageQueue.mockClear();
    mocks.latestPostingPreflightStatus.mockClear();
  });

  /** The one queue request the action under test made. */
  function queueRequest() {
    const [call] = mocks.loadTriageQueue.mock.calls as unknown as [
      unknown[] | undefined,
    ];
    if (!call) throw new Error('Expected loadTriageQueue to be called');
    return call[0] as {
      context?: 'agent' | 'list';
      filters: Record<string, unknown>;
      limit: number;
      offset: number;
      search?: string;
    };
  }

  it('reads one window under the list context and its recorded posting checks', async () => {
    const { triageQueueAction } = await import('./admin-resource-route');

    const result = await triageQueueAction(
      postForm('/admin/opportunities', {
        limit: '3',
        offset: '0',
        search: '',
      }),
    );

    const request = queueRequest();
    expect(request.limit).toBe(3);
    expect(request.offset).toBe(0);
    expect(request.context).toBe('list');
    expect(request.filters.status).toBe('all');
    expect(request.filters.sort).toBe('best');
    expect(request.filters.excludeExpired).toBe(false);
    expect(request.filters.excludeStale).toBe(false);
    expect(result.total).toBe(3);
    expect(result.candidates).toHaveLength(1);
    // The verdict lives in the audit trail, not on the opportunity row, so the
    // card can only show it if the action reads it for the window in hand.
    expect(mocks.latestPostingPreflightStatus).toHaveBeenCalledWith('opp-1');
    expect(result.preflights['opp-1']).toMatchObject({ state: 'live' });
  });

  it('carries the list filters and the skip offset across', async () => {
    const { triageQueueAction } = await import('./admin-resource-route');

    await triageQueueAction(
      postForm('/admin/opportunities', {
        offset: '4',
        search: 'skill=Rust&workMode=remote&q=platform',
      }),
    );

    const request = queueRequest();
    expect(request.offset).toBe(4);
    expect(request.search).toBe('platform');
    expect(request.filters.skills).toEqual(['Rust']);
    expect(request.filters.workModes).toEqual(['remote']);
  });

  it('keeps all list ordering and exclusion filters in the queue request', async () => {
    const { triageQueueAction } = await import('./admin-resource-route');

    await triageQueueAction(
      postForm('/admin/opportunities', {
        search:
          'status=archived&sort=rating&sortDirection=asc&excludeExpired=true&excludeStale=true&freshness=fresh',
      }),
    );

    const request = queueRequest();
    expect(request.filters).toMatchObject({
      excludeExpired: true,
      excludeStale: true,
      freshness: 'fresh',
      sort: 'rating',
      sortDirection: 'asc',
      status: 'archived',
    });
  });

  it('ignores a non-numeric offset and caps an oversized window', async () => {
    const { triageQueueAction } = await import('./admin-resource-route');

    await triageQueueAction(
      postForm('/admin/opportunities', {
        limit: '500',
        offset: 'nope',
        search: '',
      }),
    );

    const request = queueRequest();
    expect(request.offset).toBe(0);
    // Clamped to the server's own window (#452): three cards, not five.
    expect(request.limit).toBe(3);
  });
});
