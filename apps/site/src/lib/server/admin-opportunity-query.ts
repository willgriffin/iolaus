import { createHash } from 'node:crypto';
import { resolveDatabase } from '@happyvertical/smrt-core';
import { getRequestScopedDatabase } from '@happyvertical/smrt-users';
import type {
  DiscoveryEvidenceExplanation,
  DiscoveryEvidenceItem,
} from '$lib/discovery-match';
import {
  DECISION_REVIEW_STATUSES,
  isOpportunityDiscovery,
  OPPORTUNITY_SCREENED_OUT_REVIEW_FILTER,
  type OpportunityFilterOptions,
  type OpportunityFilterState,
  opportunityScreeningReviewMode,
} from '$lib/opportunity-filters';
import { OPPORTUNITY_RECOMMENDATION_RANK_VERSION } from '../objects/OpportunityRecommendationRank.js';
import { currentCitedSupport } from '../opportunity-resume-fit-review-projection.js';
import { getDbConfig } from './db.js';
import {
  currentDiscoveryMatchJoin,
  DISCOVERY_MATCH_STATUS_SQL,
  type DiscoveryMatchStatus,
  MATCHING_REVISION_SQL,
} from './matching-projection-read.js';
import { OPPORTUNITY_ASSESSMENT_VERSION } from './opportunity-assessment.js';
import type { OpportunityPartialAssessmentProjection } from './opportunity-assessment-partial-projection.js';
import {
  OPPORTUNITY_QUESTION_SCREENING_MODEL,
  OPPORTUNITY_QUESTION_SCREENING_OVERFLOW_VERSION,
  OPPORTUNITY_QUESTION_SCREENING_VERSION,
} from './opportunity-question-screening.js';
import type { OpportunityResumeFitReviewProjection } from './opportunity-resume-fit-review-projection.js';
import type { OpportunityScreeningProjection } from './opportunity-screening-projection.js';
import type { SourceEligibilityUiProjection } from './opportunity-source-eligibility-projection.js';
import { loadCurrentScreeningQuestionRecommendationScope } from './screening-question-assessment-service.js';
import type { WorkspaceSubject } from './workspace-subject.js';

/** Hidden from every default listing; selectable through an explicit filter. */
const ARCHIVED_OPPORTUNITY_STATUS = 'archived';
const ELIGIBILITY_FLAG_BY_BUCKET = new Map<string, number>([
  ['eligible', 1],
  ['sponsorship_possible', 2],
  ['location_restriction', 8],
  ['conflicting', 16],
  ['unknown', 32],
]);
const OPPORTUNITY_INDEX_BUILD_LOCK_TIMEOUT = '15s';
const OPPORTUNITY_INDEX_BUILD_STATEMENT_TIMEOUT = '15min';
const OPPORTUNITY_QUERY_INDEXES = [
  {
    // Match the public catalog join while retaining legacy text company IDs.
    name: 'idx_companies_id_text',
    statement: `CREATE INDEX CONCURRENTLY idx_companies_id_text
      ON companies ((CAST(id AS TEXT)))`,
  },
  {
    name: 'idx_evaluation_scores_opportunity_fingerprint_updated',
    statement: `CREATE INDEX CONCURRENTLY idx_evaluation_scores_opportunity_fingerprint_updated
      ON evaluation_scores (
        opportunity_id,
        (COALESCE(source_content_fingerprint, '')),
        updated_at DESC
      ) INCLUDE (score)`,
  },
  {
    name: 'idx_applications_opportunity_updated',
    statement: `CREATE INDEX CONCURRENTLY idx_applications_opportunity_updated
      ON applications (opportunity_id, updated_at DESC)`,
  },
  // A source crawl looks every posting up by each of its identities with a
  // plain equality (`findExistingOpportunity`). Without these the two URL
  // lookups read the whole table once per posting. Hash, not btree: the
  // lookups are equality only, and a btree entry refuses a value longer than
  // about a third of a page, which would fail the write of a long URL.
  {
    name: 'idx_opportunities_canonical_url_hash',
    statement: `CREATE INDEX CONCURRENTLY idx_opportunities_canonical_url_hash
      ON opportunities USING hash (canonical_url)`,
  },
  {
    name: 'idx_opportunities_posting_url_hash',
    statement: `CREATE INDEX CONCURRENTLY idx_opportunities_posting_url_hash
      ON opportunities USING hash (posting_url)`,
  },
  {
    name: 'idx_opportunities_external_id_hash',
    statement: `CREATE INDEX CONCURRENTLY idx_opportunities_external_id_hash
      ON opportunities USING hash (external_id)`,
  },
  // The recovery and failure paths of a crawl select its attempts by crawl
  // alone. The attempt index is partial (it leaves out blank attempt keys), so
  // those statements cannot use it and would read the whole table.
  {
    name: 'idx_source_crawl_items_source_crawl_id',
    statement: `CREATE INDEX CONCURRENTLY idx_source_crawl_items_source_crawl_id
      ON source_crawl_items (source_crawl_id)`,
  },
] as const;

export { OPPORTUNITY_TABLE_PAGE_SIZE } from '$lib/admin/resource-shell';

type SmrtDatabase = Awaited<ReturnType<typeof resolveDatabase>>;
type OpportunityQueryDialect = 'postgres' | 'sqlite';

async function queryDatabase(): Promise<SmrtDatabase> {
  return getRequestScopedDatabase() ?? (await resolveDatabase(getDbConfig()));
}

/**
 * The hosted list runs against PostgreSQL, while the packaged local app runs
 * the same list against SQLite. Keep the dialect choice at this raw-query
 * boundary: collection reads elsewhere stay engine-neutral.
 */
function opportunityQueryDialect(): OpportunityQueryDialect {
  return getDbConfig().type === 'sqlite' ? 'sqlite' : 'postgres';
}

type QueryResult =
  | { rows?: Record<string, unknown>[] }
  | Record<string, unknown>[];

export type OpportunityQuery = {
  candidateSkills: readonly string[];
  /** Discovery uses the normalized matching authority. Deliberate decisions stay reachable. */
  currentQualified?: boolean;
  excludeApplications?: boolean;
  filters: OpportunityFilterState;
  reviewFilter: string;
  search?: string;
  /** Triage keeps currently excluded assessment projections behind other rows. */
  triageRejectDepriority?: boolean;
  /** Current private evidence and preferences that make ranking materialized scalars usable. */
  assessmentCandidateMaterialFingerprint?: string;
  assessmentPreferencesFingerprint?: string;
  /** One request-scoped screening snapshot, supplied by the route when available. */
  questionRecommendationScope?: QuestionRecommendationScope;
  /** Verified request subject for every candidate-owned score, app, and review. */
  workspaceSubject?: WorkspaceSubject;
};

export type QuestionRecommendationScope = {
  questionScreeningEnabled: boolean;
  matchingMaterialFingerprint?: string;
  candidateMaterialFingerprint?: string;
  questionSetFingerprint?: string;
  blockedReason?: string;
};

export type WorkspaceOpportunityQuery = OpportunityQuery & {
  workspaceSubject: WorkspaceSubject & { profileId: string };
};

export type LatestOpportunityRelatedContextRow = {
  applicationId?: string;
  applicationStatus?: string;
  humanRating?: number | null;
  humanReviewNotes?: string;
  humanReviewStatus?: string;
  opportunityId: string;
  recommendation?: string;
  reviewedAt?: Date | string | null;
  reviewedByProfileId?: string;
  reviewedByUserId?: string;
  score?: number | null;
  scoreId?: string;
  scoreSummary?: string;
};

function rowsFromResult(result: QueryResult): Record<string, unknown>[] {
  return Array.isArray(result) ? result : (result.rows ?? []);
}

function pushParam(values: unknown[], value: unknown): string {
  values.push(value);
  return `$${values.length}`;
}

/**
 * The embedded SQLite driver binds numbered placeholders in the order they
 * appear in SQL, while PostgreSQL binds by the numeric suffix. Our list SQL
 * deliberately renders joins before WHERE clauses, so a subject join can
 * contain `$9` before a filter's `$1`. Reorder the arguments once at this
 * boundary without renumbering SQL; each distinct placeholder keeps its
 * intended value on both engines.
 */
function sqliteArgumentsInSqlOrder(
  sql: string,
  values: readonly unknown[],
): unknown[] {
  const indexes = new Set<number>();
  const ordered: unknown[] = [];
  for (const match of sql.matchAll(/\$(\d+)/g)) {
    const index = Number(match[1]);
    if (!Number.isInteger(index) || index < 1 || indexes.has(index)) continue;
    indexes.add(index);
    ordered.push(values[index - 1]);
  }
  return ordered;
}

async function queryOpportunitySql(
  db: SmrtDatabase,
  dialect: OpportunityQueryDialect,
  sql: string,
  values: readonly unknown[],
): Promise<QueryResult> {
  const parameters =
    dialect === 'sqlite' ? sqliteArgumentsInSqlOrder(sql, values) : values;
  return (await db.query(sql, ...parameters)) as QueryResult;
}

function sqlStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter(
      (entry): entry is string => typeof entry === 'string' && entry.length > 0,
    );
  }
  return typeof value === 'string' && value.length > 0
    ? value.split('\u001f').filter(Boolean)
    : [];
}

function safeHumanRating(value: unknown): number | null {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 10
    ? value
    : null;
}

function safeReviewStatus(value: unknown): string | undefined {
  return value === 'apply' ||
    value === 'archived' ||
    value === 'maybe' ||
    value === 'needs_input' ||
    value === 'reject'
    ? value
    : undefined;
}

function hasCandidateWorkspaceSubject(
  subject: WorkspaceSubject | undefined,
): subject is WorkspaceSubject & { profileId: string } {
  return Boolean(subject?.tenantId && subject.userId && subject.profileId);
}

function needsQuestionRecommendationScope(
  filters: OpportunityFilterState,
): boolean {
  return (
    filters.minScore !== null ||
    filters.maxScore !== null ||
    filters.sort === 'best' ||
    filters.sort === 'recommendation' ||
    filters.sort === 'score'
  );
}

// Keep catalog matching on its dedicated path. List, count, and selection
// queries only need the current workspace's screening scope.
async function withQuestionRecommendationScope<T extends OpportunityQuery>(
  query: T,
): Promise<T> {
  if (
    query.questionRecommendationScope ||
    !needsQuestionRecommendationScope(query.filters) ||
    !hasCandidateWorkspaceSubject(query.workspaceSubject)
  )
    return query;
  return {
    ...query,
    questionRecommendationScope:
      await loadCurrentScreeningQuestionRecommendationScope(
        query.workspaceSubject,
      ),
  };
}

function privateSubjectWhereSql(
  alias: string,
  subject: WorkspaceSubject | undefined,
  values: unknown[],
): string {
  if (!hasCandidateWorkspaceSubject(subject)) return 'FALSE';
  const tenantId = pushParam(values, subject.tenantId);
  const ownerUserId = pushParam(values, subject.userId);
  const candidateProfileId = pushParam(values, subject.profileId);
  return `${alias}.tenant_id = ${tenantId}
    AND ${alias}.owner_user_id = ${ownerUserId}
    AND ${alias}.candidate_profile_id = ${candidateProfileId}`;
}

function latestScoreJoinSql(
  dialect: OpportunityQueryDialect,
  workspaceSubject: WorkspaceSubject | undefined,
  values: unknown[],
  alias = 'latest',
): string {
  const currentScore = `COALESCE(es.source_content_fingerprint, '') =
            COALESCE(o.source_content_fingerprint, '')
          AND (
            COALESCE(es.created_by_profile_id, '') <> ''
            OR (
              COALESCE(o.scoring_material_fingerprint, '') <> ''
              AND COALESCE(es.scoring_material_fingerprint, '') =
                COALESCE(o.scoring_material_fingerprint, '')
            )
          )`;
  const scoreOrder = `CASE WHEN COALESCE(es.created_by_profile_id, '') <> '' THEN 0 ELSE 1 END,
        es.updated_at DESC`;
  if (dialect === 'sqlite') {
    // SQLite has no LATERAL join. Its correlated subquery in the join
    // condition expresses the same one-current-score relation without
    // multiplying opportunity rows.
    return `LEFT JOIN evaluation_scores ${alias}
      ON ${alias}.id = (
        SELECT es.id
        FROM evaluation_scores es
        WHERE es.opportunity_id = CAST(o.id AS TEXT)
          AND (${privateSubjectWhereSql('es', workspaceSubject, values)})
          AND ${currentScore}
        ORDER BY ${scoreOrder}
        LIMIT 1
      )`;
  }
  return `LEFT JOIN LATERAL (
    SELECT es.id, es.score, es.recommendation, es.summary
    FROM evaluation_scores es
    WHERE es.opportunity_id = CAST(o.id AS TEXT)
      AND (${privateSubjectWhereSql('es', workspaceSubject, values)})
      AND ${currentScore}
    ORDER BY ${scoreOrder}
    LIMIT 1
  ) ${alias} ON TRUE`;
}

