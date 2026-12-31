import type { User } from '@happyvertical/smrt-users';
import { error, fail } from '@sveltejs/kit';
import type { AdminListPagination } from '$lib/admin/pagination';
import {
  createAdminListPagination,
  positiveIntegerSearchParam,
} from '$lib/admin/pagination';
import {
  type AdminResourcePageData,
  createPendingAdminListPagination,
  OPPORTUNITY_DEFAULT_REVIEW_FILTER,
} from '$lib/admin/resource-shell';
import type { AdminResource } from '$lib/admin/resources';
import experienceData from '$lib/data/experience.json';
import skillsData from '$lib/data/skills.json';
import { applicationStatuses } from '$lib/objects/lifecycle';
import {
  activeTaskStatuses,
  openWorkTaskStatusFilter,
} from '$lib/objects/workflow';
import { getOpportunityEligibility } from '$lib/opportunity-eligibility';
import {
  EMPTY_OPPORTUNITY_FILTER_OPTIONS,
  filterStateFromSearchParams,
  isOpportunityDiscovery,
  type OpportunityFilterOptions,
} from '$lib/opportunity-filters';
import { opportunityPostingSupport } from '$lib/opportunity-posting-support';
import { candidateSkillTermsFromData } from '$lib/skill-matching';
import { detectUrlIntake } from '$lib/url-intake';
import type { AdminRecord } from './admin-data';
import {
  countAdminResourceRecords,
  createAdminRecord,
  DEFAULT_ADMIN_RECORD_PAGE_SIZE,
  deleteAdminRecord,
  getAdminRecord,
  listAdminFormOptions,
  listAdminRecords,
  listComboOptions,
  listPageReferenceOptions,
  requireAdminResource,
  serializeRecord,
  updateAdminRecord,
} from './admin-data';
import {
  countOpportunityRecords,
  createOpportunityQueryFingerprint,
  discoveryMatchForRecord,
  listCurrentDiscoveryMatches,
  listOpportunityFilterOptions,
  listOpportunityPageIds,
  loadOpportunityScreeningProjectionPages,
  OPPORTUNITY_TABLE_PAGE_SIZE,
} from './admin-opportunity-query';
import {
  acceptOpportunityForApplication,
  archiveApplicationForCleanup,
  ensureCompanyResearch,
  processRecommendationTask,
  recordApplicationOutcome,
  recordApplicationSubmission,
  recordApplicationSubmissionBlocker,
  recordSentApplication,
  syncRecommendedOpportunityDecisionTasks,
} from './application-workflow';
import { runBoundedReads } from './bounded-reads.js';
import { acceptFactCandidate, createFactIntakeFromText } from './fact-workflow';
import { getMatchingDiscoveryProgress } from './matching-projection-read.js';
import { loadCurrentPartialOpportunityAssessmentProjections } from './opportunity-assessment-partial-projection';
import {
  loadCurrentOpportunityAssessmentProjections,
  loadOpportunityAssessmentQueryContext,
} from './opportunity-assessment-store';
import { logOpportunityContextTiming } from './opportunity-context-timing.js';
import { loadOpportunityDetails } from './opportunity-details';
import { verifiedOpportunityEligibilityProjection } from './opportunity-eligibility-refresh';
import { parseOpportunityReasonJson } from './opportunity-intelligence';
import {
  enqueueOpportunityIntelligenceWithStatus,
  isOpportunityIntelligenceEnqueueError,
} from './opportunity-intelligence-job';
import { loadCurrentOpportunityResumeFitReviewProjections } from './opportunity-resume-fit-review-projection.js';
import {
  loadCurrentOpportunityReviewOverlays,
  type OpportunityReviewOverlay,
} from './opportunity-review-overlay.js';
import {
  type OwnOpportunityReviewValues,
  ownReviewValues,
  projectOwnOpportunityReview,
  resolveReviewSubmission,
} from './opportunity-review-projection.js';
import { opportunityWithSourceContent } from './opportunity-source-content';
import { loadCurrentSourceEligibilityProjections } from './opportunity-source-eligibility-projection.js';
import { sweepInactiveSourceOpportunities } from './opportunity-sweep';
import { analyzeOpportunityVideoRequirements } from './opportunity-video-requirements';
import { loadCurrentOpportunityVideoRequirementsProjections } from './opportunity-video-requirements-projection';
import {
  isOwnerAuthorityDenial,
  type OwnerPrincipalLocals,
  runAsOwner,
} from './owner-principal';
import { latestPostingPreflightStatus } from './posting-preflight-status';
import {
  getPrivateRecord,
  listPrivateRecords,
  requireWorkspaceSubject,
} from './private-workspace.js';
import { loadCurrentScreeningQuestionAssessmentProjections } from './screening-question-assessment-service.js';
import { getCollection } from './smrt';
import {
  enqueueSourceCrawl,
  isSourceCrawlEnqueueError,
} from './source-schedules';
import { withTaskTitles } from './task-presentation.js';
import { postingPreflightOperations } from './workflow-operations';
import {
  requireCandidateWorkspaceSubject,
  type WorkspaceSubject,
  withVerifiedWorkspaceSubject,
  workspaceSubjectFromLocals,
} from './workspace-subject.js';
import { workspaceWorkflowOperation } from './workspace-workflow-capabilities.js';

type AdminActor = Pick<User, 'id'> | null | undefined;

interface AdminOperation {
  action: string;
  collection: string;
}

/**
 * Run an agent-drivable admin mutation as the signed-in owner. Every generated
 * `(collection, action)` permission the workflow needs is asserted inside the
 * principal run before any read or write, so the form action and the
 * MCP/WebMCP surfaces share one authorization gate.
 */
async function runOwnerMutation<T>(
  locals: OwnerPrincipalLocals,
  action: string,
  operations: AdminOperation | readonly AdminOperation[],
  fn: (user: AdminActor) => Promise<T>,
): Promise<T> {
  const subject = workspaceSubjectFromLocals(locals);
  const required = Array.isArray(operations)
    ? (operations as readonly AdminOperation[])
    : [operations as AdminOperation];
  try {
    return await runAsOwner(
      locals,
      async (run) => {
        for (const operation of required) {
          await run.assertOperation(operation.collection, operation.action);
        }
        // Native principal entry creates a fresh tenant context. Revalidate
        // the hook-minted subject only after permission checks, then retain
        // that exact profile scope through private service and audit writes.
        return await withVerifiedWorkspaceSubject(
          subject,
          async () => await fn(locals.user),
        );
      },
      {
        action: `admin.${action}`,
        auditMetadata: { operations: required.map((entry) => ({ ...entry })) },
      },
    );
  } catch (cause) {
    if (isOwnerAuthorityDenial(cause)) error(403, 'Forbidden');
    throw cause;
  }
}

/**
 * `createDraftApplicationForOpportunity()`: runs the posting preflight
 * (`postingPreflightOperations`: the opportunity re-read under the lifecycle
 * lock plus the `AgentRun` audit surrogate), reads the opportunity, lists and
 * creates or updates its application, reads the published resume asset for the
 * default resume mode, moves the opportunity into the apply workflow, and
 * syncs (lists, creates, closes) the application's workflow tasks. A closed
 * posting archives the applications and cancels their tasks instead.
 */
const createDraftApplicationOperations = [
  workspaceWorkflowOperation('application.prepare'),
  workspaceWorkflowOperation('task.sync'),
] satisfies AdminOperation[];

// Match the curated job-search sweep API. Private application/decision CRUD
// and the old AgentRun read surrogate are intentionally no longer exposed.
const opportunitySweepOperations = [
  { action: 'read', collection: 'opportunities' },
  { action: 'update', collection: 'opportunities' },
  { action: 'read', collection: 'sources' },
  workspaceWorkflowOperation('audit.record'),
] satisfies AdminOperation[];

// Keep triage aligned with the curated job-search deep-dive endpoint.
// The review capability authorizes the scoped decision and its follow-ups.
const opportunityDigDeeperOperations = [
  { action: 'read', collection: 'opportunities' },
  { action: 'read', collection: 'companies' },
  workspaceWorkflowOperation('application.review'),
] satisfies AdminOperation[];

const archiveApplicationOperations = [
  workspaceWorkflowOperation('application.review'),
  workspaceWorkflowOperation('task.sync'),
] satisfies AdminOperation[];

/**
 * `createFactIntakeFromText()`: creates the intake, creates one candidate per
 * extracted fact, then updates the intake with the extraction result.
 */
const createFactIntakeOperations = [
  workspaceWorkflowOperation('profile.manage'),
] satisfies AdminOperation[];

/**
 * `processRecommendationTask()`: reads and closes/blocks the review task,
 * reads and re-statuses the opportunity, records the decision, lists
 * applications for the non-apply guard, and creates follow-up tasks
 * (research, revise-score). Accepting additionally runs the posting preflight,
 * creates or updates the application and its packet/account tasks, re-saves
 * the decision with the application id, kicks off company research (company
 * update, careers source lookup/create), and plans the accepted opportunity
 * from its evaluation scores.
 */
function recommendationTaskOperations(decision: string): AdminOperation[] {
  return [
    workspaceWorkflowOperation('application.review'),
    workspaceWorkflowOperation('task.sync'),
    ...(decision === 'accept_to_apply'
      ? ([
          workspaceWorkflowOperation('application.prepare'),
        ] satisfies AdminOperation[])
      : []),
  ];
}

/**
 * `acceptOpportunityForApplication()` is the accept-to-apply branch entered
 * from the opportunity itself: it either completes the active review task
 * through `processRecommendationTask()` or records the decision directly, and
 * runs the same preflight, application, research, and planning writes. A
 * closed posting archives the applications and cancels their tasks instead.
 */
const acceptOpportunityOperations =
  recommendationTaskOperations('accept_to_apply');
export interface RelatedAdminRecordLink {
  href: string;
  id: string;
  label: string;
  record: AdminRecord;
  summary: string;
}

export interface RelatedProjectBulletLink {
  body: string;
  href: string;
  id: string;
  label: string;
  metric: string;
  record: AdminRecord;
}

export interface RelatedProjectLink extends RelatedAdminRecordLink {
  achievements: RelatedProjectBulletLink[];
}

export interface RelatedProjectEditorData {
  comboOptions: Record<string, Array<{ label: string; value: string }>>;
  createRecord: AdminRecord;
  referenceOptions: import('$lib/admin/resources').ReferenceOptionsByField;
  resource: AdminResource;
}

export type RelatedProjectBulletEditorData = RelatedProjectEditorData;

/**
 * Membership joins edited from the opportunity detail page (issue #421). Each
 * kind maps to an existing admin resource so the generic create/delete
 * machinery and its validation stay the single source of truth.
 */