/** Match the persisted recommendation vocabulary without making unknown values rejects. */
export function normalizeOpportunityRecommendation(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function latestApplicationJoinSql(
  dialect: OpportunityQueryDialect,
  workspaceSubject: WorkspaceSubject | undefined,
  values: unknown[],
): string {
  if (dialect === 'sqlite') {
    return `LEFT JOIN applications latest_application
      ON latest_application.id = (
        SELECT a.id
        FROM applications a
        WHERE a.opportunity_id = CAST(o.id AS TEXT)
          AND (${privateSubjectWhereSql('a', workspaceSubject, values)})
        ORDER BY a.updated_at DESC
        LIMIT 1
      )`;
  }
  return `LEFT JOIN LATERAL (
    SELECT a.id, a.status, a.resume_mode, a.cover_letter_mode
    FROM applications a
    WHERE a.opportunity_id = CAST(o.id AS TEXT)
      AND (${privateSubjectWhereSql('a', workspaceSubject, values)})
    ORDER BY a.updated_at DESC
    LIMIT 1
  ) latest_application ON TRUE`;
}

function latestReviewJoinSql(
  dialect: OpportunityQueryDialect,
  workspaceSubject: WorkspaceSubject | undefined,
  values: unknown[],
  catalogWide = false,
): string {
  const subjectWhere = privateSubjectWhereSql('d', workspaceSubject, values);
  if (dialect === 'sqlite') {
    return `LEFT JOIN decisions latest_review
      ON latest_review.id = (
        SELECT d.id
        FROM decisions d
        WHERE d.opportunity_id = CAST(o.id AS TEXT)
          AND (${subjectWhere})
        ORDER BY d.created_at DESC, d.id DESC
        LIMIT 1
      )`;
  }
  const projection = `d.decision,
      d.human_rating,
      d.reason AS human_review_notes,
      d.created_at AS reviewed_at,
      d.decider_profile_id AS reviewed_by_profile_id,
      d.decider_user_id AS reviewed_by_user_id`;
  if (catalogWide) {
    return `LEFT JOIN (
      SELECT DISTINCT ON (d.opportunity_id) d.opportunity_id, ${projection}
      FROM decisions d
      WHERE ${subjectWhere}
      ORDER BY d.opportunity_id, d.created_at DESC NULLS LAST, d.id DESC
    ) latest_review ON latest_review.opportunity_id = CAST(o.id AS TEXT)`;
  }
  return `LEFT JOIN LATERAL (
    SELECT ${projection}
    FROM decisions d
    WHERE d.opportunity_id = CAST(o.id AS TEXT)
      AND (${subjectWhere})
    ORDER BY d.created_at DESC NULLS LAST, d.id DESC
    LIMIT 1
  ) latest_review ON TRUE`;
}

/**
 * Assessment scalars are the only private values allowed to affect paging.
 * A score row is historical evidence for a rendered page, not an ordering
 * authority: preference or candidate-evidence changes make it stale.
 */
function latestAssessmentJoinSql(
  dialect: OpportunityQueryDialect,
  query: OpportunityQuery,
  values: unknown[],
  catalogWide = false,
): string {
  const candidateFingerprint = query.assessmentCandidateMaterialFingerprint;
  const preferencesFingerprint = query.assessmentPreferencesFingerprint;
  const ownedCurrentAssessment =
    candidateFingerprint && preferencesFingerprint
      ? `${privateSubjectWhereSql('oa', query.workspaceSubject, values)}
          AND oa.status = 'current'
          AND oa.contract_version = ${pushParam(values, OPPORTUNITY_ASSESSMENT_VERSION)}
          AND oa.candidate_material_fingerprint = ${pushParam(values, candidateFingerprint)}
          AND oa.preferences_fingerprint = ${pushParam(values, preferencesFingerprint)}`
      : 'FALSE';
  const matchesSource = (alias: string) =>
    `${alias}.opportunity_id = CAST(o.id AS TEXT)
          AND ${alias}.source_content_fingerprint = COALESCE(o.source_content_fingerprint, '')
          AND ${alias}.source_content_version = COALESCE(o.source_content_version, 0)`;
  const currentAssessment =
    candidateFingerprint && preferencesFingerprint
      ? `(${ownedCurrentAssessment}) AND ${matchesSource('oa')}`
      : 'FALSE';
  if (dialect === 'sqlite') {
    return `LEFT JOIN opportunity_assessments latest_assessment
      ON latest_assessment.id = (
        SELECT oa.id
        FROM opportunity_assessments oa
        WHERE ${currentAssessment}
        ORDER BY oa.updated_at DESC, oa.id DESC
        LIMIT 1
      )`;
  }
  const projection = `oa.eligibility_bucket,
      oa.eligibility_priority,
      oa.excluded,
      oa.fit_score,
      oa.match_readiness`;
  if (catalogWide) {
    // Keep one row per exact source revision. Newer stale revisions cannot
    // hide the current assessment, and the outer join still sees live source.
    return `LEFT JOIN (
      SELECT DISTINCT ON (oa.opportunity_id, oa.source_content_fingerprint, oa.source_content_version)
        oa.opportunity_id, oa.source_content_fingerprint, oa.source_content_version, ${projection}
      FROM opportunity_assessments oa
      WHERE ${ownedCurrentAssessment}
      ORDER BY oa.opportunity_id, oa.source_content_fingerprint, oa.source_content_version,
        oa.updated_at DESC NULLS LAST, oa.id DESC
    ) latest_assessment ON ${matchesSource('latest_assessment')}`;
  }
  return `LEFT JOIN LATERAL (
    SELECT ${projection}
    FROM opportunity_assessments oa
    WHERE ${currentAssessment}
    ORDER BY oa.updated_at DESC NULLS LAST, oa.id DESC
    LIMIT 1
  ) latest_assessment ON TRUE`;
}

function normalizedReviewStatusSql(dialect: OpportunityQueryDialect): string {
  const status = `CASE
    WHEN latest_review.decision IS NULL THEN NULL
    WHEN latest_review.decision = 'accept_to_apply' THEN 'apply'
    WHEN latest_review.decision = 'archive' THEN 'archived'
    WHEN latest_review.decision = 'defer' THEN 'maybe'
    WHEN latest_review.decision = 'reject' THEN 'reject'
    ELSE 'needs_input'
  END`;
  return dialect === 'sqlite'
    ? `lower(trim(${status}))`
    : `lower(btrim(${status}))`;
}

function reviewWhereSql(
  reviewFilter: string,
  values: unknown[],
  workspaceSubject: WorkspaceSubject | undefined,
  dialect: OpportunityQueryDialect,
): { needsApplication: boolean; needsReview: boolean; where: string[] } {
  // Branch on the same value the fingerprint hashes: it trims, so `' all '`
  // must select no review filter rather than an equality that matches nothing.
  const review = reviewFilter.trim();
  if (
    !review ||
    review === 'all' ||
    review === OPPORTUNITY_SCREENED_OUT_REVIEW_FILTER
  ) {
    return { needsApplication: false, needsReview: false, where: [] };
  }
  void workspaceSubject;
  const normalized = normalizedReviewStatusSql(dialect);
  if (review === 'missing_application_planning') {
    return {
      needsApplication: true,
      needsReview: true,
      where: [
        `${normalized} = ${pushParam(values, 'apply')}`,
        `(latest_application.id IS NULL
          OR COALESCE(latest_application.resume_mode, '') = ''
          OR COALESCE(latest_application.cover_letter_mode, '') = '')`,
      ],
    };
  }
  if (review === 'unsorted') {
    const placeholders = DECISION_REVIEW_STATUSES.map((status) =>
      pushParam(values, status),
    ).join(', ');
    return {
      needsApplication: false,
      needsReview: true,
      where: [`COALESCE(${normalized}, '') NOT IN (${placeholders})`],
    };
  }
  return {
    needsApplication: false,
    needsReview: true,
    where: [`${normalized} = ${pushParam(values, review.toLowerCase())}`],
  };
}

function rangeOverlapSql({
  lower,
  lowerName,
  upper,
  upperName,
  values,
  includeMissing,
}: {
  lower: number | null;
  lowerName: string;
  upper: number | null;
  upperName: string;
  values: unknown[];
  includeMissing: boolean;
}): string | null {
  if (lower === null && upper === null) return null;

  const max = `COALESCE(o.${upperName}, o.${lowerName})`;
  const min = `COALESCE(o.${lowerName}, o.${upperName})`;
  const predicates: string[] = [];
  if (lower !== null) predicates.push(`${max} >= ${pushParam(values, lower)}`);
  if (upper !== null) predicates.push(`${min} <= ${pushParam(values, upper)}`);

  const overlaps = predicates.join(' AND ');
  if (!includeMissing) return `(${overlaps})`;
  return `(
    (o.${lowerName} IS NULL AND o.${upperName} IS NULL)
    OR (${overlaps})
  )`;
}

function normalizedPhraseSql(
  value: string,
  dialect: OpportunityQueryDialect,
): string {
  if (dialect === 'sqlite') {
    // Match PostgreSQL's [^a-z0-9]+ replacement exactly: each separator run
    // becomes one space, including punctuation at either end of a phrase.
    return `(WITH RECURSIVE phrase_chars(rest, phrase, separator) AS (
      SELECT lower(trim(${value})), '', 0
      UNION ALL
      SELECT substr(rest, 2), phrase || CASE
          WHEN substr(rest, 1, 1) GLOB '[a-z0-9]' THEN substr(rest, 1, 1)
          WHEN separator = 0 THEN ' '
          ELSE ''
        END,
        CASE WHEN substr(rest, 1, 1) GLOB '[a-z0-9]' THEN 0 ELSE 1 END
      FROM phrase_chars WHERE rest <> ''
    ) SELECT phrase FROM phrase_chars WHERE rest = '')`;
  }
  return `regexp_replace(lower(btrim(${value})), '[^a-z0-9]+', ' ', 'g')`;
}

function sqliteSkillValuesSql(value: string, alias: string): string {
  return `(WITH RECURSIVE skill_parts(value, rest) AS (
    SELECT '', replace(replace(COALESCE(${value}, ''), char(10), ','), char(13), ',') || ','
    UNION ALL
    SELECT substr(rest, 1, instr(rest, ',') - 1), substr(rest, instr(rest, ',') + 1)
    FROM skill_parts WHERE rest <> ''
  ) SELECT value FROM skill_parts WHERE value <> '') AS ${alias}`;
}

function requiredSkillValuesSql(dialect: OpportunityQueryDialect): string {
  if (dialect === 'sqlite')
    return sqliteSkillValuesSql('o.required_skills', 'required_skill');
  return `unnest(
    regexp_split_to_array(COALESCE(o.required_skills, ''), E'[,\\n\\r]+')
  ) AS required_skill(value)`;
}

function allSkillValuesSql(dialect: OpportunityQueryDialect): string {
  if (dialect === 'sqlite')
    return sqliteSkillValuesSql(
      "COALESCE(o.required_skills, '') || ',' || COALESCE(o.preferred_skills, '')",
      'opportunity_skill',
    );
  return `unnest(
    regexp_split_to_array(
      concat_ws(',', COALESCE(o.required_skills, ''), COALESCE(o.preferred_skills, '')),
      E'[,\\n\\r]+'
    )
  ) AS opportunity_skill(value)`;
}

const normalizedFactsCurrentSql = `discovery_facts.opportunity_id = current_match.opportunity_id
    AND discovery_facts.source_revision = current_match.source_revision
    AND discovery_facts.source_listing_revision = current_match.source_listing_revision
    AND discovery_facts.vocabulary_revision = current_match.vocabulary_revision
    AND discovery_facts.policy_version = current_match.policy_version`;

function normalizedSkillValuesSql(
  dialect: OpportunityQueryDialect,
  facts: 'discovery_facts.facts_json' | 'scoped.normalized_facts',
): { joins: string; slug: string; label: string } {
  const slug =
    dialect === 'sqlite'
      ? "json_extract(discovery_skill.value, '$.slug')"
      : "(discovery_skill.value ->> 'slug')";
  const joins =
    dialect === 'sqlite'
      ? `CROSS JOIN (SELECT '$.required' AS path UNION ALL SELECT '$.preferred') discovery_section
      JOIN json_each(${facts}, discovery_section.path) discovery_group
      JOIN json_each(discovery_group.value, '$.alternatives') discovery_skill`
      : `CROSS JOIN LATERAL jsonb_array_elements(
          (CAST(${facts} AS jsonb) -> 'required') || (CAST(${facts} AS jsonb) -> 'preferred')
        ) discovery_group
      CROSS JOIN LATERAL jsonb_array_elements(discovery_group.value -> 'alternatives') discovery_skill`;
  return {
    joins: `${joins}
      LEFT JOIN skill_terms discovery_term
        ON discovery_term.skill_slug = ${slug}
        AND discovery_term.status IN ('seed', 'confirmed')`,
    slug,
    label: `COALESCE(NULLIF(discovery_term.label, ''), ${slug})`,
  };
}

/**
 * The one canonical form of a free-text term list.
 *
 * Both the fingerprint and the SQL must derive the matching set from exactly
 * the same values. When only the fingerprint trimmed, two spellings of the
 * same list -- `['react']` and `[' react ']` -- hashed identically but matched
 * differently, so a confirmation minted under one could be spent against the
 * row set of the other.
 */
export function normalizeQueryTerms(values: readonly string[]): string[] {
  return [
    ...new Set(values.map((value) => value.trim()).filter(Boolean)),
  ].sort();
}

function candidateSkillMatchSql(
  candidateTermsSql: string,
  dialect: OpportunityQueryDialect,
): string {
  const requiredPhrase = normalizedPhraseSql('required_skill.value', dialect);
  return `EXISTS (
    SELECT 1
    FROM ${candidateTermsSql}
    WHERE ${requiredPhrase} <> ''
      AND (
        (' ' || ${requiredPhrase} || ' ') LIKE ('% ' || candidate_term.value || ' %')
        OR (' ' || candidate_term.value || ' ') LIKE ('% ' || ${requiredPhrase} || ' %')
      )
  )`;
}

function filterWhereSql({
  candidateSkills,
  dialect,
  filters,
  questionRecommendationScope,
  search,
  values,
  sourceEligibility,
  currentQualified,
}: Pick<
  OpportunityQuery,
  | 'candidateSkills'
  | 'filters'
  | 'search'
  | 'questionRecommendationScope'
  | 'currentQualified'
> & {
  dialect: OpportunityQueryDialect;
  values: unknown[];
  sourceEligibility?: Map<string, CurrentSourceOpportunityEligibility>;
}): {
  needsAssessment: boolean;
  needsRecommendationRank: boolean;
  needsReview: boolean;
  where: string[];
} {
  const where: string[] = [];
  let needsAssessment = false;
  let needsRecommendationRank = false;
  let needsReview = false;

  const searchTerm = search?.trim().slice(0, 200);
  if (searchTerm) {
    // Treat browser search as literal text on both engines. An explicit
    // escape character avoids PostgreSQL/SQLite backslash differences.
    const pattern = pushParam(
      values,
      `%${searchTerm.replace(/[!%_]/g, '!$&')}%`,
    );
    where.push(`(
      lower(o.title) LIKE lower(${pattern}) ESCAPE '!'
      OR lower(o.description_summary) LIKE lower(${pattern}) ESCAPE '!'
      OR lower(o.required_skills) LIKE lower(${pattern}) ESCAPE '!'
      OR lower(o.preferred_skills) LIKE lower(${pattern}) ESCAPE '!'
      OR lower(o.locations) LIKE lower(${pattern}) ESCAPE '!'
      OR lower(o.posting_url) LIKE lower(${pattern}) ESCAPE '!'
      OR EXISTS (
        SELECT 1
        FROM companies search_company
        WHERE CAST(search_company.id AS TEXT) = o.company_id
          AND lower(search_company.name) LIKE lower(${pattern}) ESCAPE '!'
      )
    )`);
  }

  if (filters.status === 'all') {
    // Archived rows are terminal and, since the Stage 0 inactive-source sweep,
    // the bulk of the table. They stay out of every list unless a status
    // filter explicitly asks for them.
    where.push(`o.status <> ${pushParam(values, ARCHIVED_OPPORTUNITY_STATUS)}`);
  } else {
    where.push(`o.status = ${pushParam(values, filters.status)}`);
  }

  const skills = normalizeQueryTerms(filters.skills).map((skill) =>
    skill.toLowerCase(),
  );
  // Gate on the normalized list, not the raw one: `[' ']` must behave as the
  // empty list it fingerprints as, rather than adding an unsatisfiable
  // predicate the fingerprint cannot distinguish.
  if (currentQualified && skills.length > 0) {
    const terms = normalizedSkillValuesSql(
      dialect,
      'discovery_facts.facts_json',
    );
    const match =
      dialect === 'sqlite'
        ? `IN (${skills.map((skill) => pushParam(values, skill)).join(', ')})`
        : `= ANY(${pushParam(values, skills)}::text[])`;
    where.push(`EXISTS (
      SELECT 1 FROM matching_source_facts discovery_facts
      ${terms.joins}
      WHERE ${normalizedFactsCurrentSql}
        AND (lower(${terms.slug}) ${match} OR lower(${terms.label}) ${match})
    )`);
  } else if (skills.length > 0) {
    const skillPredicate =
      dialect === 'sqlite'
        ? `lower(trim(opportunity_skill.value)) IN (${skills.map((skill) => pushParam(values, skill)).join(', ')})`
        : `lower(btrim(opportunity_skill.value)) = ANY(${pushParam(values, skills)}::text[])`;
    where.push(`EXISTS (
      SELECT 1
      FROM ${allSkillValuesSql(dialect)}
      WHERE ${skillPredicate}
    )`);
  }

  if (currentQualified && filters.fit === 'gaps')
    where.push("current_match.status = 'insufficient-evidence'");
  if (currentQualified && filters.fit === 'have')
    where.push("current_match.status = 'qualified'");
  if (!currentQualified && filters.fit !== 'all') {
    const candidates = normalizeQueryTerms(candidateSkills);
    const candidateTermsSql =
      dialect === 'sqlite'
        ? `(${candidates.length ? candidates.map((candidate) => `SELECT ${pushParam(values, candidate)} AS value`).join(' UNION ALL ') : 'SELECT NULL AS value WHERE 0'}) AS candidate_term`
        : `unnest(${pushParam(values, candidates)}::text[]) AS candidate_term(value)`;
    const candidateMatch = candidateSkillMatchSql(candidateTermsSql, dialect);
    const unmatchedRequiredSkill = `EXISTS (
      SELECT 1
      FROM ${requiredSkillValuesSql(dialect)}
      WHERE ${dialect === 'sqlite' ? 'trim' : 'btrim'}(required_skill.value) <> ''
        AND NOT (${candidateMatch})
    )`;
    where.push(
      filters.fit === 'have'
        ? `NOT (${unmatchedRequiredSkill})`
        : unmatchedRequiredSkill,
    );
  }

  const salaryRange = rangeOverlapSql({
    lower: filters.salaryMin,
    lowerName: 'salary_min',
    upper: filters.salaryMax,
    upperName: 'salary_max',
    values,
    includeMissing: filters.includeMissingComp,
  });
  if (salaryRange) where.push(salaryRange);

  const hourlyRange = rangeOverlapSql({
    lower: filters.hourlyMin,
    lowerName: 'hourly_min',
    upper: filters.hourlyMax,
    upperName: 'hourly_max',
    values,
    includeMissing: filters.includeMissingComp,
  });
  if (hourlyRange) where.push(hourlyRange);

  // Bind one UTC clock reading for this query. SQLite normalizes stored ISO
  // timestamps (including offsets) through julianday; PostgreSQL keeps its
  // native timestamp comparison and parameter typing.
  const now = Date.now();
  const timestampSql = (expression: string) =>
    dialect === 'sqlite' ? `julianday(${expression})` : expression;
  if (filters.postedWithinDays !== null) {
    const cutoff = pushParam(
      values,
      new Date(now - filters.postedWithinDays * 86_400_000).toISOString(),
    );
    where.push(
      `${timestampSql('COALESCE(o.posted_at, o.first_seen_at)')} >= ${timestampSql(cutoff)}`,
    );
  }
  if (filters.excludeExpired) {
    const currentTime = pushParam(values, new Date(now).toISOString());
    where.push(
      `(o.expires_at IS NULL OR ${timestampSql('o.expires_at')} >= ${timestampSql(currentTime)})`,
    );
  }
  if (filters.excludeStale) {
    // A posting the board reconciliation stopped seeing is not worth a
    // decision; it stays out of any listing that opts into this filter.
    where.push(`COALESCE(lower(trim(o.freshness)), '') <> 'stale'`);
  }
  if (filters.freshness !== 'all') {
    where.push(`o.freshness = ${pushParam(values, filters.freshness)}`);
  }
  const employmentTypes = normalizeQueryTerms(filters.employmentTypes);
  if (employmentTypes.length > 0) {
    where.push(
      dialect === 'sqlite'
        ? `o.employment_type IN (${employmentTypes.map((value) => pushParam(values, value)).join(', ')})`
        : `o.employment_type = ANY(${pushParam(values, employmentTypes)}::text[])`,
    );
  }
  const workModes = normalizeQueryTerms(filters.workModes);
  if (workModes.length > 0) {
    where.push(
      dialect === 'sqlite'
        ? `o.work_mode IN (${workModes.map((value) => pushParam(values, value)).join(', ')})`
        : `o.work_mode = ANY(${pushParam(values, workModes)}::text[])`,
    );
  }
  const eligibilityBuckets = normalizeQueryTerms(
    filters.eligibilityBuckets,
  ).filter((bucket) => ELIGIBILITY_FLAG_BY_BUCKET.has(bucket));
  if (
    currentQualified &&
    eligibilityBuckets.length > 0 &&
    !eligibilityBuckets.includes('eligible')
  )
    where.push('FALSE');
  if (!currentQualified && eligibilityBuckets.length > 0) {
    const assessmentBuckets = eligibilityBuckets.flatMap((bucket) => {
      switch (bucket) {
        case 'eligible':
          return ['eligible'];
        case 'sponsorship_possible':
          return ['sponsorship_possible'];
        case 'location_restriction':
          return ['location_restriction'];
        case 'conflicting':
          return ['conflicting'];
        case 'unknown':
          return ['unknown'];
        default:
          return [];
      }
    });
    const predicates: string[] = [];
    if (assessmentBuckets.length > 0) {
      needsAssessment = true;
      predicates.push(
        dialect === 'sqlite'
          ? `${sourceEligibilityBucketSql(sourceEligibility ?? new Map(), values)} IN (${assessmentBuckets.map((bucket) => pushParam(values, bucket)).join(', ')})`
          : `${sourceEligibilityBucketSql(sourceEligibility ?? new Map(), values)} = ANY(${pushParam(values, assessmentBuckets)}::text[])`,
      );
    }
    if (predicates.length > 0) where.push(`(${predicates.join(' OR ')})`);
  }
  if (filters.seniority !== 'all') {
    where.push(`o.seniority = ${pushParam(values, filters.seniority)}`);
  }
  if (filters.relocationOnly) where.push(`o.relocation_supported IS TRUE`);
  if (filters.visaOnly) where.push(`o.visa_or_eor_possible IS TRUE`);
  if (filters.founderOnly) where.push(`o.founder_signal IS TRUE`);
  if (filters.greenfieldOnly) where.push(`o.greenfield_signal IS TRUE`);
  if (filters.freshOnly) where.push(`lower(trim(o.freshness)) = 'fresh'`);
  if (filters.minRating !== null) {
    // Ratings live on the private review overlay, never on the global posting.
    needsReview = true;
    where.push(
      `latest_review.human_rating >= ${pushParam(values, filters.minRating)}`,
    );
  }
  if (filters.minScore !== null) {
    if (currentQualified) {
      where.push(
        `current_match.score >= ${pushParam(values, filters.minScore)}`,
      );
    } else if (questionRecommendationScope?.questionScreeningEnabled) {
      needsRecommendationRank = true;
      where.push(
        `rank.recommendation_percent >= ${pushParam(values, filters.minScore)}`,
      );
    } else needsAssessment = true;
    if (
      !currentQualified &&
      !questionRecommendationScope?.questionScreeningEnabled
    )
      where.push(
        `latest_assessment.match_readiness = 'assessable' AND latest_assessment.fit_score >= ${pushParam(values, filters.minScore)}`,
      );
  }
  if (filters.maxScore !== null) {
    if (currentQualified) {
      where.push(
        `current_match.score <= ${pushParam(values, filters.maxScore)}`,
      );
    } else if (questionRecommendationScope?.questionScreeningEnabled) {
      needsRecommendationRank = true;
      where.push(
        `rank.recommendation_percent <= ${pushParam(values, filters.maxScore)}`,
      );
    } else needsAssessment = true;
    if (
      !currentQualified &&
      !questionRecommendationScope?.questionScreeningEnabled
    )
      where.push(
        `latest_assessment.match_readiness = 'assessable' AND latest_assessment.fit_score <= ${pushParam(values, filters.maxScore)}`,
      );
  }

  return { needsAssessment, needsRecommendationRank, needsReview, where };
}

function opportunityStatusRankSql(): string {
  return `CASE o.status
    WHEN 'apply' THEN 1
    WHEN 'applied' THEN 2
    WHEN 'interviewing' THEN 3
    WHEN 'offer' THEN 4
    WHEN 'recommended' THEN 5
    WHEN 'found' THEN 6
    WHEN 'maybe' THEN 7
    WHEN 'needs_input' THEN 8
    WHEN 'archived' THEN 9
    WHEN 'reject' THEN 10
    WHEN 'rejected' THEN 11
    WHEN 'closed' THEN 12
    ELSE 13
  END`;
}

/**
 * Current recommendation values are private and materialized. The live
 * opportunity source remains the final freshness fence, so a changed posting
 * naturally becomes NULL without reading an assessment receipt.
 */
function recommendationRankJoinSql(
  query: OpportunityQuery,
  values: unknown[],
): string | undefined {
  const scope = query.questionRecommendationScope;
  if (!scope?.questionScreeningEnabled) return undefined;
  const subject = query.workspaceSubject;
  const material = scope.candidateMaterialFingerprint;
  const questions = scope.questionSetFingerprint;
  const matchingMaterial = scope.matchingMaterialFingerprint;
  if (
    !hasCandidateWorkspaceSubject(subject) ||
    (!matchingMaterial && (!material || !questions))
  )
    return 'LEFT JOIN opportunity_recommendation_ranks rank ON FALSE';
  const contracts = [
    OPPORTUNITY_QUESTION_SCREENING_VERSION,
    OPPORTUNITY_QUESTION_SCREENING_OVERFLOW_VERSION,
  ].map((version) => pushParam(values, version));
  const assessment = `(rank.candidate_material_fingerprint = ${pushParam(values, material ?? '')}
    AND rank.question_set_fingerprint = ${pushParam(values, questions ?? '')}
    AND rank.contract_version IN (${contracts.join(', ')})
    AND rank.model = ${pushParam(values, OPPORTUNITY_QUESTION_SCREENING_MODEL)}
    AND rank.projection_version = ${pushParam(values, OPPORTUNITY_RECOMMENDATION_RANK_VERSION)})`;
  const matching = matchingMaterial
    ? ` OR (rank.candidate_material_fingerprint = ${pushParam(values, matchingMaterial)}
    AND rank.question_set_fingerprint = 'opportunity-match/v1'
    AND rank.contract_version = 'opportunity-match/v1'
    AND rank.model = 'staged-private/v1'
    AND rank.projection_version = 'opportunity-recommendation-rank/v3'
    AND rank.assessment_id = CAST(o.current_analysis_id AS TEXT)
    AND o.status NOT IN ('closed', 'archived', 'expired')
    AND EXISTS (SELECT 1 FROM sources match_source WHERE match_source.id = o.source_id AND match_source.is_active = TRUE AND match_source.public_listing = TRUE))`
    : '';
  return `LEFT JOIN opportunity_recommendation_ranks rank
    ON rank.tenant_id = ${pushParam(values, subject.tenantId)}
    AND rank.owner_user_id = ${pushParam(values, subject.userId)}
    AND rank.candidate_profile_id = ${pushParam(values, subject.profileId)}
    AND rank.opportunity_id = CAST(o.id AS TEXT)
    AND (${assessment}${matching})
    AND rank.source_content_fingerprint = COALESCE(o.source_content_fingerprint, '')
    AND rank.source_content_version = COALESCE(o.source_content_version, 0)
    AND rank.required_skills_snapshot = COALESCE(o.required_skills, '')
    AND rank.preferred_skills_snapshot = COALESCE(o.preferred_skills, '')`;
}

export type CurrentCitedOpportunitySupport = {
  sourceContentFingerprint: string;
  sourceContentVersion: number;
  projection?: OpportunityPartialAssessmentProjection;
  completeProjection?: OpportunityResumeFitReviewProjection;
  completeReviewStatus?: 'current' | 'unknown';
};

/** Replay only owned saved locators against uncached sources, using one projection batch. */
export async function loadCurrentCitedOpportunitySupport(
  subject: WorkspaceSubject,
): Promise<Map<string, CurrentCitedOpportunitySupport>> {
  if (!hasCandidateWorkspaceSubject(subject)) return new Map();
  const [
    { listPrivateRecords },
    { OPPORTUNITY_ASSESSMENT_PARTIAL_VERSION },
    { loadCurrentPartialOpportunityAssessmentProjections },
    { loadCurrentOpportunityResumeFitReviewProjections },
    { OPPORTUNITY_RESUME_FIT_REVIEW_COMPLETE_VERSION },
    {
      OPPORTUNITY_REVIEW_STRENGTH_VERIFICATION_V1_VERSION,
      OPPORTUNITY_REVIEW_STRENGTH_VERIFICATION_VERSION,
    },
    { getCollection },
  ] = await Promise.all([
    import('./private-workspace.js'),
    import('./opportunity-assessment-partial.js'),
    import('./opportunity-assessment-partial-projection.js'),
    import('./opportunity-resume-fit-review-projection.js'),
    import('./opportunity-resume-fit-review.js'),
    import('./opportunity-review-strength-verification.js'),
    import('./smrt.js'),
  ]);
  const completeVersions = new Set<string>([
    OPPORTUNITY_RESUME_FIT_REVIEW_COMPLETE_VERSION,
    OPPORTUNITY_REVIEW_STRENGTH_VERIFICATION_V1_VERSION,
    OPPORTUNITY_REVIEW_STRENGTH_VERIFICATION_VERSION,
  ]);
  const rows = await listPrivateRecords('OpportunityAssessment', subject, {
    where: {
      'status in': ['partial', 'reviewed_with_unknowns', 'strength_verified'],
      'contractVersion in': [
        OPPORTUNITY_ASSESSMENT_PARTIAL_VERSION,
        ...completeVersions,
      ],
    },
  });
  const ids = [
    ...new Set(
      rows
        .map((row) => row.opportunityId)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  ];
  // A failed current complete replay must suppress older partial and numeric fit fallbacks.
  const completeIds = new Set(
    rows
      .filter((row) => completeVersions.has(row.contractVersion as string))
      .map((row) => row.opportunityId),
  );
  const result = new Map<string, CurrentCitedOpportunitySupport>();
  if (!ids.length) return result;
  const collection = await getCollection('Opportunity');
  const sources = new Map<string, Record<string, unknown>>();
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(4, ids.length) }, async () => {
      while (next < ids.length) {
        const id = ids[next++];
        const native = await collection.get({ id }, { cache: false });
        if (!native) continue;
        const opportunity = native.toJSON() as Record<string, unknown>;
        if (
          opportunity.id !== id ||
          typeof opportunity.sourceContentFingerprint !== 'string' ||
          !opportunity.sourceContentFingerprint ||
          !Number.isSafeInteger(opportunity.sourceContentVersion) ||
          Number(opportunity.sourceContentVersion) < 0
        )
          continue;
        sources.set(id, opportunity);
      }
    }),
  );
  const completeSources = [...sources.values()].filter((row) =>
    completeIds.has(row.id as string),
  );
  const partialSources = [...sources.values()].filter(
    (row) => !completeIds.has(row.id as string),
  );
  const [complete, partial] = await Promise.all([
    completeSources.length
      ? loadCurrentOpportunityResumeFitReviewProjections({
          opportunities: completeSources,
          subject,
        })
      : undefined,
    partialSources.length
      ? loadCurrentPartialOpportunityAssessmentProjections({
          opportunities: partialSources,
          subject,
        })
      : undefined,
  ]);
  for (const [id, source] of sources) {
    const projection = partial?.get(id);
    const completeProjection = complete?.get(id);
    const completeReviewStatus = completeIds.has(id)
      ? (complete?.completeReviewStatuses.get(id) ?? 'unknown')
      : undefined;
    if (projection || completeReviewStatus)
      result.set(id, {
        sourceContentFingerprint: source.sourceContentFingerprint as string,
        sourceContentVersion: Number(source.sourceContentVersion),
        ...(projection ? { projection } : {}),
        ...(completeProjection ? { completeProjection } : {}),
        ...(completeReviewStatus ? { completeReviewStatus } : {}),
      });
  }
  return result;
}

export type CurrentSourceOpportunityEligibility = {
  sourceContentFingerprint: string;
  sourceContentVersion: number;
  projection: SourceEligibilityUiProjection;
};

export type CurrentScreenedOpportunityExclusion = {
  sourceContentFingerprint: string;
  sourceContentVersion: number;
  projection: OpportunityScreeningProjection;
};

/** One uncached profile snapshot per operation, with bounded native receipt replay. */
export async function loadOpportunityScreeningProjectionPages(
  opportunities: Record<string, unknown>[],
  subject: WorkspaceSubject,
): Promise<Map<string, OpportunityScreeningProjection>> {
  const result = new Map<string, OpportunityScreeningProjection>();
  if (!hasCandidateWorkspaceSubject(subject) || !opportunities.length)
    return result;
  const [
    {
      loadCurrentOpportunityScreeningProjections,
      OPPORTUNITY_SCREENING_PROJECTION_PAGE_LIMIT,
    },
    { getCollection },
  ] = await Promise.all([
    import('./opportunity-screening-projection.js'),
    import('./smrt.js'),
  ]);
  let profilePromise: Promise<Record<string, unknown> | null> | undefined;
  const getProfile = async (id: string) => {
    profilePromise ??= (async () => {
      const native = await (await getCollection('CandidateProfile')).get(
        { id },
        { cache: false },
      );
      return (native?.toJSON() as Record<string, unknown> | null) ?? null;
    })();
    return await profilePromise;
  };
  for (
    let start = 0;
    start < opportunities.length;
    start += OPPORTUNITY_SCREENING_PROJECTION_PAGE_LIMIT
  ) {
    const page = opportunities.slice(
      start,
      start + OPPORTUNITY_SCREENING_PROJECTION_PAGE_LIMIT,
    );
    const requested = new Set(page.map((row) => row.id));
    const projections = await loadCurrentOpportunityScreeningProjections(
      { opportunities: page, subject },
      { getProfile },
    );
    for (const [id, projection] of projections)
      if (requested.has(id)) result.set(id, projection);
  }
  return result;
}