export type OpportunityRelationKind = 'places' | 'roles' | 'tags';

export interface OpportunityRelationEditorData {
  comboOptions: Record<string, Array<{ label: string; value: string }>>;
  kind: OpportunityRelationKind;
  label: string;
  records: AdminRecord[];
  referenceOptions: import('$lib/admin/resources').ReferenceOptionsByField;
  resource: AdminResource;
}

export const OPPORTUNITY_RELATION_KINDS: readonly OpportunityRelationKind[] = [
  'tags',
  'roles',
  'places',
];

const opportunityRelationDefinitions: Record<
  OpportunityRelationKind,
  { collection: string; label: string; slug: string }
> = {
  places: {
    collection: 'opportunityplaces',
    label: 'Places',
    slug: 'opportunity-places',
  },
  roles: {
    collection: 'opportunityroles',
    label: 'Roles',
    slug: 'opportunity-roles',
  },
  tags: {
    collection: 'opportunitytags',
    label: 'Tags',
    slug: 'opportunity-tags',
  },
};

export function isOpportunityRelationKind(
  value: string,
): value is OpportunityRelationKind {
  return (OPPORTUNITY_RELATION_KINDS as readonly string[]).includes(value);
}

export type { AdminResourcePageData } from '$lib/admin/resource-shell';

function stringValue(value: FormDataEntryValue | null): string {
  return typeof value === 'string' ? value.trim() : '';
}

function lastStringValue(form: FormData, key: string): string {
  const values = form.getAll(key);
  return stringValue(values.at(-1) ?? null);
}

function stringValues(form: FormData, key: string): string[] {
  return form.getAll(key).map(stringValue).filter(Boolean);
}

export interface OpportunityContextOptions {
  /**
   * Attach the `AgentRun` and `FactIntake` activity trail (issue #452).
   *
   * The list's detail surfaces render it; the triage deck does not read a
   * single field of it, and it is by far the heaviest thing in the payload —
   * an `AgentRun` carries its whole `inputJson`/`outputJson`, so the trail is
   * roughly 20KB per card against about 5KB for everything the card actually
   * shows. Opting out removes two of the five hydration reads and about 80% of
   * the bytes on the deck's first window.
   */
  includeActivity?: boolean;
  /**
   * The request subject established by the session hook. It is never derived
   * from a URL, form, or client-selected profile. When it includes a candidate
   * profile, the opportunity card receives only that workspace's safe
   * assessment projection.
   */
  workspaceSubject?: WorkspaceSubject;
}

/** Candidate discovery never hydrates legacy assessments or activity trails. */
export async function attachOpportunityDiscoveryContext(
  records: AdminRecord[],
  subject: ReturnType<typeof requireCandidateWorkspaceSubject>,
): Promise<AdminRecord[]> {
  const ids = opportunityIdsFrom(records);
  if (!ids.length) return [];
  const companyIds = [
    ...new Set(
      records.flatMap((record) =>
        typeof record.companyId === 'string' && record.companyId
          ? [record.companyId]
          : [],
      ),
    ),
  ];
  const [companies, applications, reviewOverlays] = await Promise.all([
    companyIds.length
      ? listAdminRecords(requireAdminResource('companies'), {
          where: { 'id in': companyIds },
          limit: companyIds.length,
          select: ['id', 'name'],
        })
      : [],
    listPrivateRecords('Application', subject, {
      where: { 'opportunityId in': ids },
      orderBy: 'updated_at DESC',
    }),
    loadCurrentOpportunityReviewOverlays({ opportunityIds: ids, subject }),
  ]);
  const names = new Map(companies.map((company) => [company.id, company.name]));
  const byOpportunity = new Map<string, AdminRecord>();
  for (const application of applications) {
    const record = serializeRecord(application);
    const id = record.opportunityId;
    if (typeof id === 'string' && !byOpportunity.has(id))
      byOpportunity.set(id, record);
  }
  // A posting/profile/source can change between page selection and hydration.
  // Recheck the current gate before returning hydrated rows.
  const matches = await listCurrentDiscoveryMatches(ids, subject);
  return records.flatMap((record) => {
    const match = discoveryMatchForRecord(matches, record);
    if (!match || !record.id) return [];
    const application = byOpportunity.get(record.id);
    return [
      {
        // The list and triage show the signed-in user's review, never the
        // shared row's review columns.
        ...projectOwnOpportunityReview(record, reviewOverlays.get(record.id)),
        discoveryMatchStatus: match.status,
        discoveryMatchScore: match.score,
        discoveryMatchReasons: match.reasons,
        discoveryMatchEvidence: match.evidence,
        companyName: names.get(String(record.companyId)) ?? '',
        reviewOverlay: reviewOverlays.get(record.id) ?? null,
        ...(application
          ? {
              application,
              applicationApplyMethod: application.applyMethod ?? '',
              applicationCoverLetterMode: application.coverLetterMode ?? '',
              applicationDueAt: application.dueAt ?? '',
              applicationId: application.id ?? '',
              applicationInstructions:
                application.applicationInstructions ?? '',
              applicationRequiredAnswers: application.requiredAnswers ?? '',
              applicationResumeMode: application.resumeMode ?? '',
              applicationStatus: application.status ?? '',
            }
          : {}),
      },
    ];
  });
}

/**
 * Database reads one opportunity context load may have open at once. This
 * tracks the hosted default pool of five connections
 * (`DEFAULT_HOSTED_DATABASE_POOL_MAX`) less one, so a single load leaves one
 * free; raise it with the pool. The budget is per load, not per process.
 */
export const OPPORTUNITY_CONTEXT_READ_CAPACITY = 4;