/** Receipt selectors nominate IDs only. Only native current replay may hide a row. */
export async function loadCurrentScreenedOpportunityExclusions(
  subject: WorkspaceSubject,
): Promise<Map<string, CurrentScreenedOpportunityExclusion>> {
  const result = new Map<string, CurrentScreenedOpportunityExclusion>();
  if (!hasCandidateWorkspaceSubject(subject)) return result;
  const {
    OPPORTUNITY_SCREENING_RECEIPT_FEATURE,
    OPPORTUNITY_SCREENING_RECEIPT_PROFILE,
  } = await import('./opportunity-screening-projection.js');
  const db = await queryDatabase();
  const dialect = opportunityQueryDialect();
  const values: unknown[] = [
    OPPORTUNITY_SCREENING_RECEIPT_FEATURE,
    OPPORTUNITY_SCREENING_RECEIPT_PROFILE,
  ];
  const selectors = await queryOpportunitySql(
    db,
    dialect,
    `SELECT DISTINCT r.opportunity_id AS id
    FROM opportunity_intelligence_results r JOIN opportunity_intelligence_requests q
      ON q.request_id = r.owner_request_id AND q.idempotency_key = r.idempotency_key
      AND q.opportunity_id = r.opportunity_id AND q.agent_run_id = r.agent_run_id
      AND q.content_fingerprint = r.content_fingerprint AND q.input_fingerprint = r.input_fingerprint
      AND q.feature = r.feature AND q.model = r.model AND q.profile = r.profile
    JOIN opportunities o ON CAST(o.id AS TEXT) = r.opportunity_id
      AND o.source_content_fingerprint = r.content_fingerprint
    WHERE r.feature = $1 AND r.profile = $2
      AND r.status = 'completed' AND q.status = 'succeeded'
      AND q.accounting_basis = 'actual' AND q.actual_total_tokens > 0
      AND (${privateSubjectWhereSql('r', subject, values)})
      AND (${privateSubjectWhereSql('q', subject, values)})
    ORDER BY r.opportunity_id ASC`,
    values,
  );
  const ids = [
    ...new Set(
      rowsFromResult(selectors).flatMap((row) =>
        typeof row.id === 'string' && row.id ? [row.id] : [],
      ),
    ),
  ];
  const projections = await loadOpportunityScreeningProjectionPages(
    ids.map((id) => ({ id })),
    subject,
  );
  for (const [id, projection] of projections) {
    if (
      projection.excludeFromDefaultTriage &&
      projection.status === 'clear_mismatch' &&
      projection.holdReasons.length === 0
    )
      result.set(id, {
        sourceContentFingerprint: projection.sourceContentFingerprint,
        sourceContentVersion: projection.sourceContentVersion,
        projection,
      });
  }
  return result;
}

function screeningWhereSql(
  reviewFilter: string,
  dialect: OpportunityQueryDialect,
  exclusions: Map<string, CurrentScreenedOpportunityExclusion>,
  values: unknown[],
): string | null {
  const mode = opportunityScreeningReviewMode(reviewFilter);
  if (!mode) return null;
  if (!exclusions.size) return mode === 'only' ? 'FALSE' : null;
  const tuples = [...exclusions]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([id, current]) => ({
      id,
      fingerprint: current.sourceContentFingerprint,
      version: current.sourceContentVersion,
    }));
  const payload = pushParam(values, JSON.stringify(tuples));
  const match =
    dialect === 'sqlite'
      ? `EXISTS (SELECT 1 FROM json_each(${payload}) screen
      WHERE CAST(o.id AS TEXT) = json_extract(screen.value, '$.id')
        AND o.source_content_fingerprint = json_extract(screen.value, '$.fingerprint')
        AND o.source_content_version = json_extract(screen.value, '$.version'))`
      : `EXISTS (SELECT 1 FROM jsonb_to_recordset(${payload}::jsonb) AS screen(id text, fingerprint text, version bigint)
      WHERE CAST(o.id AS TEXT) = screen.id
        AND o.source_content_fingerprint = screen.fingerprint
        AND o.source_content_version = screen.version)`;
  return mode === 'only' ? match : `NOT ${match}`;
}

/** Public receipt rows nominate IDs only; native replay and the active profile decide eligibility. */
export async function loadCurrentSourceOpportunityEligibility(
  subject: WorkspaceSubject,
): Promise<Map<string, CurrentSourceOpportunityEligibility>> {
  if (!hasCandidateWorkspaceSubject(subject)) return new Map();
  const [
    { REQUIREMENT_EVIDENCE_ELIGIBILITY_AUDIT_VERSION },
    { loadCurrentSourceEligibilityProjections },
    { getCollection },
  ] = await Promise.all([
    import('./opportunity-requirement-coverage-provider.js'),
    import('./opportunity-source-eligibility-projection.js'),
    import('./smrt.js'),
  ]);
  const db = await queryDatabase();
  const dialect = opportunityQueryDialect();
  const selectors = await queryOpportunitySql(
    db,
    dialect,
    `SELECT DISTINCT r.opportunity_id AS id
    FROM opportunity_intelligence_results r JOIN opportunity_intelligence_requests q
    ON q.request_id = r.owner_request_id AND q.idempotency_key = r.idempotency_key
      AND q.opportunity_id = r.opportunity_id AND q.agent_run_id = r.agent_run_id
      AND q.content_fingerprint = r.content_fingerprint AND q.input_fingerprint = r.input_fingerprint
      AND q.feature = r.feature AND q.model = r.model AND q.profile = r.profile
    WHERE r.feature = $1 AND r.output_schema_version = $2 AND r.profile = $3
      AND r.prompt_version = r.output_schema_version AND r.prepared_payload_version = r.output_schema_version
      AND r.status = 'completed' AND q.status = 'succeeded' AND q.accounting_basis = 'actual'
      AND q.actual_total_tokens > 0
      AND COALESCE(r.tenant_id, '') = '' AND COALESCE(r.owner_user_id, '') = '' AND COALESCE(r.candidate_profile_id, '') = ''
      AND COALESCE(q.tenant_id, '') = '' AND COALESCE(q.owner_user_id, '') = '' AND COALESCE(q.candidate_profile_id, '') = ''
    ORDER BY r.opportunity_id ASC`,
    [
      'opportunity-source-requirement-evidence',
      REQUIREMENT_EVIDENCE_ELIGIBILITY_AUDIT_VERSION,
      'typesafe-opportunity-source-evidence',
    ],
  );
  const ids = [
    ...new Set(
      rowsFromResult(selectors)
        .map((row) => row.id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  ];
  const result = new Map<string, CurrentSourceOpportunityEligibility>();
  if (!ids.length) return result;
  const collection = await getCollection('Opportunity');
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(4, ids.length) }, async () => {
      while (next < ids.length) {
        const id = ids[next++];
        const native = await collection.get({ id }, { cache: false });
        if (!native) continue;
        const opportunity = native.toJSON() as Record<string, unknown>;
        const fingerprint = opportunity.sourceContentFingerprint;
        const version = opportunity.sourceContentVersion;
        if (
          opportunity.id !== id ||
          typeof fingerprint !== 'string' ||
          !fingerprint ||
          !Number.isSafeInteger(version) ||
          Number(version) < 1
        )
          continue;
        const projections = await loadCurrentSourceEligibilityProjections({
          opportunities: [opportunity],
          subject,
        });
        const projection = projections.get(id);
        if (projection)
          result.set(id, {
            sourceContentFingerprint: fingerprint,
            sourceContentVersion: Number(version),
            projection,
          });
      }
    }),
  );
  return result;
}

function sourceEligibilityBucketSql(
  source: Map<string, CurrentSourceOpportunityEligibility>,
  values: unknown[],
): string {
  const fallback = "COALESCE(latest_assessment.eligibility_bucket, 'unknown')";
  if (!source.size) return fallback;
  const branches = [...source]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(
      ([id, current]) => `WHEN o.id = ${pushParam(values, id)}
      AND o.source_content_fingerprint = ${pushParam(values, current.sourceContentFingerprint)}
      AND o.source_content_version = ${pushParam(values, current.sourceContentVersion)}
      THEN ${pushParam(values, current.projection.eligibilityBucket)}`,
    );
  return `CASE ${branches.join('\n')} ELSE ${fallback} END`;
}

function sourceEligibilityPrioritySql(
  source: Map<string, CurrentSourceOpportunityEligibility>,
  values: unknown[],
): string {
  const priorities = {
    eligible: 0,
    sponsorship_possible: 1,
    unknown: 2,
    conflicting: 3,
    location_restriction: 4,
  };
  const branches = [...source]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(
      ([id, current]) => `WHEN o.id = ${pushParam(values, id)}
      AND o.source_content_fingerprint = ${pushParam(values, current.sourceContentFingerprint)}
      AND o.source_content_version = ${pushParam(values, current.sourceContentVersion)}
      THEN ${pushParam(values, priorities[current.projection.eligibilityBucket])}`,
    );
  return `CASE ${branches.join('\n')} ELSE latest_assessment.eligibility_priority END`;
}

function needsSourceEligibility(filters: OpportunityFilterState): boolean {
  return (
    filters.sort === 'eligibility' || filters.eligibilityBuckets.length > 0
  );
}

type CitedSupportTuple = NonNullable<ReturnType<typeof currentCitedSupport>>;

function supportTuple(
  current: CurrentCitedOpportunitySupport,
): CitedSupportTuple | null {
  if (current.completeReviewStatus || current.completeProjection)
    return currentCitedSupport({
      resumeFitReviewProjection: current.completeProjection,
      completeReviewStatus: current.completeReviewStatus,
    });
  const count = current.projection?.supportedCriterionCount;
  return Number.isSafeInteger(count) && Number(count) >= 0
    ? { supportedCriterionCount: Number(count), supportLowerBound: null }
    : null;
}

function currentSupportMetricSql(
  support: Map<string, CurrentCitedOpportunitySupport>,
  values: unknown[],
  metric: (
    current: CurrentCitedOpportunitySupport,
  ) => number | null | undefined,
  bindSource = true,
): string {
  const branches = [...support]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .flatMap(([id, current]) => {
      const value = metric(current);
      if (value == null || !Number.isFinite(value)) return [];
      return [
        `WHEN o.id = ${pushParam(values, id)}
        ${
          bindSource
            ? `AND o.source_content_fingerprint = ${pushParam(values, current.sourceContentFingerprint)}
        AND o.source_content_version = ${pushParam(values, current.sourceContentVersion)}`
            : ''
        }
        THEN CAST(${pushParam(values, value)} AS DOUBLE PRECISION)`,
      ];
    });
  // Typed NULL also remains legal as a standalone PostgreSQL ORDER BY expression.
  return branches.length
    ? `CASE ${branches.join('\n')} ELSE CAST(NULL AS DOUBLE PRECISION) END`
    : 'CAST(NULL AS DOUBLE PRECISION)';
}

function citedSupportSql(
  support: Map<string, CurrentCitedOpportunitySupport>,
  values: unknown[],
  best = false,
): string[] {
  const tuple = (current: CurrentCitedOpportunitySupport) => {
    const value = supportTuple(current);
    return best &&
      (!current.completeReviewStatus || value?.supportLowerBound == null)
      ? null
      : value;
  };
  return (
    [
      'supportedCriterionCount',
      'supportLowerBound',
      'advisoryRelevanceMean',
      'partialSupportedCriterionCount',
      'partialSupportLowerBound',
    ] as const
  ).map((key) =>
    currentSupportMetricSql(
      support,
      values,
      (current) => tuple(current)?.[key],
    ),
  );
}

function orderBySql(
  sort: OpportunityFilterState['sort'],
  direction: OpportunityFilterState['sortDirection'],
  options: {
    dialect: OpportunityQueryDialect;
    triageRejectDepriority?: boolean;
    citedSupport?: string[];
    completeMarker?: string;
    sourceEligibilityPriority?: string;
    questionRank?: {
      enabled: boolean;
      conflicts: string;
      recommendation: string;
      coverage: string;
    };
  },
): string {
  const sqlDirection = direction === 'asc' ? 'ASC' : 'DESC';
  const assessableFit = `CASE WHEN latest_assessment.match_readiness = 'assessable' THEN latest_assessment.fit_score ELSE NULL END`;
  const supportOrder = (direction: string) =>
    (options.citedSupport ?? ['CAST(NULL AS DOUBLE PRECISION)'])
      .map((metric) => `${metric} ${direction} NULLS LAST`)
      .join(', ');
  const questionOrder = (order: string, prioritizeConflicts = true) =>
    `${prioritizeConflicts ? `COALESCE(${options.questionRank?.conflicts ?? 'CAST(NULL AS DOUBLE PRECISION)'}, 0) ASC, ` : ''} ${options.questionRank?.recommendation ?? 'CAST(NULL AS DOUBLE PRECISION)'} ${order} NULLS LAST, ${options.questionRank?.coverage ?? 'CAST(NULL AS DOUBLE PRECISION)'} DESC NULLS LAST, o.updated_at DESC, o.id ASC`;
  switch (sort) {
    case 'recommendation':
      return questionOrder(sqlDirection, false);
    case 'cited_support':
      return `${supportOrder(sqlDirection)}, o.updated_at DESC, o.id ASC`;
    case 'eligibility':
      return `${options.sourceEligibilityPriority ?? 'latest_assessment.eligibility_priority'} ${sqlDirection} NULLS LAST, o.updated_at DESC, o.id ASC`;
    case 'newest':
      return `COALESCE(o.posted_at, o.first_seen_at) ${sqlDirection} NULLS LAST, o.updated_at DESC, o.id ASC`;
    case 'score':
      if (options.questionRank?.enabled)
        return questionOrder(sqlDirection, false);
      return `${
        options.triageRejectDepriority
          ? 'CASE WHEN latest_assessment.excluded THEN 1 ELSE 0 END ASC, '
          : ''
      }${assessableFit} ${sqlDirection} NULLS LAST, o.updated_at DESC, o.id ASC`;
    case 'salary':
      return `COALESCE(o.salary_max, o.salary_min) ${sqlDirection} NULLS LAST, o.updated_at DESC, o.id ASC`;
    case 'rating':
      return `latest_review.human_rating ${sqlDirection} NULLS LAST, o.updated_at DESC, o.id ASC`;
    default:
      if (options.questionRank?.enabled)
        return `${opportunityStatusRankSql()} ASC, ${questionOrder('DESC')}`;
      return `${opportunityStatusRankSql()} ASC, COALESCE(${options.sourceEligibilityPriority ?? 'latest_assessment.eligibility_priority'}, 2) ASC, ${supportOrder('DESC')}, CASE WHEN ${options.completeMarker ?? 'CAST(NULL AS DOUBLE PRECISION)'} IS NULL THEN ${assessableFit} ELSE NULL END DESC NULLS LAST, o.updated_at DESC, o.id ASC`;
  }
}

export function createOpportunityWhereSql(
  query: OpportunityQuery,
  dialect: OpportunityQueryDialect = 'postgres',
  sourceEligibility: Map<
    string,
    CurrentSourceOpportunityEligibility
  > = new Map(),
  screeningExclusions: Map<
    string,
    CurrentScreenedOpportunityExclusion
  > = new Map(),
  catalogWideJoins = false,
): {
  joins: string[];
  values: unknown[];
  whereSql: string;
} {
  const values: unknown[] = [];
  const review = reviewWhereSql(
    query.currentQualified &&
      !['unsorted', 'all'].includes(query.reviewFilter.trim())
      ? 'all'
      : query.reviewFilter,
    values,
    query.workspaceSubject,
    dialect,
  );
  const filters = filterWhereSql({
    candidateSkills: query.candidateSkills,
    currentQualified: query.currentQualified,
    dialect,
    filters: query.filters,
    questionRecommendationScope: query.questionRecommendationScope,
    search: query.search,
    values,
    sourceEligibility,
  });
  const joins: string[] = [];
  if (query.currentQualified) {
    if (hasCandidateWorkspaceSubject(query.workspaceSubject)) {
      joins.push(
        currentDiscoveryMatchJoin(
          query.workspaceSubject,
          (value) => pushParam(values, value),
          'o',
          dialect,
        ),
      );
    } else {
      review.where.push('FALSE');
    }
  }
  if (filters.needsAssessment) {
    joins.push(
      latestAssessmentJoinSql(dialect, query, values, catalogWideJoins),
    );
  }
  if (filters.needsRecommendationRank) {
    const rankJoin = recommendationRankJoinSql(query, values);
    if (rankJoin) joins.push(rankJoin);
  }
  if (query.excludeApplications)
    review.where.push('latest_application.id IS NULL');
  if (review.needsApplication || query.excludeApplications) {
    joins.push(
      latestApplicationJoinSql(dialect, query.workspaceSubject, values),
    );
  }
  if (review.needsReview || filters.needsReview) {
    joins.push(
      latestReviewJoinSql(
        dialect,
        query.workspaceSubject,
        values,
        catalogWideJoins,
      ),
    );
  }
  const screen = query.currentQualified
    ? null
    : screeningWhereSql(
        query.reviewFilter,
        dialect,
        screeningExclusions,
        values,
      );
  const where = [
    ...review.where,
    ...filters.where,
    ...(screen ? [screen] : []),
  ];
  return {
    joins,
    values,
    whereSql: where.length > 0 ? `WHERE ${where.join('\n AND ')}` : '',
  };
}

/**
 * The private list and public catalog joins are on the hot path for every page.
 * SMRT schema migrations own tables and columns; these application indexes are
 * deliberately idempotent supplemental query indexes.
 */
export async function ensureOpportunityListQueryIndexes(
  db?: SmrtDatabase,
  report: (line: string) => void = () => {},
): Promise<void> {
  const database = db ?? (await resolveDatabase(getDbConfig()));
  if (typeof database.acquireSession !== 'function') {
    throw new Error(
      'Opportunity list index creation requires a PostgreSQL pinned session.',
    );
  }

  // Concurrent indexes must run outside a transaction. Pin both the timeouts
  // and DDL to one session so a pooled adapter cannot apply them separately.
  const session = await database.acquireSession();
  try {
    await session.query("SELECT set_config('lock_timeout', $1, false)", [
      OPPORTUNITY_INDEX_BUILD_LOCK_TIMEOUT,
    ]);
    await session.query("SELECT set_config('statement_timeout', $1, false)", [
      OPPORTUNITY_INDEX_BUILD_STATEMENT_TIMEOUT,
    ]);
    for (const index of OPPORTUNITY_QUERY_INDEXES) {
      const existing = await session.query(
        `SELECT i.indisvalid AS "isValid"
        FROM pg_index i
        JOIN pg_class c ON c.oid = i.indexrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relname = $1 AND n.nspname = current_schema()`,
        [index.name],
      );
      const [existingIndex] = rowsFromResult(existing as QueryResult);
      if (existingIndex?.isValid === true) {
        report(`${index.name}: already valid`);
        continue;
      }
      if (existingIndex) {
        // PostgreSQL leaves an invalid catalog entry if a concurrent build is
        // cancelled or fails. Remove it before retrying the definition.
        await session.query(`DROP INDEX CONCURRENTLY IF EXISTS ${index.name}`);
      }
      await session.query(index.statement);
      report(`${index.name}: ${existingIndex ? 'rebuilt' : 'built'}`);
    }
  } finally {
    await session.release();
  }
}

/** One matched row, carrying the revision a guarded write must present. */
export type OpportunityMatchingRow = {
  id: string;
  updatedAt: string;
  matchingRevision?: string;
  matchingStatus?: DiscoveryMatchStatus;
};

/**
 * Canonicalize a query into the exact value the fingerprint hashes.
 *
 * Every field the WHERE clause reads is included, plus the sort, so a
 * selection captured under one ordering cannot be replayed under another.
 * The page offset is deliberately excluded: an "all matching" selection spans
 * every page by definition, so paging must not invalidate it.
 *
 * Array members are sorted and de-duplicated, and the search term is trimmed
 * and case-folded, so two spellings of the same query agree. Keys are emitted
 * in a fixed order because `JSON.stringify` preserves insertion order and a
 * fingerprint that depended on object construction order would be unstable.
 */