export async function attachOpportunityContext(
  records: AdminRecord[],
  options: OpportunityContextOptions = {},
): Promise<AdminRecord[]> {
  const includeActivity = options.includeActivity !== false;
  const subject = options.workspaceSubject?.profileId
    ? requireCandidateWorkspaceSubject(options.workspaceSubject)
    : null;
  // Only fetch applications for opportunities on this page. A global row cap can
  // silently drop applications and misclassify the planning review filter.
  const opportunityIds = Array.from(
    new Set(
      records
        .map((record) => record.id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  );
  if (opportunityIds.length === 0) return records;

  const companyIds = Array.from(
    new Set(
      records
        .map((record) => record.companyId)
        .filter(
          (companyId): companyId is string =>
            typeof companyId === 'string' && companyId.length > 0,
        ),
    ),
  );

  // The context is thirteen independent reads. Fired together they asked for
  // several times a hosted process's whole connection pool from one page
  // load. They run through one budget instead: each read counts for as many
  // database reads as it can have open at once, and no more than the capacity
  // is in flight.
  const { results: context, timing } = await runBoundedReads(
    {
      applications: {
        weight: 1,
        run: async () =>
          subject
            ? listPrivateRecords('Application', subject, {
                where: { 'opportunityId in': opportunityIds },
                orderBy: 'updated_at DESC',
              })
            : [],
      },
      factIntakes: {
        weight: 1,
        run: async () =>
          includeActivity && subject
            ? listPrivateRecords('FactIntake', subject, {
                where: {
                  targetEntityType: 'Opportunity',
                  'targetEntityId in': opportunityIds,
                },
                orderBy: 'updated_at DESC',
              })
            : [],
      },
      latestScoreByOpportunity: {
        weight: 1,
        run: async () =>
          latestEvaluationScoresByOpportunity(records, subject ?? undefined),
      },
      agentRuns: {
        weight: 1,
        run: async () =>
          includeActivity
            ? subject
              ? listPrivateRecords('AgentRun', subject, {
                  limit: 500,
                  where: { 'opportunityId in': opportunityIds },
                  orderBy: 'updated_at DESC',
                })
              : []
            : [],
      },
      companies: {
        weight: 1,
        run: async () =>
          companyIds.length > 0
            ? getCollection('Company').then((collection) =>
                collection.list({ where: { 'id in': companyIds } }),
              )
            : [],
      },
      reviewOverlays: {
        weight: 1,
        run: async () =>
          subject
            ? loadCurrentOpportunityReviewOverlays({
                opportunityIds,
                subject,
              })
            : Promise.resolve(new Map<string, unknown>()),
      },
      screeningProjections: {
        weight: 1,
        run: async () =>
          subject
            ? loadOpportunityScreeningProjectionPages(records, subject)
            : Promise.resolve(new Map()),
      },
      // Loads the candidate evidence two reads wide.
      partialAssessmentProjections: {
        weight: 2,
        run: async () =>
          subject
            ? loadCurrentPartialOpportunityAssessmentProjections({
                opportunities: records,
                subject,
              })
            : Promise.resolve(new Map()),
      },
      // Each review loads the candidate evidence two reads wide, so half the
      // capacity in reviews fills it.
      resumeFitReviewProjections: {
        weight: OPPORTUNITY_CONTEXT_READ_CAPACITY,
        run: async () =>
          subject
            ? loadCurrentOpportunityResumeFitReviewProjections({
                concurrency: OPPORTUNITY_CONTEXT_READ_CAPACITY / 2,
                opportunities: records,
                subject,
              })
            : Promise.resolve(
                Object.assign(new Map(), {
                  completeReviewStatuses: new Map<
                    string,
                    'current' | 'unknown'
                  >(),
                }),
              ),
      },
      // Candidate evidence two reads wide, beside the preferences.
      assessmentProjections: {
        weight: 3,
        run: async () =>
          subject
            ? loadCurrentOpportunityAssessmentProjections({
                opportunities: records.map((record) => ({
                  id: record.id,
                  sourceContentFingerprint: record.sourceContentFingerprint,
                  sourceContentVersion: record.sourceContentVersion,
                })),
                subject,
              })
            : Promise.resolve(new Map<string, unknown>()),
      },
      // Its own workers, held to the capacity.
      sourceEligibilityProjections: {
        weight: OPPORTUNITY_CONTEXT_READ_CAPACITY,
        run: async () =>
          subject
            ? loadCurrentSourceEligibilityProjections({
                concurrency: OPPORTUNITY_CONTEXT_READ_CAPACITY,
                opportunities: records,
                subject,
              })
            : Promise.resolve(new Map()),
      },
      // Its own batches, held to the capacity.
      videoRequirementsByOpportunity: {
        weight: OPPORTUNITY_CONTEXT_READ_CAPACITY,
        run: async () =>
          loadCurrentOpportunityVideoRequirementsProjections(records, {
            concurrency: OPPORTUNITY_CONTEXT_READ_CAPACITY,
          }),
      },
      // Three identity lookups at once, then its own workers at the capacity.
      questionScreeningProjections: {
        weight: OPPORTUNITY_CONTEXT_READ_CAPACITY,
        run: async () =>
          subject
            ? loadCurrentScreeningQuestionAssessmentProjections({
                concurrency: OPPORTUNITY_CONTEXT_READ_CAPACITY,
                opportunities: records,
                subject,
              })
            : Promise.resolve(
                Object.assign(new Map(), {
                  questionScreeningEnabled: false,
                  blockedReason:
                    'Select an active candidate profile to run screening.',
                  questionScreeningStatuses: new Map(),
                }),
              ),
      },
    },
    OPPORTUNITY_CONTEXT_READ_CAPACITY,
  );
  logOpportunityContextTiming(opportunityIds.length, timing);
  const {
    applications,
    factIntakes,
    latestScoreByOpportunity,
    agentRuns,
    companies,
    assessmentProjections,
    sourceEligibilityProjections,
    partialAssessmentProjections,
    reviewOverlays,
    videoRequirementsByOpportunity,
    screeningProjections,
    resumeFitReviewProjections,
    questionScreeningProjections,
  } = context;

  const companyById = new Map<string, AdminRecord>();
  for (const company of companies) {
    const serialized = serializeRecord(company);
    if (typeof serialized.id === 'string' && serialized.id) {
      companyById.set(serialized.id, serialized);
    }
  }

  const byOpportunity = new Map<string, AdminRecord>();
  for (const application of applications) {
    const serialized = serializeRecord(application);
    const opportunityId =
      typeof serialized.opportunityId === 'string'
        ? serialized.opportunityId
        : '';
    if (opportunityId && !byOpportunity.has(opportunityId)) {
      byOpportunity.set(opportunityId, serialized);
    }
  }

  const factIntakesByOpportunity = new Map<string, AdminRecord[]>();
  for (const factIntake of factIntakes) {
    const serialized = serializeRecord(factIntake);
    const opportunityId =
      typeof serialized.targetEntityId === 'string'
        ? serialized.targetEntityId
        : '';
    if (!opportunityId) continue;
    const items = factIntakesByOpportunity.get(opportunityId) ?? [];
    items.push(serialized);
    factIntakesByOpportunity.set(opportunityId, items);
  }

  const agentRunsByOpportunity = new Map<string, AdminRecord[]>();
  for (const agentRun of agentRuns) {
    const opportunityId =
      typeof agentRun.opportunityId === 'string' ? agentRun.opportunityId : '';
    if (!opportunityId) continue;
    const items = agentRunsByOpportunity.get(opportunityId) ?? [];
    if (items.length < 8) items.push(serializeRecord(agentRun));
    agentRunsByOpportunity.set(opportunityId, items);
  }

  return records.map((record) => {
    const application = record.id ? byOpportunity.get(record.id) : null;
    const factIntakes = record.id
      ? (factIntakesByOpportunity.get(record.id) ?? [])
      : [];
    const latestScore = record.id
      ? latestScoreByOpportunity.get(record.id)
      : null;
    const reason = latestScore
      ? parseOpportunityReasonJson(latestScore.reasonJson)
      : null;
    const agentRuns = record.id
      ? (agentRunsByOpportunity.get(record.id) ?? [])
      : [];
    const company =
      typeof record.companyId === 'string'
        ? companyById.get(record.companyId)
        : null;
    const screening = record.id
      ? screeningProjections.get(record.id)
      : undefined;
    const ownReview = record.id
      ? ((reviewOverlays.get(record.id) as
          | OpportunityReviewOverlay
          | undefined) ?? null)
      : null;
    const relatedRecord = {
      // With a verified subject the review fields are that user's own review.
      // Without one (the edit form) the row is left as stored, so a private
      // review can never be saved back onto the shared row.
      ...(subject ? projectOwnOpportunityReview(record, ownReview) : record),
      // This is an intentionally small, source-current projection. It is
      // absent until a verified candidate profile has one; the UI renders that
      // state as "unknown" and never falls back to another user's assessment.
      assessmentProjection: record.id
        ? (assessmentProjections.get(record.id) ?? null)
        : null,
      // Kept independent from a full assessment: source eligibility cannot
      // imply a candidate fit score, but it is eligible for profile-safe
      // list/triage filters while its GLOBAL receipt is current.
      sourceEligibilityProjection: record.id
        ? (sourceEligibilityProjections.get(record.id) ?? null)
        : null,
      screeningProjection:
        screening &&
        screening.sourceContentFingerprint ===
          record.sourceContentFingerprint &&
        screening.sourceContentVersion === record.sourceContentVersion
          ? screening
          : null,
      videoRequirements:
        (record.id
          ? (videoRequirementsByOpportunity.get(record.id) ?? null)
          : null) ??
        analyzeOpportunityVideoRequirements(
          String(opportunityWithSourceContent(record).descriptionRaw ?? ''),
          {
            sourceContentFingerprint:
              typeof record.sourceContentFingerprint === 'string'
                ? record.sourceContentFingerprint
                : undefined,
            sourceContentVersion:
              Number(record.sourceContentVersion) || undefined,
          },
        ),
      partialAssessmentProjection: record.id
        ? (partialAssessmentProjections.get(record.id) ?? null)
        : null,
      questionScreeningProjection: record.id
        ? (questionScreeningProjections.get(record.id) ?? null)
        : null,
      questionScreeningStatus: record.id
        ? (questionScreeningProjections.questionScreeningStatuses.get(
            record.id,
          ) ?? null)
        : null,
      questionScreeningEnabled:
        questionScreeningProjections.questionScreeningEnabled,
      questionScreeningBlockedReason:
        questionScreeningProjections.blockedReason ?? null,
      resumeFitReviewProjection: record.id
        ? (resumeFitReviewProjections.get(record.id) ?? null)
        : null,
      completeReviewStatus:
        record.id && 'completeReviewStatuses' in resumeFitReviewProjections
          ? (resumeFitReviewProjections.completeReviewStatuses.get(record.id) ??
            null)
          : null,
      reviewOverlay: record.id ? (reviewOverlays.get(record.id) ?? null) : null,
      // Omitted rather than emptied when the activity trail was not read: an
      // empty array would claim this posting has no runs, which is a different
      // statement from "this surface did not ask".
      ...(includeActivity
        ? {
            agentRunCount: agentRuns.length,
            agentRuns,
            factIntakeCount: factIntakes.length,
            factIntakes,
          }
        : {}),
      companyName: typeof company?.name === 'string' ? company.name : '',
      evidenceMatrix: reason?.evidenceMatrix ?? [],
      latestDataQualityWarnings: reason?.dataQualityWarnings ?? [],
      latestEvaluationScore: latestScore ?? null,
      latestEvaluationScoreId: latestScore?.id ?? '',
      latestFitReasons: reason?.fitReasons ?? [],
      latestMissingInfo: reason?.missingInfo ?? [],
      latestRecommendation: latestScore?.recommendation ?? '',
      latestRisks: reason?.risks ?? [],
      latestScore: latestScore?.score ?? null,
      latestScoreSummary: latestScore?.summary ?? '',
    };

    if (!application) return relatedRecord;

    return {
      ...relatedRecord,
      application,
      applicationApplyMethod: application.applyMethod ?? '',
      applicationCoverLetterMode: application.coverLetterMode ?? '',
      applicationDueAt: application.dueAt ?? '',
      applicationId: application.id ?? '',
      applicationInstructions: application.applicationInstructions ?? '',
      applicationRequiredAnswers: application.requiredAnswers ?? '',
      applicationResumeMode: application.resumeMode ?? '',
      applicationStatus: application.status ?? '',
    };
  });
}

function opportunityIdsFrom(records: AdminRecord[]): string[] {
  return Array.from(
    new Set(
      records
        .map((record) => record.id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  );
}

async function latestEvaluationScoresByOpportunity(
  opportunities: AdminRecord[],
  workspaceSubject?: import('./workspace-subject.js').CandidateWorkspaceSubject,
): Promise<Map<string, AdminRecord>> {
  const latestScoreByOpportunity = new Map<string, AdminRecord>();
  const opportunityIds = opportunityIdsFrom(opportunities);
  if (opportunityIds.length === 0) return latestScoreByOpportunity;
  const fingerprints = new Map(
    opportunities.map((opportunity) => [
      opportunity.id,
      typeof opportunity.sourceContentFingerprint === 'string'
        ? opportunity.sourceContentFingerprint
        : '',
    ]),
  );
  const materialFingerprints = new Map(
    opportunities.map((opportunity) => [
      opportunity.id,
      typeof opportunity.scoringMaterialFingerprint === 'string'
        ? opportunity.scoringMaterialFingerprint
        : '',
    ]),
  );

  if (!workspaceSubject) return latestScoreByOpportunity;

  try {
    const scores = await listPrivateRecords(
      'EvaluationScore',
      workspaceSubject,
      {
        orderBy: 'updated_at DESC',
        where: { 'opportunityId in': opportunityIds },
      },
    );
    for (const score of scores) {
      const serialized = serializeRecord(score);
      const opportunityId =
        typeof serialized.opportunityId === 'string'
          ? serialized.opportunityId
          : '';
      const expectedFingerprint = fingerprints.get(opportunityId) ?? '';
      const scoreFingerprint =
        typeof serialized.sourceContentFingerprint === 'string'
          ? serialized.sourceContentFingerprint
          : '';
      if (scoreFingerprint !== expectedFingerprint) {
        continue;
      }
      const humanOwned =
        typeof serialized.createdByProfileId === 'string' &&
        serialized.createdByProfileId.trim().length > 0;
      const materialFingerprint =
        typeof serialized.scoringMaterialFingerprint === 'string'
          ? serialized.scoringMaterialFingerprint
          : '';
      const expectedMaterialFingerprint =
        materialFingerprints.get(opportunityId) ?? '';
      if (
        !humanOwned &&
        (!expectedMaterialFingerprint ||
          materialFingerprint !== expectedMaterialFingerprint)
      ) {
        continue;
      }
      const existing = latestScoreByOpportunity.get(opportunityId);
      const existingFingerprint =
        typeof existing?.sourceContentFingerprint === 'string'
          ? existing.sourceContentFingerprint
          : '';
      const exactCurrentVersion =
        Boolean(expectedFingerprint) &&
        scoreFingerprint === expectedFingerprint;
      const existingIsExactCurrentVersion =
        Boolean(expectedFingerprint) &&
        existingFingerprint === expectedFingerprint;
      if (
        opportunityId &&
        (!existing ||
          (humanOwned && !String(existing.createdByProfileId ?? '').trim()) ||
          (exactCurrentVersion && !existingIsExactCurrentVersion))
      ) {
        latestScoreByOpportunity.set(opportunityId, serialized);
      }
    }
  } catch {
    // Scores are optional context. A missing/invalid score collection should
    // not break the core opportunity list.
  }

  return latestScoreByOpportunity;
}

function taskWhereForFilters(
  owner: string,
  status: string,
): Record<string, unknown> | undefined {
  const where: Record<string, unknown> = {};
  const normalizedOwner = owner.trim();
  const normalizedStatus = status.trim();

  if (normalizedOwner && normalizedOwner !== 'all') {
    where.assigneeRole = normalizedOwner;
  }
  if (normalizedStatus === openWorkTaskStatusFilter) {
    where['status in'] = [...activeTaskStatuses];
  } else if (normalizedStatus && normalizedStatus !== 'all') {
    where.status = normalizedStatus;
  }

  return Object.keys(where).length > 0 ? where : undefined;
}

// Resolve each application's opportunity title + company name (two batched
// hops) so the applications list can show "Senior Engineer · Acme" instead of a
// raw opportunity UUID, plus a clickable link back to the opportunity.
async function attachApplicationContext(
  records: AdminRecord[],
): Promise<AdminRecord[]> {
  const opportunityIds = Array.from(
    new Set(
      records
        .map((record) =>
          typeof record.opportunityId === 'string' ? record.opportunityId : '',
        )
        .filter((id) => id.length > 0),
    ),
  );
  if (opportunityIds.length === 0) return records;

  const opportunities = await (await getCollection('Opportunity')).list({
    where: { 'id in': opportunityIds },
  });
  const opportunityById = new Map<string, AdminRecord>();
  const companyIds = new Set<string>();
  for (const opportunity of opportunities) {
    const serialized = serializeRecord(opportunity);
    const id = typeof serialized.id === 'string' ? serialized.id : '';
    if (!id) continue;
    opportunityById.set(id, serialized);
    if (typeof serialized.companyId === 'string' && serialized.companyId) {
      companyIds.add(serialized.companyId);
    }
  }

  const companyById = new Map<string, AdminRecord>();
  if (companyIds.size > 0) {
    const companies = await (await getCollection('Company')).list({
      where: { 'id in': Array.from(companyIds) },
    });
    for (const company of companies) {
      const serialized = serializeRecord(company);
      const id = typeof serialized.id === 'string' ? serialized.id : '';
      if (id) companyById.set(id, serialized);
    }
  }

  return records.map((record) => {
    const opportunityId =
      typeof record.opportunityId === 'string' ? record.opportunityId : '';
    const opportunity = opportunityId
      ? opportunityById.get(opportunityId)
      : null;
    const companyId =
      opportunity && typeof opportunity.companyId === 'string'
        ? opportunity.companyId
        : '';
    const company = companyId ? companyById.get(companyId) : null;
    return {
      ...record,
      companyName:
        company && typeof company.name === 'string' ? company.name : '',
      opportunityHref: opportunityId
        ? `/admin/opportunities/${encodeURIComponent(opportunityId)}`
        : '',
      opportunityTitle:
        opportunity && typeof opportunity.title === 'string'
          ? opportunity.title
          : '',
    };
  });
}

async function attachExperienceContext(
  records: AdminRecord[],
): Promise<AdminRecord[]> {
  const experienceIds = Array.from(
    new Set(
      records
        .map((record) => record.id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  );
  if (experienceIds.length === 0) return records;

  const projects = await (await getCollection('Project')).list({
    where: { 'experienceId in': experienceIds },
    orderBy: 'sortOrder ASC',
  });
  const projectsByExperience = new Map<string, string[]>();
  for (const project of projects) {
    const serialized = serializeRecord(project);
    const experienceId =
      typeof serialized.experienceId === 'string'
        ? serialized.experienceId
        : '';
    if (!experienceId) continue;
    const name =
      typeof serialized.name === 'string' && serialized.name.trim()
        ? serialized.name.trim()
        : typeof serialized.projectKey === 'string'
          ? serialized.projectKey.trim()
          : '';
    if (!name) continue;
    const names = projectsByExperience.get(experienceId) ?? [];
    names.push(name);
    projectsByExperience.set(experienceId, names);
  }

  return records.map((record) => ({
    ...record,
    projectNames: record.id
      ? (projectsByExperience.get(record.id)?.join(', ') ?? '')
      : '',
  }));
}

function projectLabel(project: AdminRecord): string {
  const name = typeof project.name === 'string' ? project.name.trim() : '';
  if (name) return name;

  const projectKey =
    typeof project.projectKey === 'string' ? project.projectKey.trim() : '';
  return projectKey || 'Untitled project';
}

function projectBulletLabel(achievement: AdminRecord): string {
  const body = projectBulletBody(achievement);
  if (body) return body.length > 96 ? `${body.slice(0, 93)}...` : body;

  const title =
    typeof achievement.title === 'string' ? achievement.title.trim() : '';
  if (title) return title;

  return 'Untitled bullet';
}

function projectBulletBody(achievement: AdminRecord): string {
  return typeof achievement.body === 'string' ? achievement.body.trim() : '';
}

function projectBulletMetric(achievement: AdminRecord): string {
  return typeof achievement.metric === 'string'
    ? achievement.metric.trim()
    : '';
}

async function listProjectAchievementLinks(
  projectIds: string[],
): Promise<Map<string, RelatedProjectBulletLink[]>> {
  const byProject = new Map<string, RelatedProjectBulletLink[]>();
  if (projectIds.length === 0) return byProject;

  const achievements = await (await getCollection('Achievement')).list({
    where: { 'projectId in': projectIds },
    orderBy: 'sortOrder ASC',
  });

  for (const achievement of achievements) {
    const record = serializeRecord(achievement);
    const id = typeof record.id === 'string' ? record.id : '';
    const projectId =
      typeof record.projectId === 'string' ? record.projectId : '';
    if (!id || !projectId) continue;
    const projectAchievements = byProject.get(projectId) ?? [];
    projectAchievements.push({
      body: projectBulletBody(record),
      href: `/admin/achievements/${encodeURIComponent(id)}`,
      id,
      label: projectBulletLabel(record),
      metric: projectBulletMetric(record),
      record,
    });
    byProject.set(projectId, projectAchievements);
  }

  return byProject;
}

async function listExperienceProjectLinks(
  experienceId: string,
): Promise<RelatedProjectLink[]> {
  if (!experienceId) return [];

  const projects = await (await getCollection('Project')).list({
    where: { experienceId },
    orderBy: 'sortOrder ASC',
  });
  const projectRecords = projects
    .map((project) => serializeRecord(project))
    .filter(
      (project): project is AdminRecord => typeof project.id === 'string',
    );
  const achievementsByProject = await listProjectAchievementLinks(
    projectRecords.map((project) => String(project.id)),
  );

  return projectRecords.map((project) => ({
    achievements: achievementsByProject.get(String(project.id)) ?? [],
    href: `/admin/projects/${encodeURIComponent(String(project.id))}`,
    id: String(project.id),
    label: projectLabel(project),
    record: project,
    summary: typeof project.summary === 'string' ? project.summary.trim() : '',
  }));
}

async function requireExperienceProjectRecord(
  experienceId: string,
  projectId: string,
): Promise<AdminRecord> {
  if (!projectId) {
    error(400, 'Missing project id');
  }

  const project = await getAdminRecord(
    requireAdminResource('projects'),
    projectId,
  );
  if (!project) {
    error(404, 'Project not found');
  }

  if (project.experienceId !== experienceId) {
    error(400, 'Project is not associated with this experience item.');
  }

  return project;
}

async function requireExperienceProjectAchievementRecord(
  experienceId: string,
  achievementId: string,
): Promise<AdminRecord> {
  if (!achievementId) {
    error(400, 'Missing bullet id');
  }

  const resource = requireAdminResource('achievements');
  const achievement = await getAdminRecord(resource, achievementId);
  if (!achievement) {
    error(404, 'Project bullet not found');
  }

  const projectId =
    typeof achievement.projectId === 'string' ? achievement.projectId : '';
  await requireExperienceProjectRecord(experienceId, projectId);

  return achievement;
}

function projectIdFromForm(form: FormData): string {
  return stringValue(form.get('projectId'));
}

export function safeAdminReturnTo(value: string | null | undefined): string {
  if (!value) return '';

  let parsed: URL;
  try {
    parsed = new URL(value, 'http://localhost');
  } catch {
    return '';
  }

  if (parsed.origin !== 'http://localhost') return '';
  if (parsed.pathname !== '/admin' && !parsed.pathname.startsWith('/admin/')) {
    return '';
  }

  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

// The detail route fetches full source material independently. The list needs
// only display fields and the posting revision used by the final match fence.
const discoveryListFields = [
  'id',
  'title',
  'sourceContentFingerprint',
  'sourceContentVersion',
  'companyId',
  'locations',
  'locationNotes',
  'postingUrl',
  'canonicalUrl',
  'status',
  'currency',
  'salaryMin',
  'salaryMax',
  'hourlyMin',
  'hourlyMax',
  'workMode',
  'employmentType',
] as const;

export async function loadAdminResourcePageData(
  resourceSlug: string,
  url: URL,
  workspaceSubject?: WorkspaceSubject,
): Promise<AdminResourcePageData> {
  const resource = requireAdminResource(resourceSlug);
  const requestedPage = positiveIntegerSearchParam(url, 'page', 1);
  const reviewFilter =
    resource.slug === 'opportunities'
      ? (url.searchParams.get('review') ?? OPPORTUNITY_DEFAULT_REVIEW_FILTER)
      : 'all';
  const taskOwnerFilter =
    resource.slug === 'tasks'
      ? (url.searchParams.get('owner') ?? 'all')
      : 'all';
  const taskStatusFilter =
    resource.slug === 'tasks'
      ? // With no choice made the Tasks page lists open work only; done and
        // cancelled tasks are one filter choice away (#457).
        url.searchParams.get('status')?.trim() || openWorkTaskStatusFilter
      : 'all';
  if (resource.slug === 'opportunities') {
    const opportunityFilters = filterStateFromSearchParams(url.searchParams);
    const currentQualified = isOpportunityDiscovery(reviewFilter);
    const candidateSkills = currentQualified ? [] : candidateSkillSlugs();
    const shouldLoadFacetOptions = url.searchParams.has('facets');
    const subject = workspaceSubject?.profileId
      ? requireCandidateWorkspaceSubject(workspaceSubject)
      : null;
    const assessmentContext =
      subject && !currentQualified
        ? await loadOpportunityAssessmentQueryContext(subject)
        : null;
    // Fingerprint exactly the query the count and page listing run, so the
    // digest the browser receives describes the rows the operator is shown.
    const opportunityQuery = {
      ...assessmentContext,
      candidateSkills,
      ...(currentQualified ? { currentQualified } : {}),
      filters: opportunityFilters,
      reviewFilter,
      search: (url.searchParams.get('q') ?? '').trim().slice(0, 200),
      ...(subject ? { workspaceSubject: subject } : {}),
    };
    const opportunityQueryFingerprint =
      createOpportunityQueryFingerprint(opportunityQuery);
    const [totalRecords, opportunityFilterOptions] = await Promise.all([
      subject
        ? countOpportunityRecords(
            opportunityQuery as Parameters<typeof countOpportunityRecords>[0],
          )
        : Promise.resolve(0),
      shouldLoadFacetOptions
        ? subject
          ? listOpportunityFilterOptions(
              reviewFilter,
              subject,
              currentQualified,
            )
          : Promise.resolve(EMPTY_OPPORTUNITY_FILTER_OPTIONS)
        : Promise.resolve(EMPTY_OPPORTUNITY_FILTER_OPTIONS),
    ]);
    const matchingProgress =
      subject && currentQualified
        ? await getMatchingDiscoveryProgress(subject, {
            coverage: totalRecords === 0,
          })
        : undefined;
    const pagination = createAdminListPagination(
      totalRecords,
      requestedPage,
      OPPORTUNITY_TABLE_PAGE_SIZE,
    );
    const pageIds = subject
      ? await listOpportunityPageIds({
          ...opportunityQuery,
          limit: pagination.pageSize,
          offset: pagination.offset,
        } as Parameters<typeof listOpportunityPageIds>[0])
      : [];
    const rawRecords =
      pageIds.length > 0
        ? await listAdminRecords(resource, {
            limit: pageIds.length,
            where: { 'id in': pageIds },
            ...(currentQualified ? { select: discoveryListFields } : {}),
          })
        : [];
    const recordById = new Map(
      rawRecords
        .map((record) => [record.id, record] as const)
        .filter(
          (entry): entry is readonly [string, AdminRecord] =>
            typeof entry[0] === 'string',
        ),
    );
    const ordered = pageIds
      .map((id) => recordById.get(id))
      .filter((record): record is AdminRecord => Boolean(record));
    const records =
      subject && currentQualified
        ? await attachOpportunityDiscoveryContext(ordered, subject)
        : await attachOpportunityContext(
            ordered,
            workspaceSubject ? { workspaceSubject } : {},
          );

    return {
      activeReviewFilter: reviewFilter,
      activeTaskOwnerFilter: taskOwnerFilter,
      activeTaskStatusFilter: taskStatusFilter,
      candidateSkills,
      comboOptions: {},
      opportunityFilterOptions,
      matchingProgress,
      opportunityQueryFingerprint,
      pagination: createAdminListPagination(
        totalRecords,
        requestedPage,
        OPPORTUNITY_TABLE_PAGE_SIZE,
        records.length,
      ),
      referenceOptions: {},
      records,
      resource,
    };
  }

  const pageSize = DEFAULT_ADMIN_RECORD_PAGE_SIZE;
  const applicationStatus = url.searchParams.get('status')?.trim();
  const recordWhere =
    resource.slug === 'tasks'
      ? taskWhereForFilters(taskOwnerFilter, taskStatusFilter)
      : resource.slug === 'applications'
        ? {
            status:
              applicationStatus === 'archived'
                ? 'archived'
                : applicationStatuses.filter((status) => status !== 'archived'),
          }
        : undefined;
  // The total and combo options are independent queries; load them
  // concurrently instead of serializing the round-trips.
  const [totalRecords, comboOptions] = await Promise.all([
    countAdminResourceRecords(resource, { where: recordWhere }),
    listComboOptions(resource),
  ]);

  const pagination = createAdminListPagination(
    totalRecords,
    requestedPage,
    pageSize,
  );
  const rawRecords = await listAdminRecords(resource, {
    limit: pagination.pageSize,
    offset: pagination.offset,
    where: recordWhere,
  });
  // A list only labels the references on this page (issue #86): resolving
  // them by id replaces loading every referenced class's newest 1000 rows.
  const referenceOptions = await listPageReferenceOptions(resource, rawRecords);
  const records =
    resource.slug === 'applications'
      ? await attachApplicationContext(rawRecords)
      : resource.slug === 'experience'
        ? await attachExperienceContext(rawRecords)
        : resource.slug === 'tasks'
          ? // Name the job behind each application task (#457).
            await withTaskTitles(rawRecords, workspaceSubject)
          : rawRecords;

  return {
    activeReviewFilter: reviewFilter,
    activeTaskOwnerFilter: taskOwnerFilter,
    activeTaskStatusFilter: taskStatusFilter,
    candidateSkills: [],
    comboOptions,
    opportunityFilterOptions: EMPTY_OPPORTUNITY_FILTER_OPTIONS,
    pagination: createAdminListPagination(
      totalRecords,
      requestedPage,
      pageSize,
      records.length,
    ),
    referenceOptions,
    records,
    resource,
  };
}

// Normalized terms from reviewed resume skills and achievements used to color
// opportunity skill chips as supported/missing. This intentionally includes
// curated achievement titles such as "Hybrid Cloud Infrastructure" so broad
// posting phrases don't require a one-off exact skill slug to turn green.
export function candidateSkillSlugs(): string[] {
  return candidateSkillTermsFromData({
    experience: experienceData,
    skills: skillsData,
  });
}

export async function loadAdminCreatePageData(resourceSlug: string) {
  const resource = requireAdminResource(resourceSlug);
  const [{ comboOptions, referenceOptions }] = await listAdminFormOptions([
    resource,
  ]);
  return {
    comboOptions,
    referenceOptions,
    resource,
  };
}

export async function loadAdminRecordPageData(
  resourceSlug: string,
  recordId: string,
  options: {
    includeOpportunityRelations?: boolean;
    includePrivateMatchingEvidence?: boolean;
    includeRelatedProjects?: boolean;
    returnTo?: string;
    workspaceSubject?: WorkspaceSubject;
  } = {},
) {
  const resource = requireAdminResource(resourceSlug);
  // Picker options only depend on the resource, so load them concurrently
  // with the record: one bounded plan of option reads beside the record read,
  // so a single page load never asks for a whole connection pool. Keep both
  // inside the Promise.all (rather than firing one early and awaiting later)
  // so a rejection from either is always observed — a dangling option promise
  // on the 404/error path would otherwise surface as an unhandled rejection.
  const [[{ comboOptions, referenceOptions }], record] = await Promise.all([
    listAdminFormOptions([resource]),
    getAdminRecord(resource, recordId),
  ]);
  if (!record) {
    error(404, `${resource.singularLabel} not found`);
  }

  const records =
    resource.slug === 'opportunities'
      ? await attachOpportunityContext([record], {
          workspaceSubject: options.workspaceSubject,
        })
      : resource.slug === 'tasks'
        ? await withTaskTitles([record], options.workspaceSubject)
        : [record];

  let company: AdminRecord | null = null;
  let opportunityRelations: OpportunityRelationEditorData[] = [];
  if (resource.slug === 'opportunities') {
    const companyId =
      typeof records[0]?.companyId === 'string' ? records[0].companyId : '';
    const [foundCompany, relations, currentMatches] = await Promise.all([
      companyId
        ? (async () => {
            try {
              const found = await (await getCollection('Company')).get(
                companyId,
              );
              return found ? serializeRecord(found) : null;
            } catch {
              return null;
            }
          })()
        : Promise.resolve(null),
      options.includeOpportunityRelations
        ? listOpportunityRelationEditors(recordId)
        : Promise.resolve([]),
      options.workspaceSubject?.profileId
        ? listCurrentDiscoveryMatches(
            [recordId],
            requireCandidateWorkspaceSubject(options.workspaceSubject),
            options.includePrivateMatchingEvidence
              ? { includePrivateEvidence: true }
              : undefined,
          )
        : undefined,
    ]);
    company = foundCompany;
    opportunityRelations = relations;
    const hydrated = records[0];
    const match =
      hydrated &&
      currentMatches &&
      discoveryMatchForRecord(currentMatches, hydrated);
    if (match) {
      records[0] = {
        ...hydrated,
        discoveryMatchStatus: match.status,
        discoveryMatchScore: match.score,
        discoveryMatchReasons: match.reasons,
        discoveryMatchEvidence: match.evidence,
      };
    }
  }

  let relatedProjectEditor: RelatedProjectEditorData | null = null;
  let relatedProjectBulletEditor: RelatedProjectBulletEditorData | null = null;
  let relatedProjects: RelatedProjectLink[] = [];
  if (resource.slug === 'experience' && options.includeRelatedProjects) {
    const projectResource = requireAdminResource('projects');
    const achievementResource = requireAdminResource('achievements');
    // Both editors' options go through one bounded plan; the reads they
    // share (each references experience and project records) run once.
    const [[projectOptions, achievementOptions], projectLinks] =
      await Promise.all([
        listAdminFormOptions([projectResource, achievementResource]),
        listExperienceProjectLinks(recordId),
      ]);
    relatedProjectEditor = {
      comboOptions: projectOptions.comboOptions,
      createRecord: {
        endPrecision: 'year',
        experienceId: recordId,
        sortOrder: projectLinks.length,
        startPrecision: 'year',
      },
      referenceOptions: projectOptions.referenceOptions,
      resource: projectResource,
    };
    relatedProjectBulletEditor = {
      comboOptions: achievementOptions.comboOptions,
      createRecord: {
        experienceId: recordId,
        sortOrder: 0,
      },
      referenceOptions: achievementOptions.referenceOptions,
      resource: achievementResource,
    };
    relatedProjects = projectLinks;
  }

  return {
    company,
    comboOptions,
    opportunityRelations,
    postingSupport:
      resource.slug === 'opportunities'
        ? opportunityPostingSupport(
            getOpportunityEligibility({
              ...record,
              ...verifiedOpportunityEligibilityProjection(record),
            }),
          )
        : undefined,
    referenceOptions,
    record: records[0],
    relatedProjectBulletEditor,
    relatedProjectEditor,
    relatedProjects,
    resource,
    returnTo: safeAdminReturnTo(options.returnTo),
  };
}

export async function createExperienceProjectAction(
  experienceId: string,
  request: Request,
  user: AdminActor,
) {
  const resource = requireAdminResource('projects');
  const form = await request.formData();
  form.set('experienceId', experienceId);
  return await createAdminRecord(resource, form, user);
}

export async function updateExperienceProjectAction(
  experienceId: string,
  request: Request,
  user: AdminActor,
) {
  const resource = requireAdminResource('projects');
  const form = await request.formData();
  const id = String(form.get('id') ?? '');
  if (!id) {
    error(400, 'Missing project id');
  }

  const current = await getAdminRecord(resource, id);
  if (!current) {
    error(404, 'Project not found');
  }

  if (current.experienceId !== experienceId) {
    error(400, 'Project is not associated with this experience item.');
  }

  form.set('experienceId', experienceId);
  return await updateAdminRecord(resource, form, user);
}

export async function createExperienceProjectBulletAction(
  experienceId: string,
  request: Request,
  user: AdminActor,
) {
  const resource = requireAdminResource('achievements');
  const form = await request.formData();
  const projectId = projectIdFromForm(form);
  await requireExperienceProjectRecord(experienceId, projectId);

  form.set('experienceId', experienceId);
  form.set('projectId', projectId);
  form.set('title', '');
  return await createAdminRecord(resource, form, user);
}

export async function updateExperienceProjectBulletAction(
  experienceId: string,
  request: Request,
  user: AdminActor,
) {
  const resource = requireAdminResource('achievements');
  const form = await request.formData();
  const id = String(form.get('id') ?? '');
  const current = await requireExperienceProjectAchievementRecord(
    experienceId,
    id,
  );
  const projectId =
    typeof current.projectId === 'string' ? current.projectId : '';

  form.set('experienceId', experienceId);
  form.set('projectId', projectId);
  form.set('title', '');
  return await updateAdminRecord(resource, form, user);
}

function opportunityRelationKindFromForm(
  form: FormData,
): OpportunityRelationKind {
  const kind = stringValue(form.get('relation'));
  if (!isOpportunityRelationKind(kind)) {
    error(400, 'Unknown opportunity relation.');
  }
  return kind;
}

async function listOpportunityRelationEditors(
  opportunityId: string,
): Promise<OpportunityRelationEditorData[]> {
  const resources = OPPORTUNITY_RELATION_KINDS.map((kind) =>
    requireAdminResource(opportunityRelationDefinitions[kind].slug),
  );
  // One bounded plan for every relation editor's options, then each kind's
  // records in turn: the editors used to fire three reads per kind at once.
  const options = await listAdminFormOptions(resources);
  const editors: OpportunityRelationEditorData[] = [];
  for (const [index, kind] of OPPORTUNITY_RELATION_KINDS.entries()) {
    const resource = resources[index];
    editors.push({
      ...options[index],
      kind,
      label: opportunityRelationDefinitions[kind].label,
      records: await listAdminRecords(resource, { where: { opportunityId } }),
      resource,
    });
  }
  return editors;
}

export async function createOpportunityRelationAction(
  opportunityId: string,
  request: Request,
  locals: OwnerPrincipalLocals,
) {
  const form = await request.formData();
  const kind = opportunityRelationKindFromForm(form);
  const definition = opportunityRelationDefinitions[kind];
  const resource = requireAdminResource(definition.slug);
  form.set('opportunityId', opportunityId);
  return await runOwnerMutation(
    locals,
    'createOpportunityRelation',
    { action: 'create', collection: definition.collection },
    (user) => createAdminRecord(resource, form, user),
  );
}

export async function deleteOpportunityRelationAction(
  opportunityId: string,
  request: Request,
  locals: OwnerPrincipalLocals,
) {
  const form = await request.formData();
  const kind = opportunityRelationKindFromForm(form);
  const definition = opportunityRelationDefinitions[kind];
  const resource = requireAdminResource(definition.slug);
  // The lookup and the association check run inside the principal run, after
  // both the read and the delete permission are asserted: a caller lacking
  // either gets a uniform 403 and cannot distinguish a missing, associated, or
  // differently associated id, and the read is part of the audited execution.
  return await runOwnerMutation(
    locals,
    'deleteOpportunityRelation',
    [
      { action: 'read', collection: definition.collection },
      { action: 'delete', collection: definition.collection },
    ],
    async () => {
      const id = stringValue(form.get('id'));
      if (!id) {
        error(400, 'Missing relation id');
      }
      const current = await getAdminRecord(resource, id);
      if (!current) {
        error(404, `${resource.singularLabel} not found`);
      }
      if (current.opportunityId !== opportunityId) {
        error(400, 'Relation is not associated with this opportunity.');
      }
      return await deleteAdminRecord(resource, form);
    },
  );
}

export async function createAdminResourceAction(
  resourceSlug: string,
  request: Request,
  user: AdminActor,
) {
  const resource = requireAdminResource(resourceSlug);
  return await createAdminRecord(resource, await request.formData(), user);
}

export async function updateAdminResourceAction(
  resourceSlug: string,
  request: Request,
  user: AdminActor,
) {
  const resource = requireAdminResource(resourceSlug);
  return await updateAdminRecord(resource, await request.formData(), user);
}

/** Archive through the application lifecycle rather than generic CRUD. */
export async function archiveApplicationAction(
  applicationId: string,
  locals: OwnerPrincipalLocals,
) {
  const id = stringValue(applicationId);
  if (!id) error(404, 'Application not found');
  const subject = requireWorkspaceSubject(workspaceSubjectFromLocals(locals));

  return await runOwnerMutation(
    locals,
    'archiveApplication',
    archiveApplicationOperations,
    async () => {
      const application = await getPrivateRecord('Application', id, subject);
      if (!application) error(404, 'Application not found');

      const result = await archiveApplicationForCleanup(application, subject);
      return {
        ...result,
        message:
          result.canceled === 0
            ? 'Application archived. No active tasks required cancellation.'
            : `Application archived and ${result.canceled} active task${result.canceled === 1 ? '' : 's'} canceled.`,
      };
    },
  );
}

// What recording an outcome, a submission or a submission blocker needs.
const recordApplicationOutcomeOperations = [
  workspaceWorkflowOperation('application.review'),
  workspaceWorkflowOperation('task.sync'),
  workspaceWorkflowOperation('audit.record'),
] satisfies AdminOperation[];

/**
 * Record what happened after an application was sent (#461), as the
 * signed-in owner: the workflow rights are asserted inside the principal run
 * before anything is read or written.
 */
export async function recordApplicationOutcomeAction(
  applicationId: string,
  request: Request,
  locals: OwnerPrincipalLocals,
) {
  const id = stringValue(applicationId);
  if (!id) error(404, 'Application not found');
  const subject = requireCandidateWorkspaceSubject(
    workspaceSubjectFromLocals(locals),
  );
  const form = await request.formData();

  return await runOwnerMutation(
    locals,
    'recordApplicationOutcome',
    recordApplicationOutcomeOperations,
    async (user) => {
      const application = await recordApplicationOutcome({
        applicationId: id,
        confirmed: form.get('confirmOutcome') === 'on',
        note: stringValue(form.get('outcomeNote')),
        occurredOn: stringValue(form.get('outcomeDate')),
        outcome: stringValue(form.get('outcome')),
        subject,
        user,
      });
      return {
        outcome: String(application.status ?? ''),
        status: 'outcome_recorded',
      };
    },
  );
}

/**
 * Record a completed submission from the review page, as the signed-in
 * owner, with the same rights check as the page's other workflow actions.
 */
export async function recordApplicationSubmissionAction(
  applicationId: string,
  request: Request,
  locals: OwnerPrincipalLocals,
) {
  const id = stringValue(applicationId);
  if (!id) error(404, 'Application not found');
  const subject = requireCandidateWorkspaceSubject(
    workspaceSubjectFromLocals(locals),
  );
  const form = await request.formData();

  return await runOwnerMutation(
    locals,
    'recordApplicationSubmission',
    recordApplicationOutcomeOperations,
    async () => {
      const application = await getPrivateRecord('Application', id, subject);
      if (!application) error(404, 'Application not found');
      await recordApplicationSubmission({
        applicationId: id,
        evidenceUrl: stringValue(form.get('submissionEvidenceUrl')),
        notes: stringValue(form.get('submissionNotes')),
        submissionMethod: stringValue(form.get('submissionMethod')),
        subject,
        submittedByRole: stringValue(form.get('submittedByRole')),
        taskId: stringValue(form.get('taskId')),
        user: { id: subject.userId },
      });
      return { status: 'submission_recorded' };
    },
  );
}

/** Report what blocks a submission, with the same rights check. */
export async function reportApplicationSubmissionBlockerAction(
  applicationId: string,
  request: Request,
  locals: OwnerPrincipalLocals,
) {
  const id = stringValue(applicationId);
  if (!id) error(404, 'Application not found');
  const subject = requireCandidateWorkspaceSubject(
    workspaceSubjectFromLocals(locals),
  );
  const form = await request.formData();

  return await runOwnerMutation(
    locals,
    'reportApplicationSubmissionBlocker',
    recordApplicationOutcomeOperations,
    async () => {
      const application = await getPrivateRecord('Application', id, subject);
      if (!application) error(404, 'Application not found');
      await recordApplicationSubmissionBlocker({
        applicationId: id,
        blockerOwnerRole: stringValue(form.get('blockerOwnerRole')),
        blockerReason: stringValue(form.get('blockerReason')),
        blockerType: stringValue(form.get('blockerType')),
        notes: stringValue(form.get('blockerNotes')),
        subject,
        taskId: stringValue(form.get('taskId')),
        user: { id: subject.userId },
      });
      return { status: 'submission_blocked' };
    },
  );
}

export async function deleteAdminResourceAction(
  resourceSlug: string,
  request: Request,
) {
  const resource = requireAdminResource(resourceSlug);
  return await deleteAdminRecord(resource, await request.formData());
}

export async function crawlSourceNowAction(
  resourceSlug: string,
  request: Request,
) {
  const resource = requireAdminResource(resourceSlug);
  if (resource.className !== 'Source') {
    return {
      message: 'Crawl jobs can only be queued for sources.',
      status: 'error',
    };
  }

  const form = await request.formData();
  let job: Awaited<ReturnType<typeof enqueueSourceCrawl>>;
  try {
    job = await enqueueSourceCrawl(stringValue(form.get('sourceId')));
  } catch (cause) {
    if (isSourceCrawlEnqueueError(cause)) {
      return {
        message: cause.message.slice(0, 300),
        status: 'error',
      };
    }
    throw cause;
  }
  return {
    jobId: job.id,
    message: 'Crawl queued.',
    status: 'queued',
  };
}

export async function reviewOpportunityAction(
  request: Request,
  locals: OwnerPrincipalLocals,
) {
  const { updateOpportunityReview } = await import('./application-package.js');
  const form = await request.formData();
  const subject = requireCandidateWorkspaceSubject(
    workspaceSubjectFromLocals(locals),
  );
  return await runOwnerMutation(
    locals,
    'reviewOpportunity',
    workspaceWorkflowOperation('application.review'),
    async (user) => {
      const opportunityId = stringValue(form.get('opportunityId'));
      const submitted = {
        humanRating: stringValue(form.get('humanRating')),
        humanReviewNotes: stringValue(form.get('humanReviewNotes')),
        humanReviewStatus: lastStringValue(form, 'humanReviewStatus'),
      };
      const baseline = seededReviewBaseline(form);
      const submittedRating = formRating(submitted.humanRating);
      if (baseline && submittedRating !== undefined && opportunityId) {
        // The record page posts what its form was seeded with. Only what the
        // user changed is applied over their current decision, so an
        // untouched or stale form never replaces it (#436).
        const current = ownReviewValues(
          (
            await loadCurrentOpportunityReviewOverlays({
              opportunityIds: [opportunityId],
              subject,
            })
          ).get(opportunityId),
        );
        const { changed, values } = resolveReviewSubmission({
          baseline,
          current,
          submitted: {
            ...submitted,
            humanRating: submittedRating,
            humanReviewStatus: submitted.humanReviewStatus || 'needs_input',
          },
        });
        if (!changed) {
          return {
            ...current,
            message: 'No change to save.',
            opportunityId,
            unchanged: true,
          };
        }
        return await updateOpportunityReview({
          humanRating: values.humanRating ?? '',
          humanReviewNotes: values.humanReviewNotes,
          humanReviewStatus: values.humanReviewStatus,
          opportunityId,
          subject,
          user,
        });
      }
      return await updateOpportunityReview({
        ...submitted,
        opportunityId,
        subject,
        user,
      });
    },
  );
}

/** A form rating: a number, null for blank, or undefined when not a rating. */
function formRating(value: string): number | null | undefined {
  if (!value) return null;
  const rating = Number(value);
  return Number.isInteger(rating) && rating >= 1 && rating <= 10
    ? rating
    : undefined;
}

/**
 * The review values a form says it was seeded with, or null for a caller that
 * posts none (triage decisions, which always state the review they mean).
 */
function seededReviewBaseline(
  form: FormData,
): OwnOpportunityReviewValues | null {
  if (!form.has('baseHumanReviewStatus')) return null;
  const rating = formRating(stringValue(form.get('baseHumanRating')));
  if (rating === undefined) return null;
  return {
    humanRating: rating,
    humanReviewNotes: stringValue(form.get('baseHumanReviewNotes')),
    humanReviewStatus:
      stringValue(form.get('baseHumanReviewStatus')) || 'needs_input',
  };
}

export async function bulkReviewOpportunitiesAction(
  request: Request,
  locals: OwnerPrincipalLocals,
) {
  const { bulkUpdateOpportunityReviews } = await import(
    './application-package.js'
  );
  const form = await request.formData();
  const subject = requireCandidateWorkspaceSubject(
    workspaceSubjectFromLocals(locals),
  );
  return await runOwnerMutation(
    locals,
    'bulkReviewOpportunities',
    workspaceWorkflowOperation('application.review'),
    (user) =>
      bulkUpdateOpportunityReviews({
        humanRating: stringValue(form.get('humanRating')),
        humanReviewNotes: stringValue(form.get('humanReviewNotes')),
        humanReviewStatus: lastStringValue(form, 'humanReviewStatus'),
        opportunityIds: stringValues(form, 'opportunityId'),
        subject,
        user,
      }),
  );
}

export async function loadOpportunityDetailsAction(request: Request) {
  const form = await request.formData();
  return await loadOpportunityDetails(stringValue(form.get('opportunityId')));
}

export async function processOpportunityWithLlmAction(
  request: Request,
  locals: OwnerPrincipalLocals,
) {
  const form = await request.formData();
  const subject = requireCandidateWorkspaceSubject(
    workspaceSubjectFromLocals(locals),
  );
  let result: Awaited<
    ReturnType<typeof enqueueOpportunityIntelligenceWithStatus>
  >;
  try {
    result = await runOwnerMutation(
      locals,
      'processOpportunityWithLlm',
      workspaceWorkflowOperation('assessment.execute'),
      async () =>
        await withVerifiedWorkspaceSubject(
          subject,
          async () =>
            await enqueueOpportunityIntelligenceWithStatus(
              stringValue(form.get('opportunityId')),
              { modes: 'assessment' },
            ),
        ),
    );
  } catch (cause) {
    if (isOpportunityIntelligenceEnqueueError(cause)) {
      return {
        message: cause.message,
        status: 'error',
      };
    }
    throw cause;
  }
  return {
    jobId: result.job.id,
    message:
      result.stage === 'source_preparation'
        ? 'Source preparation queued. Your private assessment will follow after the posting coverage is verified.'
        : `Private assessment queued as job ${result.job.id}.`,
    sourceDependency: result.sourceDependency,
    stage: result.stage,
    status: 'queued',
  };
}

export async function processOpportunityAction(
  request: Request,
  locals: OwnerPrincipalLocals,
) {
  return await processOpportunityWithLlmAction(request, locals);
}

/**
 * Stage 0 sweep trigger for the opportunities list. The dry run reports the
 * matching count and a sample and writes nothing; archiving is a separate,
 * explicitly confirmed submission.
 */
async function runInactiveOpportunitySweep(
  request: Request,
  locals: OwnerPrincipalLocals,
  dryRun: boolean,
) {
  const form = await request.formData();
  const notSeenDaysValue = stringValue(form.get('notSeenDays'));
  const result = await runOwnerMutation(
    locals,
    dryRun
      ? 'previewInactiveOpportunitySweep'
      : 'applyInactiveOpportunitySweep',
    opportunitySweepOperations,
    (user) =>
      sweepInactiveSourceOpportunities({
        allowSharedOperatorPreview: dryRun,
        dryRun,
        notSeenDays: notSeenDaysValue || undefined,
        user,
      }),
  );
  return {
    applied: result.applied,
    archivedCount: result.archivedCount,
    count: result.count,
    message: result.message,
    notSeenDays: result.filter.notSeenDays,
    reviewTasksClosed: result.reviewTasksClosed,
    sample: result.sample,
    // Rows the apply locked but then refused to archive because they gained a
    // protecting artifact after the preview (#437).
    skippedCount: result.skippedCount,
    status: result.applied ? 'archived' : 'preview',
    sweep: true,
  };
}

export async function previewInactiveOpportunitySweepAction(
  request: Request,
  locals: OwnerPrincipalLocals,
) {
  return await runInactiveOpportunitySweep(request, locals, true);
}

export async function applyInactiveOpportunitySweepAction(
  request: Request,
  locals: OwnerPrincipalLocals,
) {
  return await runInactiveOpportunitySweep(request, locals, false);
}

export async function createDraftApplicationAction(
  request: Request,
  locals: OwnerPrincipalLocals,
) {
  const { createDraftApplicationForOpportunity } = await import(
    './application-package.js'
  );
  const form = await request.formData();
  const subject = requireCandidateWorkspaceSubject(
    workspaceSubjectFromLocals(locals),
  );
  return await runOwnerMutation(
    locals,
    'createDraftApplication',
    createDraftApplicationOperations,
    (user) =>
      createDraftApplicationForOpportunity({
        applicationInstructions: stringValue(
          form.get('applicationInstructions'),
        ),
        applyMethod: stringValue(form.get('applyMethod')),
        coverLetterMode: stringValue(form.get('coverLetterMode')),
        dueAt: stringValue(form.get('dueAt')),
        opportunityId: stringValue(form.get('opportunityId')),
        preflightOverrideReason: stringValue(
          form.get('preflightOverrideReason'),
        ),
        requiredAnswers: stringValue(form.get('requiredAnswers')),
        resumeMode: stringValue(form.get('resumeMode')),
        subject,
        user,
      }),
  );
}

export async function createFactIntakeAction(
  request: Request,
  locals: OwnerPrincipalLocals,
) {
  const form = await request.formData();
  const subject = requireCandidateWorkspaceSubject(
    workspaceSubjectFromLocals(locals),
  );
  return await runOwnerMutation(
    locals,
    'createFactIntake',
    createFactIntakeOperations,
    () =>
      createFactIntakeFromText({
        intakeContext: stringValue(form.get('intakeContext')),
        rawText: stringValue(form.get('rawText')),
        sourceKind: stringValue(form.get('sourceKind')),
        subject,
        targetEntityId: stringValue(form.get('targetEntityId')),
        targetEntityType: stringValue(form.get('targetEntityType')),
      }),
  );
}

export async function syncRecommendationTasksAction(
  resourceSlug: string,
  locals: OwnerPrincipalLocals,
) {
  const resource = requireAdminResource(resourceSlug);
  if (resource.className !== 'Task') {
    return {
      message: 'Recommendation tasks can only be synced from the task board.',
      status: 'error',
    };
  }
  const subject = requireCandidateWorkspaceSubject(
    workspaceSubjectFromLocals(locals),
  );
  return {
    ...(await runOwnerMutation(
      locals,
      'syncRecommendationTasks',
      [workspaceWorkflowOperation('task.sync')],
      async () => await syncRecommendedOpportunityDecisionTasks(subject),
    )),
    status: 'synced',
  };
}

export async function processRecommendationTaskAction(
  request: Request,
  locals: OwnerPrincipalLocals,
) {
  const form = await request.formData();
  const decision = stringValue(form.get('decision'));
  const subject = requireCandidateWorkspaceSubject(
    workspaceSubjectFromLocals(locals),
  );
  return await runOwnerMutation(
    locals,
    'processRecommendationTask',
    recommendationTaskOperations(decision),
    (user) =>
      processRecommendationTask({
        decision,
        preflightOverrideReason: stringValue(
          form.get('preflightOverrideReason'),
        ),
        reason: stringValue(form.get('reason')),
        subject,
        taskId: stringValue(form.get('taskId')),
        user,
      }),
  );
}

export async function acceptOpportunityAction(
  request: Request,
  locals: OwnerPrincipalLocals,
) {
  const form = await request.formData();
  const subject = requireCandidateWorkspaceSubject(
    workspaceSubjectFromLocals(locals),
  );
  return await runOwnerMutation(
    locals,
    'acceptOpportunity',
    acceptOpportunityOperations,
    async (user) => {
      const result = await acceptOpportunityForApplication({
        opportunityId: stringValue(form.get('opportunityId')),
        preflightOverrideReason: stringValue(
          form.get('preflightOverrideReason'),
        ),
        reason: stringValue(form.get('humanReviewNotes')),
        subject,
        user,
      });
      // Either result shape names the application. The page shows the
      // message with a link to it (#436).
      const applicationId = acceptedApplicationId(result);
      return applicationId
        ? { ...result, applicationId, message: 'Application started.' }
        : result;
    },
  );
}

const recordSentApplicationOperations: AdminOperation[] = [
  workspaceWorkflowOperation('application.review'),
  workspaceWorkflowOperation('task.sync'),
  workspaceWorkflowOperation('audit.record'),
  // The same catalog rights the posting import asks for, plus the employer
  // row a posting that cannot be read is given from what was typed.
  { action: 'create', collection: 'opportunities' },
  { action: 'update', collection: 'opportunities' },
  { action: 'create', collection: 'companies' },
];

export interface SentApplicationFormValues {
  employer: string;
  notes: string;
  salary: string;
  sentOn: string;
  title: string;
  url: string;
}

/** The typed fields of the "already sent" form, trimmed and bounded. */
export function sentApplicationFormValues(
  form: FormData,
): SentApplicationFormValues {
  const text = (name: string, max: number) =>
    stringValue(form.get(name)).trim().slice(0, max);
  return {
    employer: text('employer', 200),
    notes: text('notes', 4000),
    salary: text('salary', 200),
    sentOn: text('sentOn', 10),
    title: text('title', 300),
    // One over the limit, so an over-long link is refused, not cut short.
    url: text('url', 2049),
  };
}

const TRACKING_PARAMETERS = new Set([
  'fbclid',
  'gclid',
  'gh_src',
  'lever-source',
  'mc_cid',
  'mc_eid',
  'msclkid',
  'refid',
  'src',
  'trackingid',
  'trk',
]);

/**
 * The same posting is often pasted with a different click identifier each
 * time. Dropping the common ones keeps a second paste on the first record.
 */
function withoutTrackingParameters(value: string): string {
  const url = new URL(value);
  for (const key of [...url.searchParams.keys()]) {
    if (TRACKING_PARAMETERS.has(key.toLowerCase())) {
      url.searchParams.delete(key);
    }
  }
  return url.toString();
}

/**
 * Private notes for a sent application. The title and employer are kept as
 * the owner typed them, because the opportunity row may be shared and keep
 * its own. Pay is kept as typed text: no period is inferred.
 */
export function sentApplicationNotes(
  values: SentApplicationFormValues,
): string {
  return [
    [values.title, values.employer].filter(Boolean).join(' at ')
      ? `Applied for: ${[values.title, values.employer].filter(Boolean).join(' at ')}`
      : '',
    values.salary ? `Pay as stated: ${values.salary}` : '',
    values.notes,
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * "Add one I already sent" (#454): records an application the owner sent on
 * an employer's own site. No model call, no packet and nothing queued.
 */
export async function recordSentApplicationAction(
  request: Request,
  locals: OwnerPrincipalLocals,
) {
  const values = sentApplicationFormValues(await request.formData());
  const subject = requireCandidateWorkspaceSubject(
    workspaceSubjectFromLocals(locals),
  );
  const invalid = (message: string, field: keyof SentApplicationFormValues) =>
    fail(400, { field, message, values });

  let url = '';
  let pastedUrl = '';
  try {
    pastedUrl = detectUrlIntake(values.url).url;
    url = withoutTrackingParameters(pastedUrl);
  } catch (cause) {
    return invalid(
      cause instanceof Error ? cause.message : 'Enter a valid HTTPS URL.',
      'url',
    );
  }
  if (!values.title) return invalid('Enter the job title.', 'title');
  if (!values.employer) return invalid('Enter the employer.', 'employer');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(values.sentOn)) {
    return invalid('Enter the date you sent it.', 'sentOn');
  }
  // Noon UTC keeps the typed calendar day in every time zone.
  const sentAt = new Date(`${values.sentOn}T12:00:00.000Z`);
  if (Number.isNaN(sentAt.getTime())) {
    return invalid('Enter the date you sent it.', 'sentOn');
  }
  if (sentAt.getTime() > Date.now() + 24 * 60 * 60 * 1000) {
    return invalid('The date sent cannot be in the future.', 'sentOn');
  }

  return await runOwnerMutation(
    locals,
    'recordSentApplication',
    recordSentApplicationOperations,
    async (user) => {
      if (!user) error(401, 'Sign in to record an application.');
      const { ensureOpportunityForSentApplication } = await import(
        './job-search-webmcp.js'
      );
      const { opportunityId } = await ensureOpportunityForSentApplication(
        { employer: values.employer, pastedUrl, title: values.title, url },
        user,
      );
      return await recordSentApplication({
        applicationUrl: url,
        notes: sentApplicationNotes(values),
        opportunityId,
        sentAt,
        subject,
        user,
      });
    },
  );
}

function acceptedApplicationId(result: unknown): string {
  if (!result || typeof result !== 'object') return '';
  const record = result as { applicationId?: unknown; task?: unknown };
  if (typeof record.applicationId === 'string' && record.applicationId)
    return record.applicationId;
  const task = record.task as { applicationId?: unknown } | null | undefined;
  return task && typeof task.applicationId === 'string'
    ? task.applicationId
    : '';
}

/**
 * The triage right-swipe: record the `maybe` verdict and queue the deep dive
 * (opportunity intelligence, one posting preflight, a company-research task) in
 * the same request, as the signed-in owner.
 *
 * Triage is a queue for deciding what deserves a deeper look, so there is no
 * apply here: the verdict is always `maybe`, and applying happens from the
 * shortlist or the record page. A failed queue step is reported in `steps`
 * (and `failed`); it never unseats the verdict.
 */
export async function digDeeperOpportunityAction(
  request: Request,
  locals: OwnerPrincipalLocals,
) {
  const form = await request.formData();
  const subject = requireCandidateWorkspaceSubject(
    workspaceSubjectFromLocals(locals),
  );
  const notes = form.get('humanReviewNotes');
  const rating = form.get('humanRating');
  return await runOwnerMutation(
    locals,
    'digDeeperOpportunity',
    opportunityDigDeeperOperations,
    async (user) => {
      const { digDeeperOnOpportunity } = await import(
        './opportunity-deep-dive.js'
      );
      return await digDeeperOnOpportunity({
        // `null` means the form omitted the field; only a present field may
        // overwrite the notes or rating the opportunity already carries.
        humanRating: rating === null ? undefined : stringValue(rating),
        humanReviewNotes: notes === null ? undefined : stringValue(notes),
        opportunityId: stringValue(form.get('opportunityId')),
        subject,
        user,
      });
    },
  );
}

/**
 * Run one bounded live-posting preflight and record its verdict, as the
 * signed-in owner. Same audited writer as the `job_search_verify_posting`
 * tool: it records evidence and never archives, overrides, or submits.
 */
export async function verifyOpportunityPostingAction(
  request: Request,
  locals: OwnerPrincipalLocals,
) {
  const form = await request.formData();
  const opportunityId = stringValue(form.get('opportunityId'));
  return await runOwnerMutation(
    locals,
    'verifyOpportunityPosting',
    postingPreflightOperations,
    async (user) => {
      if (!user?.id) error(403, 'Forbidden');
      const { verifyJobPosting } = await import('./job-search-webmcp.js');
      return await verifyJobPosting({ opportunityId }, user);
    },
  );
}

/** Read the full posting for one compact discovery card, with a fresh match check. */
export async function triageOpportunityAction(
  request: Request,
  workspaceSubject?: WorkspaceSubject,
) {
  const form = await request.formData();
  const opportunityId = stringValue(form.get('opportunityId')).trim();
  if (!opportunityId || opportunityId.length > 200)
    error(400, 'Invalid posting.');
  const subject = requireCandidateWorkspaceSubject(workspaceSubject);
  const [record] = await listAdminRecords(
    requireAdminResource('opportunities'),
    {
      limit: 1,
      where: { id: opportunityId },
    },
  );
  if (!record || record.id !== opportunityId) return { record: null };
  const [current] = await attachOpportunityDiscoveryContext([record], subject);
  if (!current) return { record: null };
  const captured = opportunityWithSourceContent(current);
  return { record: { ...current, descriptionRaw: captured.descriptionRaw } };
}

/**
 * The triage deck's queue read (issue #425).
 *
 * The deck is a modal over this list, not a route of its own, so it has no page
 * load: it posts the list's own filter parameters here and gets one window of
 * the queue back. List context preserves those filters and their ordering;
 * the shared queue adds the undecided constraint without the agent preset.
 */
export async function triageQueueAction(
  request: Request,
  workspaceSubject?: WorkspaceSubject,
) {
  const form = await request.formData();
  const { loadTriageQueue, triageFiltersFromSearchParams, TRIAGE_QUEUE_SIZE } =
    await import('./opportunity-triage.js');
  const params = new URLSearchParams(stringValue(form.get('search')));
  const filters = triageFiltersFromSearchParams(params);
  const limit = Number(stringValue(form.get('limit')));
  const offset = Number(stringValue(form.get('offset')));
  const queue = await loadTriageQueue({
    candidateSkills: candidateSkillSlugs(),
    context: 'list',
    filters,
    limit:
      Number.isFinite(limit) && limit > 0
        ? Math.min(Math.trunc(limit), TRIAGE_QUEUE_SIZE)
        : TRIAGE_QUEUE_SIZE,
    offset: Number.isFinite(offset) ? offset : 0,
    search: params.get('q') ?? undefined,
    workspaceSubject,
  });

  // The preflight verdict is the one decision input the opportunity row does
  // not carry: it lives in the `posting_preflight` audit trail. Read it for the
  // window in hand — bounded by the queue size — so the card can show whether
  // the posting was ever checked before committing to a deeper look.
  const preflights = Object.fromEntries(
    await Promise.all(
      queue.candidates.map(async (record) => {
        const id = typeof record.id === 'string' ? record.id : '';
        return [id, await latestPostingPreflightStatus(id)] as const;
      }),
    ),
  );

  return {
    candidates: queue.candidates,
    offset: queue.offset,
    preflights,
    total: queue.total,
  };
}

export async function researchCompanyAction(
  request: Request,
  locals: OwnerPrincipalLocals,
) {
  const form = await request.formData();
  const companyId = stringValue(form.get('companyId'));
  if (!companyId) {
    return { message: 'No company id provided.', status: 'error' };
  }
  const result = await ensureCompanyResearch({
    companyId,
    createdBy: 'owner',
    reason: stringValue(form.get('reason')),
    subject: requireCandidateWorkspaceSubject(
      workspaceSubjectFromLocals(locals),
    ),
  });
  if (!result.researchTaskId) {
    return { message: 'Company not found.', status: 'error' };
  }
  const sourceNote = result.careersSourceCreated
    ? ' Added the careers page as a source.'
    : result.careersSourceId
      ? ' Careers page already tracked as a source.'
      : ' No careers URL on file yet — research will find and add one.';
  return {
    message: `Company research queued.${sourceNote}`,
    status: 'queued',
  };
}

export async function acceptFactCandidateAction(
  request: Request,
  locals: OwnerPrincipalLocals,
) {
  const form = await request.formData();
  return await acceptFactCandidate({
    candidateId: stringValue(form.get('candidateId')),
    subject: requireCandidateWorkspaceSubject(
      workspaceSubjectFromLocals(locals),
    ),
  });
}