function canonicalOpportunityQuery(query: OpportunityQuery): string {
  const filters = query.filters;
  const list = normalizeQueryTerms;
  return JSON.stringify([
    ['candidateSkills', list(query.candidateSkills)],
    ...(query.currentQualified ? [['currentQualified', true]] : []),
    [
      'assessmentCandidateMaterialFingerprint',
      query.assessmentCandidateMaterialFingerprint ?? '',
    ],
    [
      'assessmentPreferencesFingerprint',
      query.assessmentPreferencesFingerprint ?? '',
    ],
    [
      'questionRecommendationScope',
      query.questionRecommendationScope?.questionScreeningEnabled ?? false,
      query.questionRecommendationScope?.candidateMaterialFingerprint ?? '',
      query.questionRecommendationScope?.matchingMaterialFingerprint ?? '',
      query.questionRecommendationScope?.questionSetFingerprint ?? '',
    ],
    ['reviewFilter', query.reviewFilter.trim()],
    ['search', (query.search ?? '').trim().slice(0, 200).toLowerCase()],
    ['status', filters.status],
    ['fit', filters.fit],
    ['skills', list(filters.skills)],
    ['salaryMin', filters.salaryMin],
    ['salaryMax', filters.salaryMax],
    ['hourlyMin', filters.hourlyMin],
    ['hourlyMax', filters.hourlyMax],
    ['includeMissingComp', filters.includeMissingComp],
    ['postedWithinDays', filters.postedWithinDays],
    ['excludeExpired', filters.excludeExpired],
    ['excludeStale', filters.excludeStale],
    ['freshness', filters.freshness],
    ['employmentTypes', list(filters.employmentTypes)],
    ['workModes', list(filters.workModes)],
    ['eligibilityBuckets', list(filters.eligibilityBuckets)],
    ['seniority', filters.seniority],
    ['relocationOnly', filters.relocationOnly],
    ['visaOnly', filters.visaOnly],
    ['founderOnly', filters.founderOnly],
    ['greenfieldOnly', filters.greenfieldOnly],
    ['freshOnly', filters.freshOnly],
    ['minRating', filters.minRating],
    ['minScore', filters.minScore],
    ['maxScore', filters.maxScore],
    ['sort', filters.sort],
    ['sortDirection', filters.sortDirection],
  ]);
}

/**
 * A stable digest of the filter state a listing was rendered under.
 *
 * A bulk action over "all matching rows" never ships browser-supplied ids: the
 * client returns this fingerprint and the server re-resolves the set. If the
 * caller's filters have drifted from the ones the fingerprint was minted
 * under, the digests disagree and the action is refused rather than applied to
 * a set the operator never saw.
 */
export function createOpportunityQueryFingerprint(
  query: OpportunityQuery,
): string {
  return (
    createHash('sha256')
      // Expire selections previewed under the former catalog-matching order.
      .update('opportunity-query/v2\n')
      .update(canonicalOpportunityQuery(query))
      .digest('hex')
  );
}

/**
 * Every opportunity id matching `query`, with its current revision.
 *
 * Ordered by id — not by the listing sort — because the caller needs a set,
 * and a stable order keeps the selection fingerprint reproducible. Pass
 * `limit` one above the permitted maximum so an oversized selection is
 * detectable without counting the whole table twice.
 *
 * `updatedAt` is carried so the apply phase can pin each write to the revision
 * that was resolved here; a row edited in between fails its own guard instead
 * of silently overwriting the newer value.
 */
export async function listOpportunityMatchingIds(
  query: WorkspaceOpportunityQuery,
  { limit }: { limit: number },
): Promise<OpportunityMatchingRow[]> {
  if (!hasCandidateWorkspaceSubject(query.workspaceSubject)) return [];
  if (!query.currentQualified)
    query = await withQuestionRecommendationScope(query);
  const db = await queryDatabase();
  const dialect = opportunityQueryDialect();
  const sourceEligibility =
    !query.currentQualified && query.filters.eligibilityBuckets.length
      ? await loadCurrentSourceOpportunityEligibility(query.workspaceSubject)
      : new Map();
  const screeningExclusions =
    !query.currentQualified &&
    opportunityScreeningReviewMode(query.reviewFilter)
      ? await loadCurrentScreenedOpportunityExclusions(query.workspaceSubject)
      : new Map();
  const built = createOpportunityWhereSql(
    query,
    dialect,
    sourceEligibility,
    screeningExclusions,
  );
  const limitPlaceholder = pushParam(built.values, limit);
  const sql = `SELECT o.id, o.updated_at AS "updatedAt"${query.currentQualified ? `, ${MATCHING_REVISION_SQL} AS "matchingRevision", ${DISCOVERY_MATCH_STATUS_SQL} AS "matchingStatus"` : ''}
    FROM opportunities o
    ${built.joins.join('\n')}
    ${built.whereSql}
    ORDER BY o.id ASC
    LIMIT ${limitPlaceholder}`;
  const result = await queryOpportunitySql(db, dialect, sql, built.values);
  return rowsFromResult(result).flatMap((row) => {
    const id = row.id;
    if (typeof id !== 'string' || id.length === 0) return [];
    const updatedAt = row.updatedAt;
    return [
      {
        id,
        ...(typeof row.matchingRevision === 'string'
          ? { matchingRevision: row.matchingRevision }
          : {}),
        ...(row.matchingStatus === 'qualified' ||
        row.matchingStatus === 'screened-with-gaps'
          ? { matchingStatus: row.matchingStatus }
          : {}),
        updatedAt:
          updatedAt instanceof Date
            ? updatedAt.toISOString()
            : String(updatedAt ?? ''),
      },
    ];
  });
}

/**
 * Current revisions for an explicit set of opportunity ids.
 *
 * Used where the caller already knows exactly which rows it means -- an
 * explicit selection, or the ids a page listing returned -- so the set must
 * not be re-derived from, or bounded by, the filter query. Ids that no longer
 * exist are simply absent, which the caller reports as `not_found` per row.
 */
export async function listOpportunityRevisionsByIds(
  ids: readonly string[],
  workspaceSubject: WorkspaceSubject & { profileId: string },
  reviewFilter?: string,
): Promise<OpportunityMatchingRow[]> {
  if (!hasCandidateWorkspaceSubject(workspaceSubject)) return [];
  const unique = [...new Set(ids.filter(Boolean))];
  if (unique.length === 0) return [];
  const db = await queryDatabase();
  const dialect = opportunityQueryDialect();
  const values: unknown[] = [];
  const idWhere =
    dialect === 'sqlite'
      ? `o.id IN (${unique.map((id) => pushParam(values, id)).join(', ')})`
      : `o.id = ANY(${pushParam(values, unique)})`;
  const joins: string[] = [];
  const predicates = [idWhere];
  const currentQualified =
    reviewFilter !== undefined && isOpportunityDiscovery(reviewFilter);
  if (reviewFilter !== undefined) {
    if (currentQualified) {
      joins.push(
        currentDiscoveryMatchJoin(
          workspaceSubject,
          (value) => pushParam(values, value),
          'o',
          dialect,
        ),
      );
    } else {
      const review = reviewWhereSql(
        reviewFilter,
        values,
        workspaceSubject,
        dialect,
      );
      predicates.push(...review.where);
      if (review.needsReview)
        joins.push(latestReviewJoinSql(dialect, workspaceSubject, values));
      if (review.needsApplication)
        joins.push(latestApplicationJoinSql(dialect, workspaceSubject, values));
    }
  }
  const result = await queryOpportunitySql(
    db,
    dialect,
    `SELECT o.id, o.updated_at AS "updatedAt"${currentQualified ? `, ${MATCHING_REVISION_SQL} AS "matchingRevision", ${DISCOVERY_MATCH_STATUS_SQL} AS "matchingStatus"` : ''}
    FROM opportunities o
    ${joins.join('\n')}
    WHERE ${predicates.join(' AND ')}`,
    values,
  );
  return rowsFromResult(result).flatMap((row) => {
    const id = row.id;
    if (typeof id !== 'string' || id.length === 0) return [];
    const updatedAt = row.updatedAt;
    return [
      {
        id,
        ...(typeof row.matchingRevision === 'string'
          ? { matchingRevision: row.matchingRevision }
          : {}),
        ...(row.matchingStatus === 'qualified' ||
        row.matchingStatus === 'screened-with-gaps'
          ? { matchingStatus: row.matchingStatus }
          : {}),
        updatedAt:
          updatedAt instanceof Date
            ? updatedAt.toISOString()
            : String(updatedAt ?? ''),
      },
    ];
  });
}

export type DiscoveryMatch = {
  status: DiscoveryMatchStatus;
  score: number;
  reasons: string[];
  evidence: DiscoveryEvidenceExplanation;
  sourceFingerprint: string;
  sourceVersion: number;
};

function readMatchingJson(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

function matchingObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function matchingEvidenceLocator(value: unknown): string | undefined {
  const citation = matchingObject(value);
  if (!citation) return;
  const { field, id, start, end, evidenceDigest } = citation;
  if (
    field === 'evidence' &&
    typeof id === 'string' &&
    id &&
    typeof start === 'number' &&
    typeof end === 'number' &&
    Number.isSafeInteger(start) &&
    Number.isSafeInteger(end) &&
    start >= 0 &&
    end > start &&
    (evidenceDigest === undefined || typeof evidenceDigest === 'string')
  ) {
    return JSON.stringify([id, start, end, evidenceDigest]);
  }
}

function matchingEvidenceExcerpts(facts: unknown): Map<string, string> {
  const candidate = matchingObject(readMatchingJson(facts));
  const excerpts = new Map<string, string>();
  const evidence = Array.isArray(candidate?.evidence) ? candidate.evidence : [];
  const issues = Array.isArray(candidate?.coverageIssues)
    ? candidate.coverageIssues
    : [];
  for (const proof of [...evidence, ...issues]) {
    const citation = matchingObject(matchingObject(proof)?.citation);
    const key = matchingEvidenceLocator(citation);
    const text = citation?.text;
    if (
      key &&
      typeof text === 'string' &&
      text.trim() &&
      typeof citation?.start === 'number' &&
      typeof citation?.end === 'number' &&
      text.length === citation.end - citation.start
    ) {
      // A locator with conflicting texts cannot be resolved reliably.
      if (excerpts.has(key) && excerpts.get(key) !== text)
        excerpts.set(key, '');
      else excerpts.set(key, text);
    }
  }
  return excerpts;
}

function matchingSourceLocator(value: unknown): string | undefined {
  const citation = matchingObject(value);
  const { field, start, end } = citation ?? {};
  if (
    field === 'description' &&
    typeof start === 'number' &&
    typeof end === 'number' &&
    Number.isSafeInteger(start) &&
    Number.isSafeInteger(end) &&
    start >= 0 &&
    end > start
  )
    return JSON.stringify([field, start, end]);
}

function matchingSourceGaps(
  source: Record<string, unknown> | undefined,
): unknown[] {
  const gaps = Array.isArray(source?.sourceCapabilityGaps)
    ? [...source.sourceCapabilityGaps]
    : [];
  for (const group of Array.isArray(source?.required) ? source.required : []) {
    const alternatives = matchingObject(group)?.alternatives;
    if (Array.isArray(alternatives))
      for (const atom of alternatives)
        gaps.push(matchingObject(atom)?.sourceGap);
  }
  return gaps;
}

function matchingSourceExcerpts(
  entries: readonly unknown[],
): Map<string, string> {
  const excerpts = new Map<string, string>();
  for (const entry of entries) {
    const citation = matchingObject(matchingObject(entry)?.citation);
    const key = matchingSourceLocator(citation);
    const { text, start, end } = citation ?? {};
    if (
      key &&
      typeof text === 'string' &&
      typeof start === 'number' &&
      typeof end === 'number' &&
      text.length === end - start &&
      text.trim()
    ) {
      if (excerpts.has(key) && excerpts.get(key) !== text)
        excerpts.set(key, '');
      else excerpts.set(key, text);
    }
  }
  return excerpts;
}

const INTERPRETATION_NOTES = new Map([
  [
    'candidate-interpretation-pending',
    'Matching is still interpreting some of your evidence.',
  ],
  [
    'candidate-interpretation-failed',
    'Matching could not interpret some of your evidence.',
  ],
  [
    'candidate-interpretation-partial',
    'Matching could interpret only part of your evidence.',
  ],
]);

function discoveryHighlight(reasons: readonly unknown[]): string | undefined {
  let best: { message: string; priority: number } | undefined;
  for (const value of reasons) {
    const reason = matchingObject(value);
    if (!reason) continue;
    const { code, outcome, message, partialSupport } = reason;
    const required = code === 'required-capability';
    const preferred = code === 'preferred-capability';
    const partial =
      required &&
      outcome === 'unknown' &&
      typeof partialSupport === 'string' &&
      partialSupport.trim() &&
      Array.isArray(reason.citations) &&
      reason.citations.some(matchingEvidenceLocator);
    const supported = (required || preferred) && outcome === 'supported';
    const text = partial
      ? `Partial support for ${partialSupport.trim()}.`
      : message;
    if (
      (!partial && !supported) ||
      typeof text !== 'string' ||
      !text.trim() ||
      text.length > 200
    )
      continue;
    const priority = partial ? 2 : required ? 3 : 1;
    if (!best || priority > best.priority) best = { message: text, priority };
  }
  return best?.message;
}

function explainDiscoveryMatch(
  rawReasons: unknown,
  status: DiscoveryMatchStatus,
  facts: unknown,
  sourceFacts?: unknown,
): Pick<DiscoveryMatch, 'reasons' | 'evidence'> {
  const reasons: string[] = [];
  const evidence: DiscoveryEvidenceExplanation = { supported: [], gaps: [] };
  const parsed = readMatchingJson(rawReasons);
  if (!Array.isArray(parsed)) return { reasons, evidence };
  const highlight = discoveryHighlight(parsed);
  if (highlight) evidence.highlight = highlight;

  const privateExcerpts = matchingEvidenceExcerpts(facts);
  const source = matchingObject(readMatchingJson(sourceFacts));
  const sourceExcerpts = matchingSourceExcerpts(matchingSourceGaps(source));
  const stepExcerpts = matchingSourceExcerpts(
    Array.isArray(source?.applicationSteps) ? source.applicationSteps : [],
  );
  const excerpted: { item: DiscoveryEvidenceItem; excerpts: string[] }[] = [];
  const firstStepExcerpts: typeof excerpted = [];
  for (const value of parsed) {
    const reason = matchingObject(value);
    if (!reason || typeof reason.message !== 'string') continue;
    const { code, outcome, message, citations } = reason;
    const gap =
      (code === 'required-capability' || code === 'posting-capability-gap') &&
      outcome === 'unknown';
    const applicationStep =
      code === 'posting-application-step' && outcome === 'unknown';
    if (!applicationStep && (status === 'qualified' || gap))
      reasons.push(message);
    if (outcome === 'unknown' && typeof code === 'string') {
      const note = INTERPRETATION_NOTES.get(code);
      if (note) evidence.interpretation = note;
    }
    const support =
      (code === 'required-capability' || code === 'preferred-capability') &&
      outcome === 'supported';
    if (!gap && !support && !applicationStep) continue;

    const publicExcerpts = applicationStep
      ? stepExcerpts
      : gap
        ? sourceExcerpts
        : undefined;
    const excerpts = new Set<string>();
    if (
      ((!applicationStep && privateExcerpts.size) || publicExcerpts?.size) &&
      Array.isArray(citations)
    ) {
      for (const citation of citations) {
        const key = !applicationStep && matchingEvidenceLocator(citation);
        const publicKey = publicExcerpts && matchingSourceLocator(citation);
        const excerpt =
          (key && privateExcerpts.get(key)) ||
          (publicKey && publicExcerpts?.get(publicKey));
        if (!excerpt) continue;
        excerpts.add(
          excerpt.length > 240 ? `${excerpt.slice(0, 240)}…` : excerpt,
        );
        if (excerpts.size === 3) break;
      }
    }
    const item: DiscoveryEvidenceItem = { message };
    if (excerpts.size) {
      const entry = { item, excerpts: [...excerpts] };
      if (applicationStep && firstStepExcerpts.length < 3)
        firstStepExcerpts.push(entry);
      else excerpted.push(entry);
    }
    if (applicationStep) {
      evidence.applicationSteps ??= [];
      evidence.applicationSteps.push(item);
    } else (support ? evidence.supported : evidence.gaps).push(item);
  }
  // Reserve one exact citation for up to three process notes within the same
  // budget, then give other evidence-bearing items their first citation.
  const allExcerpts = [...firstStepExcerpts, ...excerpted];
  let excerptBudget = 12;
  for (let index = 0; index < 3 && excerptBudget; index++) {
    for (const { item, excerpts } of allExcerpts) {
      const excerpt = excerpts[index];
      if (!excerpt) continue;
      item.excerpts ??= [];
      item.excerpts.push(excerpt);
      excerptBudget -= 1;
      if (!excerptBudget) break;
    }
  }
  if (!reasons.length && evidence.interpretation)
    reasons.push(evidence.interpretation);
  return { reasons, evidence };
}

export async function listCurrentDiscoveryMatches(
  ids: readonly string[],
  subject: WorkspaceOpportunityQuery['workspaceSubject'],
  options?: { includePrivateEvidence: true },
): Promise<Map<string, DiscoveryMatch>> {
  const matches = new Map<string, DiscoveryMatch>();
  if (!ids.length || !hasCandidateWorkspaceSubject(subject)) return matches;
  const db = await queryDatabase();
  const dialect = opportunityQueryDialect();
  const values: unknown[] = [];
  const join = currentDiscoveryMatchJoin(
    subject,
    (value) => pushParam(values, value),
    'o',
    dialect,
  );
  const idsSql =
    dialect === 'sqlite'
      ? `o.id IN (${ids.map((id) => pushParam(values, id)).join(', ')})`
      : `o.id = ANY(${pushParam(values, ids)})`;
  // Only the owner detail route requests proof text, for one opportunity.
  // Match the current pair and profile snapshot in the same SQL statement.
  const includePrivateEvidence =
    options?.includePrivateEvidence && ids.length === 1;
  const evidenceJoin = includePrivateEvidence
    ? `LEFT JOIN matching_profile_facts candidate_facts
        ON candidate_facts.profile_id = current_match.profile_id
        AND candidate_facts.tenant_id = current_match.tenant_id
        AND candidate_facts.user_id = current_match.user_id
        AND candidate_facts.profile_revision = current_match.profile_revision
        AND candidate_facts.vocabulary_revision = current_match.vocabulary_revision
        AND candidate_facts.policy_version = current_match.policy_version
      LEFT JOIN matching_source_facts source_facts
        ON source_facts.opportunity_id = current_match.opportunity_id
        AND source_facts.source_revision = current_match.source_revision
        AND source_facts.source_listing_revision = current_match.source_listing_revision
        AND source_facts.vocabulary_revision = current_match.vocabulary_revision
        AND source_facts.policy_version = current_match.policy_version`
    : '';
  const result = await queryOpportunitySql(
    db,
    dialect,
    `SELECT o.id, o.source_content_fingerprint AS "sourceFingerprint",
    o.source_content_version AS "sourceVersion",
    current_match.score, ${DISCOVERY_MATCH_STATUS_SQL} AS "matchingStatus", current_match.reasons_json AS reasons
    ${includePrivateEvidence ? ', candidate_facts.facts_json AS "candidateFacts", source_facts.facts_json AS "sourceFacts"' : ''}
    FROM opportunities o ${join} ${evidenceJoin}
    WHERE ${idsSql}`,
    values,
  );
  for (const row of rowsFromResult(result)) {
    if (typeof row.id !== 'string' || row.score == null) continue;
    const score = Number(row.score);
    if (!Number.isFinite(score)) continue;
    const status = row.matchingStatus;
    if (status !== 'qualified' && status !== 'screened-with-gaps') continue;
    matches.set(row.id, {
      status,
      score,
      ...explainDiscoveryMatch(
        row.reasons,
        status,
        includePrivateEvidence ? row.candidateFacts : undefined,
        includePrivateEvidence ? row.sourceFacts : undefined,
      ),
      sourceFingerprint: String(row.sourceFingerprint ?? ''),
      sourceVersion: Number(row.sourceVersion ?? 0),
    });
  }
  return matches;
}

export function discoveryMatchForRecord(
  matches: ReadonlyMap<string, DiscoveryMatch>,
  record: Record<string, unknown>,
): DiscoveryMatch | undefined {
  if (typeof record.id !== 'string') return;
  const match = matches.get(record.id);
  if (
    match &&
    match.sourceFingerprint === String(record.sourceContentFingerprint ?? '') &&
    match.sourceVersion === Number(record.sourceContentVersion ?? 0)
  )
    return match;
}

export async function countOpportunityRecords(
  query: WorkspaceOpportunityQuery,
): Promise<number> {
  if (!hasCandidateWorkspaceSubject(query.workspaceSubject)) return 0;
  if (!query.currentQualified)
    query = await withQuestionRecommendationScope(query);
  const db = await queryDatabase();
  const dialect = opportunityQueryDialect();
  const sourceEligibility =
    !query.currentQualified && query.filters.eligibilityBuckets.length
      ? await loadCurrentSourceOpportunityEligibility(query.workspaceSubject)
      : new Map();
  const screeningExclusions =
    !query.currentQualified &&
    opportunityScreeningReviewMode(query.reviewFilter)
      ? await loadCurrentScreenedOpportunityExclusions(query.workspaceSubject)
      : new Map();
  const { joins, values, whereSql } = createOpportunityWhereSql(
    query,
    dialect,
    sourceEligibility,
    screeningExclusions,
  );
  const result = await queryOpportunitySql(
    db,
    dialect,
    `SELECT COUNT(*) AS count
    FROM opportunities o
    ${joins.join('\n')}
    ${whereSql}`,
    values,
  );
  const [row] = rowsFromResult(result);
  return Number(row?.count ?? 0);
}

export async function listOpportunityPageIds({
  candidateSkills,
  currentQualified,
  excludeApplications,
  assessmentCandidateMaterialFingerprint,
  assessmentPreferencesFingerprint,
  filters,
  limit,
  offset,
  reviewFilter,
  search,
  scoreSource,
  sourceEligibilitySnapshot,
  triageRejectDepriority,
  questionRecommendationScope: suppliedQuestionRecommendationScope,
  workspaceSubject,
}: WorkspaceOpportunityQuery & {
  limit: number;
  offset: number;
  /** Read-only surfaces can sort by the same assessment score they display. */
  scoreSource?: 'assessment';
  /** Reuse the live eligibility snapshot across windows for the same subject. */
  sourceEligibilitySnapshot?: Map<string, CurrentSourceOpportunityEligibility>;
}): Promise<string[]> {
  if (!hasCandidateWorkspaceSubject(workspaceSubject)) return [];
  const db = await queryDatabase();
  const dialect = opportunityQueryDialect();
  if (currentQualified) {
    const query = createOpportunityWhereSql(
      {
        candidateSkills,
        currentQualified,
        excludeApplications,
        filters,
        reviewFilter,
        search,
        workspaceSubject,
      },
      dialect,
    );
    if (
      filters.sort === 'rating' &&
      !query.joins.some((join) => join.includes('latest_review'))
    ) {
      query.joins.push(
        latestReviewJoinSql(dialect, workspaceSubject, query.values),
      );
    }
    const direction = filters.sortDirection === 'asc' ? 'ASC' : 'DESC';
    const order = ['newest', 'salary', 'rating'].includes(filters.sort)
      ? orderBySql(filters.sort, filters.sortDirection, { dialect })
      : filters.sort === 'best'
        ? "CASE WHEN current_match.status = 'qualified' THEN 0 ELSE 1 END, current_match.score DESC, o.updated_at DESC, o.id ASC"
        : `current_match.score ${direction}, o.updated_at DESC, o.id ASC`;
    const result = await queryOpportunitySql(
      db,
      dialect,
      `SELECT o.id
      FROM opportunities o
      ${query.joins.join('\n')}
      ${query.whereSql}
      ORDER BY ${order}
      LIMIT ${pushParam(query.values, limit)} OFFSET ${pushParam(query.values, offset)}`,
      query.values,
    );
    return rowsFromResult(result)
      .map((row) => row.id)
      .filter((id): id is string => typeof id === 'string');
  }
  let questionRecommendationScope = suppliedQuestionRecommendationScope;
  if (scoreSource === 'assessment') {
    questionRecommendationScope = undefined;
  } else if (
    needsQuestionRecommendationScope(filters) &&
    !questionRecommendationScope
  ) {
    questionRecommendationScope =
      await loadCurrentScreeningQuestionRecommendationScope(workspaceSubject);
  }
  const sourceEligibility =
    needsSourceEligibility(filters) ||
    (filters.sort === 'best' &&
      !questionRecommendationScope?.questionScreeningEnabled)
      ? (sourceEligibilitySnapshot ??
        (await loadCurrentSourceOpportunityEligibility(workspaceSubject)))
      : new Map();
  const screeningExclusions = opportunityScreeningReviewMode(reviewFilter)
    ? await loadCurrentScreenedOpportunityExclusions(workspaceSubject)
    : new Map();
  const catalogWideJoins = scoreSource === 'assessment';
  const query = createOpportunityWhereSql(
    {
      candidateSkills,
      assessmentCandidateMaterialFingerprint,
      assessmentPreferencesFingerprint,
      filters,
      questionRecommendationScope,
      reviewFilter,
      search,
      workspaceSubject,
    },
    dialect,
    sourceEligibility,
    screeningExclusions,
    catalogWideJoins,
  );
  const needsAssessmentForSort =
    (filters.sort === 'best' &&
      !questionRecommendationScope?.questionScreeningEnabled) ||
    filters.sort === 'eligibility' ||
    (filters.sort === 'score' &&
      !questionRecommendationScope?.questionScreeningEnabled);
  if (
    needsAssessmentForSort &&
    !query.joins.some((join) => join.includes('opportunity_assessments'))
  ) {
    query.joins.unshift(
      latestAssessmentJoinSql(
        dialect,
        {
          assessmentCandidateMaterialFingerprint,
          assessmentPreferencesFingerprint,
          candidateSkills,
          filters,
          questionRecommendationScope,
          reviewFilter,
          search,
          triageRejectDepriority,
          workspaceSubject,
        },
        query.values,
        catalogWideJoins,
      ),
    );
  }
  if (
    filters.sort === 'rating' &&
    !query.joins.some((join) => join.includes('latest_review'))
  ) {
    query.joins.push(
      latestReviewJoinSql(
        dialect,
        workspaceSubject,
        query.values,
        catalogWideJoins,
      ),
    );
  }
  const sourceEligibilityPriority =
    (filters.sort === 'eligibility' || filters.sort === 'best') &&
    sourceEligibility.size
      ? sourceEligibilityPrioritySql(sourceEligibility, query.values)
      : undefined;
  const support =
    filters.sort === 'cited_support' ||
    (filters.sort === 'best' &&
      !questionRecommendationScope?.questionScreeningEnabled)
      ? await loadCurrentCitedOpportunitySupport(workspaceSubject)
      : new Map<string, CurrentCitedOpportunitySupport>();
  const citedSupport =
    filters.sort === 'cited_support' ||
    (filters.sort === 'best' &&
      !questionRecommendationScope?.questionScreeningEnabled)
      ? citedSupportSql(support, query.values, filters.sort === 'best')
      : undefined;
  const completeMarker =
    filters.sort === 'best'
      ? currentSupportMetricSql(
          support,
          query.values,
          (current) =>
            current.completeReviewStatus || current.completeProjection
              ? 1
              : null,
          // Owned locator IDs deny legacy fallback even if source changes after replay.
          false,
        )
      : undefined;
  if (
    questionRecommendationScope?.questionScreeningEnabled &&
    !query.joins.some((join) =>
      join.includes('opportunity_recommendation_ranks'),
    )
  ) {
    const rankJoin = recommendationRankJoinSql(
      {
        assessmentCandidateMaterialFingerprint,
        assessmentPreferencesFingerprint,
        candidateSkills,
        filters,
        questionRecommendationScope,
        reviewFilter,
        search,
        triageRejectDepriority,
        workspaceSubject,
      },
      query.values,
    );
    if (rankJoin) query.joins.unshift(rankJoin);
  }
  const questionRank = questionRecommendationScope?.questionScreeningEnabled
    ? {
        enabled: true,
        conflicts:
          filters.sort === 'best'
            ? 'rank.must_have_conflict_count'
            : 'CAST(NULL AS DOUBLE PRECISION)',
        recommendation: 'rank.recommendation_percent',
        coverage: 'rank.evidence_coverage_percent',
      }
    : undefined;
  const limitPlaceholder = pushParam(query.values, limit);
  const offsetPlaceholder = pushParam(query.values, offset);
  const sql = `SELECT o.id
    FROM opportunities o
    ${query.joins.join('\n')}
    ${query.whereSql}
    ORDER BY ${orderBySql(filters.sort, filters.sortDirection, {
      dialect,
      citedSupport,
      questionRank,
      completeMarker,
      sourceEligibilityPriority,
      triageRejectDepriority:
        triageRejectDepriority && filters.sort === 'score',
    })}
    LIMIT ${limitPlaceholder}
    OFFSET ${offsetPlaceholder}`;
  const result = await queryOpportunitySql(db, dialect, sql, query.values);
  return rowsFromResult(result)
    .map((row) => row.id)
    .filter((id): id is string => typeof id === 'string' && id.length > 0);
}

/**
 * Current evaluation score context for the bounded local triage collection.
 *
 * This is display-only hydration after a page has already been selected by a
 * current assessment projection. It cannot be used for filtering or ranking.
 */
export async function listCurrentOpportunityScores(
  opportunityIds: readonly string[],
  workspaceSubject: WorkspaceSubject & { profileId: string },
): Promise<Map<string, { recommendation: string; score: number | null }>> {
  const requestedIds = [...new Set(opportunityIds.filter(Boolean))];
  const requestedIdSet = new Set(requestedIds);
  const scores = new Map<
    string,
    { recommendation: string; score: number | null }
  >();
  if (
    requestedIds.length === 0 ||
    !hasCandidateWorkspaceSubject(workspaceSubject)
  ) {
    return scores;
  }

  const dialect = opportunityQueryDialect();
  const db = await queryDatabase();
  // Keep SQLite safely below its conservative bind-variable floor, while the
  // local triage cap still bounds this to two small requests at most.
  for (let start = 0; start < requestedIds.length; start += 500) {
    const values: unknown[] = [];
    const placeholders = requestedIds
      .slice(start, start + 500)
      .map((id) => pushParam(values, id))
      .join(', ');
    const sql = `SELECT CAST(o.id AS TEXT) AS "opportunityId", latest.score, latest.recommendation
      FROM opportunities o
      ${latestScoreJoinSql(dialect, workspaceSubject, values)}
      WHERE CAST(o.id AS TEXT) IN (${placeholders})`;
    const result = await queryOpportunitySql(db, dialect, sql, values);
    for (const row of rowsFromResult(result)) {
      const id = row.opportunityId;
      if (typeof id !== 'string' || !requestedIdSet.has(id)) continue;
      scores.set(id, {
        recommendation: normalizeOpportunityRecommendation(row.recommendation),
        score: typeof row.score === 'number' ? row.score : null,
      });
    }
  }
  return scores;
}

/**
 * Load at most one current subject-owned application, evaluation score, and
 * decision overlay for each supplied opportunity. The joins run after paging,
 * so browser-facing summaries never hydrate unbounded private history.
 */
export async function listLatestOpportunityRelatedContext(
  opportunityIds: readonly string[],
  workspaceSubject: WorkspaceSubject & { profileId: string },
): Promise<LatestOpportunityRelatedContextRow[]> {
  const ids = Array.from(new Set(opportunityIds.filter(Boolean))).slice(0, 25);
  if (ids.length === 0 || !hasCandidateWorkspaceSubject(workspaceSubject)) {
    return [];
  }

  const db = await queryDatabase();
  const dialect = opportunityQueryDialect();
  const values: unknown[] = [];
  const idsWhere =
    dialect === 'sqlite'
      ? `CAST(o.id AS TEXT) IN (${ids.map((id) => pushParam(values, id)).join(', ')})`
      : `o.id = ANY(${pushParam(values, ids)})`;
  const applicationJoin = latestApplicationJoinSql(
    dialect,
    workspaceSubject,
    values,
  );
  const scoreJoin = latestScoreJoinSql(
    dialect,
    workspaceSubject,
    values,
    'latest_score',
  );
  const reviewJoin = latestReviewJoinSql(dialect, workspaceSubject, values);
  const reviewContextColumns =
    dialect === 'sqlite'
      ? `latest_review.reason AS "humanReviewNotes",
      latest_review.created_at AS "reviewedAt",
      latest_review.decider_profile_id AS "reviewedByProfileId",
      latest_review.decider_user_id AS "reviewedByUserId"`
      : `latest_review.human_review_notes AS "humanReviewNotes",
      latest_review.reviewed_at AS "reviewedAt",
      latest_review.reviewed_by_profile_id AS "reviewedByProfileId",
      latest_review.reviewed_by_user_id AS "reviewedByUserId"`;
  const limitPlaceholder = pushParam(values, ids.length);
  const sql = `SELECT
      o.id AS "opportunityId",
      latest_application.id AS "applicationId",
      latest_application.status AS "applicationStatus",
      latest_score.id AS "scoreId",
      latest_score.score,
      latest_score.recommendation,
      latest_score.summary AS "scoreSummary",
      latest_review.human_rating AS "humanRating",
      ${normalizedReviewStatusSql(dialect)} AS "humanReviewStatus",
      ${reviewContextColumns}
    FROM opportunities o
    ${applicationJoin}
    ${scoreJoin}
    ${reviewJoin}
    WHERE ${idsWhere}
    LIMIT ${limitPlaceholder}`;
  const result = await queryOpportunitySql(db, dialect, sql, values);
  return rowsFromResult(result).map((row) => ({
    ...row,
    humanRating: safeHumanRating(row.humanRating),
    humanReviewNotes:
      typeof row.humanReviewNotes === 'string' ? row.humanReviewNotes : '',
    humanReviewStatus: safeReviewStatus(row.humanReviewStatus),
    reviewedAt:
      row.reviewedAt instanceof Date || typeof row.reviewedAt === 'string'
        ? row.reviewedAt
        : null,
    reviewedByProfileId:
      typeof row.reviewedByProfileId === 'string'
        ? row.reviewedByProfileId
        : '',
    reviewedByUserId:
      typeof row.reviewedByUserId === 'string' ? row.reviewedByUserId : '',
  })) as LatestOpportunityRelatedContextRow[];
}

export async function listOpportunityFilterOptions(
  reviewFilter: string,
  workspaceSubject: WorkspaceSubject & { profileId: string },
  currentQualified = false,
): Promise<OpportunityFilterOptions> {
  if (!hasCandidateWorkspaceSubject(workspaceSubject)) {
    return {
      employmentTypes: [],
      freshness: [],
      seniorities: [],
      skills: [],
      statuses: [],
      workModes: [],
    };
  }
  const db = await queryDatabase();
  const values: unknown[] = [];
  const dialect = opportunityQueryDialect();
  const review = reviewWhereSql(
    currentQualified && !['unsorted', 'all'].includes(reviewFilter.trim())
      ? 'all'
      : reviewFilter,
    values,
    workspaceSubject,
    dialect,
  );
  const joins: string[] = [];
  if (currentQualified)
    joins.push(
      currentDiscoveryMatchJoin(
        workspaceSubject,
        (value) => pushParam(values, value),
        'o',
        dialect,
      ),
    );
  if (currentQualified) {
    joins.push(
      `LEFT JOIN matching_source_facts discovery_facts ON ${normalizedFactsCurrentSql}`,
    );
  }
  if (review.needsApplication) {
    joins.push(latestApplicationJoinSql(dialect, workspaceSubject, values));
  }
  if (review.needsReview) {
    joins.push(latestReviewJoinSql(dialect, workspaceSubject, values));
  }
  const screeningExclusions =
    !currentQualified && opportunityScreeningReviewMode(reviewFilter)
      ? await loadCurrentScreenedOpportunityExclusions(workspaceSubject)
      : new Map();
  const screen = currentQualified
    ? null
    : screeningWhereSql(reviewFilter, dialect, screeningExclusions, values);
  const where = [...review.where, ...(screen ? [screen] : [])];
  const whereSql = where.length > 0 ? `WHERE ${where.join('\n AND ')}` : '';
  const normalizedTerms = currentQualified
    ? normalizedSkillValuesSql(dialect, 'scoped.normalized_facts')
    : undefined;
  const normalizedSkills = normalizedTerms
    ? `SELECT DISTINCT ${normalizedTerms.label} AS skill
        FROM scoped ${normalizedTerms.joins}
        WHERE ${normalizedTerms.slug} <> ''
        ORDER BY skill`
    : '';
  const scopeColumns = currentQualified
    ? 'o.status, o.employment_type, o.work_mode, o.seniority, o.freshness, discovery_facts.facts_json AS normalized_facts'
    : 'o.status, o.employment_type, o.work_mode, o.seniority, o.freshness, o.required_skills, o.preferred_skills';
  if (dialect === 'sqlite') {
    const sql = `WITH RECURSIVE scoped AS (
        SELECT ${scopeColumns}
        FROM opportunities o
        ${joins.join('\n')}
        ${whereSql}
      )${
        currentQualified
          ? ''
          : `, skill_values(skill, rest) AS (
        SELECT '', replace(replace(COALESCE(required_skills, '') || ',' || COALESCE(preferred_skills, ''), char(10), ','), char(13), ',') || ','
        FROM scoped
        UNION ALL
        SELECT trim(substr(rest, 1, instr(rest, ',') - 1)), substr(rest, instr(rest, ',') + 1)
        FROM skill_values
        WHERE rest <> ''
      )`
      }
      SELECT
        COALESCE((SELECT group_concat(status, char(31)) FROM (SELECT DISTINCT status FROM scoped WHERE status <> '' ORDER BY status)), '') AS statuses,
        COALESCE((SELECT group_concat(employment_type, char(31)) FROM (SELECT DISTINCT employment_type FROM scoped WHERE employment_type NOT IN ('', 'unknown') ORDER BY employment_type)), '') AS "employmentTypes",
        COALESCE((SELECT group_concat(work_mode, char(31)) FROM (SELECT DISTINCT work_mode FROM scoped WHERE work_mode NOT IN ('', 'unknown') ORDER BY work_mode)), '') AS "workModes",
        COALESCE((SELECT group_concat(seniority, char(31)) FROM (SELECT DISTINCT seniority FROM scoped WHERE seniority NOT IN ('', 'unknown') ORDER BY seniority)), '') AS seniorities,
        COALESCE((SELECT group_concat(freshness, char(31)) FROM (SELECT DISTINCT freshness FROM scoped WHERE freshness NOT IN ('', 'unknown') ORDER BY freshness)), '') AS freshness,
        COALESCE((SELECT group_concat(skill, char(31)) FROM (${normalizedSkills || "SELECT DISTINCT skill FROM skill_values WHERE skill <> '' ORDER BY skill"})), '') AS skills`;
    const result = await queryOpportunitySql(db, dialect, sql, values);
    const [row] = rowsFromResult(result);
    return {
      employmentTypes: sqlStringArray(row?.employmentTypes),
      freshness: sqlStringArray(row?.freshness),
      seniorities: sqlStringArray(row?.seniorities),
      skills: sqlStringArray(row?.skills),
      statuses: sqlStringArray(row?.statuses),
      workModes: sqlStringArray(row?.workModes),
    };
  }
  const sql = `WITH scoped AS (
      SELECT ${scopeColumns}
      FROM opportunities o
      ${joins.join('\n')}
      ${whereSql}
    )
    SELECT
      ARRAY(SELECT DISTINCT status FROM scoped WHERE status <> '' ORDER BY status) AS statuses,
      ARRAY(SELECT DISTINCT employment_type FROM scoped WHERE employment_type NOT IN ('', 'unknown') ORDER BY employment_type) AS "employmentTypes",
      ARRAY(SELECT DISTINCT work_mode FROM scoped WHERE work_mode NOT IN ('', 'unknown') ORDER BY work_mode) AS "workModes",
      ARRAY(SELECT DISTINCT seniority FROM scoped WHERE seniority NOT IN ('', 'unknown') ORDER BY seniority) AS seniorities,
      ARRAY(SELECT DISTINCT freshness FROM scoped WHERE freshness NOT IN ('', 'unknown') ORDER BY freshness) AS freshness,
      ARRAY(${
        normalizedSkills ||
        `
        SELECT DISTINCT btrim(skill.value)
        FROM scoped,
        LATERAL unnest(
          regexp_split_to_array(
            concat_ws(',', COALESCE(scoped.required_skills, ''), COALESCE(scoped.preferred_skills, '')),
            E'[,\\n\\r]+'
          )
        ) AS skill(value)
        WHERE btrim(skill.value) <> ''
        ORDER BY btrim(skill.value)`
      }
      ) AS skills`;
  const result = await queryOpportunitySql(db, dialect, sql, values);
  const [row] = rowsFromResult(result);
  return {
    employmentTypes: sqlStringArray(row?.employmentTypes),
    freshness: sqlStringArray(row?.freshness),
    seniorities: sqlStringArray(row?.seniorities),
    skills: sqlStringArray(row?.skills),
    statuses: sqlStringArray(row?.statuses),
    workModes: sqlStringArray(row?.workModes),
  };
}
