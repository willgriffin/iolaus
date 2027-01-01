import {
  executeCollectionReadPlan,
  type SmrtCollectionReadPlan,
  type SmrtObject,
} from '@happyvertical/smrt-core';
import type { User } from '@happyvertical/smrt-users';
import { error } from '@sveltejs/kit';
import {
  type AdminRecord,
  DEFAULT_ADMIN_RECORD_PAGE_SIZE,
} from '$lib/admin/resource-shell';
import {
  type AdminResource,
  adminResources,
  type ComboFieldConfig,
  getAdminResource,
  type ReferenceFieldConfig,
  type ReferenceOption,
  type ReferenceOptionsByField,
  referenceForField,
} from '$lib/admin/resources';
import {
  AgentFieldContractError,
  agentWritableFields,
  normalizeAgentWritablePayload,
} from '$lib/objects/agent-field-contract';
import {
  applicationApprovalScopeChanged,
  applicationApprovalShouldInvalidate,
  applicationDedicatedActionMessage,
  applicationMaterialsAreLockedOrLeased,
  applicationSubmissionRequiresDedicatedAction,
  clearApplicationApprovalFields,
  hasFinalApplicationApprovalMutation,
} from '$lib/objects/application-approval-scope';
import {
  applicationStatusRequiresApproval,
  normalizeApplicationStatus,
  toApplicationStatus,
  validateApplicationStatusTransition,
} from '$lib/objects/lifecycle';
import {
  applicationUpdatesFromPayload,
  commitApplicationIfCurrent,
} from './application-concurrency.js';
import {
  normalizeAccountStatus,
  syncSourceAccountTasks,
  validateSubmittedApplicationPayload,
} from './application-workflow.js';
import { refreshOpportunityAssessmentProjections } from './opportunity-assessment-store.js';
import { invalidatePublishedResumeCache } from './resume-data.js';
import { queuePublishedCanonicalRefresh } from './resume-source-refresh.js';
import {
  releaseResumeVariantApplicationWrite,
  reserveResumeVariantApplicationWrite,
  resumeVariantDeleteViolation,
  syncResumeVariantApplicationApprovals,
} from './resume-variant-workflow.js';
import { getCollection, getRequestScopedSmrtOptions } from './smrt.js';
import {
  deleteSourceSchedule,
  syncSourceSchedule,
} from './source-schedules.js';
import {
  assertWorkspaceResourceWritable,
  requireCandidateWorkspaceSubject,
  workspaceRecordAllowed,
  workspaceResourcePayload,
  workspaceResourceReadable,
  workspaceResourceWhere,
} from './workspace-resource-policy.js';

export interface ComboOption {
  fieldKey: string;
  label: string;
  value: string;
}
export type ComboOptionsByField = Record<string, ComboOption[]>;
type AdminActor = Pick<User, 'id'> | null | undefined;
const RESUME_SOURCE_CLASS_NAMES = new Set([
  'Achievement',
  'AchievementAttachment',
  'AchievementTag',
  'Duty',
  'DutyTag',
  'Education',
  'EducationTag',
  'Experience',
  'ExperienceCompany',
  'ExperienceRole',
  'ExperienceTag',
  'Project',
  'ProjectAttachment',
  'ProjectTag',
  'ResumeSkill',
  'ResumeSkillCategory',
  'ResumeSkillGroup',
  'SkillCategory',
  'SkillCategoryMember',
  'SkillGroup',
  'SkillGroupMember',
]);
type ListAdminRecordsOptions = {
  includeApplicationDerivatives?: boolean;
  limit?: number;
  offset?: number;
  select?: readonly string[];
  where?: Record<string, unknown>;
};

export function requireAdminResource(slug: string): AdminResource {
  const resource = getAdminResource(slug);
  if (!resource) {
    error(404, `Unknown admin resource: ${slug}`);
  }
  return resource;
}

export async function getAdminCollection(resource: AdminResource) {
  return await getCollection<SmrtObject>(resource.className);
}

function queueResumeRefreshAfterSourceWrite(resource: AdminResource): void {
  if (!RESUME_SOURCE_CLASS_NAMES.has(resource.className)) return;
  invalidatePublishedResumeCache();
  queuePublishedCanonicalRefresh();
}

function assertAdminResourceIsWritable(resource: AdminResource): void {
  assertWorkspaceResourceWritable(resource.className);
  if (resource.className === 'AgentRun') {
    error(403, 'Agent run audit records are system-authored and immutable.');
  }
  if (
    resource.className === 'SourceCrawl' ||
    resource.className === 'SourceCrawlItem'
  ) {
    error(
      403,
      'Source crawl accounting records are system-authored and immutable.',
    );
  }
}

function assertAdminResumeAssetIsWritable(
  record: AdminRecord,
  payload: AdminRecord = {},
): void {
  if (
    stringRecordValue(record.applicationId) ||
    stringRecordValue(payload.applicationId)
  ) {
    error(
      403,
      'Application-owned materials are immutable through generic admin editing. Regenerate or revise them through the application workflow.',
    );
  }
}

export async function listAdminRecords(
  resource: AdminResource,
  options: ListAdminRecordsOptions = {},
): Promise<AdminRecord[]> {
  if (!workspaceResourceReadable(resource.className)) return [];
  const collection = await getAdminCollection(resource);
  const listOptions: Record<string, unknown> = {
    orderBy: resource.orderBy,
    limit: options.limit ?? DEFAULT_ADMIN_RECORD_PAGE_SIZE,
  };
  if (options.offset && options.offset > 0) listOptions.offset = options.offset;
  if (options.select) listOptions.select = options.select;
  if (options.where) listOptions.where = options.where;

  const ownership = workspaceResourceWhere(resource.className);
  if (Object.keys(ownership).length) {
    listOptions.where = { ...options.where, ...ownership };
    if (options.select)
      listOptions.select = [
        ...new Set([...options.select, ...Object.keys(ownership)]),
      ];
  }
  const records = (await collection.list(listOptions)).filter((row) =>
    workspaceRecordAllowed(resource.className, row),
  );
  const serialized = records.map(serializeRecord);
  if (options.includeApplicationDerivatives) return serialized;
  if (
    resource.className !== 'ResumeAsset' &&
    resource.className !== 'ResumeVariant'
  ) {
    return serialized;
  }
  return serialized.filter(
    (record) => !stringRecordValue(record.applicationId),
  );
}

export async function countAdminResourceRecords(
  resource: AdminResource,
  options: Pick<ListAdminRecordsOptions, 'where'> = {},
): Promise<number> {
  if (!workspaceResourceReadable(resource.className)) return 0;
  const collection = await getAdminCollection(resource);
  const ownership = workspaceResourceWhere(resource.className);
  return await collection.count(
    options.where || Object.keys(ownership).length
      ? { where: { ...options.where, ...ownership } }
      : {},
  );
}

export async function getAdminRecord(
  resource: AdminResource,
  id: string,
): Promise<AdminRecord | null> {
  if (!workspaceResourceReadable(resource.className)) return null;
  const collection = await getAdminCollection(resource);
  const record = await collection.get(id);
  if (record)
    return workspaceRecordAllowed(resource.className, record)
      ? serializeRecord(record)
      : null;

  const records = await collection.list({
    orderBy: resource.orderBy,
    limit: 1000,
    where: workspaceResourceWhere(resource.className),
  });
  return (
    records
      .map(serializeRecord)
      .find(
        (item) =>
          stringRecordValue(item.id) === id &&
          workspaceRecordAllowed(resource.className, item),
      ) ?? null
  );
}

function stringRecordValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean')
    return String(value);
  return '';
}

function referenceLabelCandidate(record: AdminRecord, key: string): string {
  const value = stringRecordValue(record[key]);
  if (!value) return '';
  if (key === 'id' || key.endsWith('Id')) return '';
  return value;
}

function referenceRecordLabel(
  reference: ReferenceFieldConfig,
  record: AdminRecord,
): string {
  const keys = [
    ...(reference.labelKeys ?? []),
    reference.labelKey ?? '',
    'title',
    'name',
    'label',
    'profileKey',
    'status',
    'assetType',
  ].filter(Boolean);
  for (const key of keys) {
    const value = referenceLabelCandidate(record, key);
    if (value) return value.length > 96 ? `${value.slice(0, 93)}...` : value;
  }
  return `Untitled ${reference.className ?? 'record'}`;
}

function referenceHref(
  reference: ReferenceFieldConfig,
  value: string,
): string | undefined {
  if (!reference.resourceSlug || !value) return undefined;
  return `/admin/${reference.resourceSlug}/${encodeURIComponent(value)}`;
}

type ReferenceFieldEntry = readonly [
  AdminResource['fields'][number],
  ReferenceFieldConfig,
];

function referenceFieldEntries(resource: AdminResource): ReferenceFieldEntry[] {
  return resource.fields
    .map((field) => [field, referenceForField(field)] as const)
    .filter((entry): entry is ReferenceFieldEntry =>
      Boolean(entry[1]?.className),
    );
}

function referenceOptionsFromRecords(
  reference: ReferenceFieldConfig,
  records: readonly AdminRecord[],
  combo?: ComboFieldConfig,
): ReferenceOption[] {
  // A picker whose field names the keys that tell its records apart (tags:
  // context, name, slug) lists them by those keys, not by name alone.
  const qualified = combo?.displayKeys
    ? comboRecordLabels(combo, [...records])
    : null;
  return records
    .map((record): ReferenceOption => {
      const value = stringRecordValue(record.id);
      return {
        href: referenceHref(reference, value),
        label:
          qualified?.get(record) || referenceRecordLabel(reference, record),
        value,
      };
    })
    .filter((option) => option.value)
    .sort((left, right) => left.label.localeCompare(right.label));
}

/**
 * How many option reads one request keeps in flight at once. A form's picker
 * options are one list per referenced class and per combo field; fired
 * together they asked for a hosted process's whole connection pool from a
 * single page load, so any overlapping request queued behind them.
 */
export const ADMIN_OPTION_READ_CONCURRENCY = 2;

type OptionRecordsByRead = Record<string, AdminRecord[]>;

async function readOptionPlan(
  plan: SmrtCollectionReadPlan,
): Promise<OptionRecordsByRead> {
  if (Object.keys(plan).length === 0) return {};
  const results = await executeCollectionReadPlan(plan, {
    collectionOptions: getRequestScopedSmrtOptions(),
    maxConcurrency: ADMIN_OPTION_READ_CONCURRENCY,
  });
  return Object.fromEntries(
    Object.entries(results).map(([key, records]) => [
      key,
      (records as SmrtObject[]).map(serializeRecord),
    ]),
  );
}

function referenceReadKey(className: string): string {
  return `reference:${className}`;
}

function comboReadKey(combo: ComboFieldConfig): string {
  return `combo:${combo.className}:${combo.labelKey}`;
}

function comboFields(resource: AdminResource) {
  return resource.fields.filter(
    (field) => field.kind === 'combo' && field.combo,
  );
}

/**
 * The newest records of every class the resource's fields reference. Several
 * fields often target one class (tasks reference CandidateProfile three
 * times), so each class is read once.
 */
function addReferenceReads(
  plan: SmrtCollectionReadPlan,
  resource: AdminResource,
): void {
  for (const [, reference] of referenceFieldEntries(resource)) {
    const className = reference.className as string;
    if (!workspaceResourceReadable(className)) continue;
    const where = workspaceResourceWhere(className);
    // Label keys are often sensitive fields (CandidateProfile.name), which
    // SMRT refuses to ORDER BY. Fetch by a neutral column and sort the
    // rendered labels instead.
    plan[referenceReadKey(className)] = {
      className,
      options: {
        ...(Object.keys(where).length ? { where } : {}),
        orderBy: 'updated_at DESC',
        limit: 1000,
      },
    };
  }
}

function addComboReads(
  plan: SmrtCollectionReadPlan,
  resource: AdminResource,
): void {
  for (const field of comboFields(resource)) {
    const combo = field.combo as ComboFieldConfig;
    if (!workspaceResourceReadable(combo.className)) continue;
    plan[comboReadKey(combo)] = {
      className: combo.className,
      options: {
        where: workspaceResourceWhere(combo.className),
        orderBy: `${combo.labelKey} ASC`,
        limit: 1000,
      },
    };
  }
}

function referenceOptionsFromReads(
  resource: AdminResource,
  records: OptionRecordsByRead,
): ReferenceOptionsByField {
  return Object.fromEntries(
    referenceFieldEntries(resource).map(([field, reference]) => [
      field.key,
      referenceOptionsFromRecords(
        reference,
        records[referenceReadKey(reference.className as string)] ?? [],
        field.combo,
      ),
    ]),
  );
}

function comboOptionsFromReads(
  resource: AdminResource,
  records: OptionRecordsByRead,
): ComboOptionsByField {
  return Object.fromEntries(
    comboFields(resource).map((field) => {
      const combo = field.combo as ComboFieldConfig;
      return [
        field.key,
        [...comboRecordLabels(combo, records[comboReadKey(combo)] ?? [])]
          .map(([record, label]) => ({
            fieldKey: field.key,
            label,
            value: String(record[combo.valueKey ?? 'id'] ?? record.id ?? ''),
          }))
          .filter((option) => option.label && option.value),
      ];
    }),
  );
}

export interface AdminFormOptions {
  comboOptions: ComboOptionsByField;
  referenceOptions: ReferenceOptionsByField;
}

/**
 * Picker options for the create/edit forms of one or more resources, read as
 * one bounded plan: at most `ADMIN_OPTION_READ_CONCURRENCY` lists in flight,
 * and a read that several resources share runs once.
 */
export async function listAdminFormOptions(
  resources: readonly AdminResource[],
): Promise<AdminFormOptions[]> {
  const plan: SmrtCollectionReadPlan = {};
  for (const resource of resources) {
    addComboReads(plan, resource);
    addReferenceReads(plan, resource);
  }
  const records = await readOptionPlan(plan);
  return resources.map((resource) => ({
    comboOptions: comboOptionsFromReads(resource, records),
    referenceOptions: referenceOptionsFromReads(resource, records),
  }));
}

/** Reference picker options for one resource; see `listAdminFormOptions`. */
export async function listReferenceOptions(
  resource: AdminResource,
): Promise<ReferenceOptionsByField> {
  const plan: SmrtCollectionReadPlan = {};
  addReferenceReads(plan, resource);
  return referenceOptionsFromReads(resource, await readOptionPlan(plan));
}

/**
 * Labels for the references a list page actually renders. A list only needs
 * to name the ids present on the page, so this issues one `id in` lookup per
 * referenced class instead of loading every class's newest 1000 rows.
 */
export async function listPageReferenceOptions(
  resource: AdminResource,
  records: readonly AdminRecord[],
): Promise<ReferenceOptionsByField> {
  const entries = referenceFieldEntries(resource);
  const idsByClass = new Map<string, Set<string>>();
  for (const [field, reference] of entries) {
    const className = reference.className as string;
    const ids = idsByClass.get(className) ?? new Set<string>();
    for (const record of records) {
      const id = stringRecordValue(record[field.key]);
      if (id) ids.add(id);
    }
    idsByClass.set(className, ids);
  }
  const plan: SmrtCollectionReadPlan = {};
  for (const [className, ids] of idsByClass) {
    if (ids.size === 0 || !workspaceResourceReadable(className)) continue;
    plan[referenceReadKey(className)] = {
      className,
      options: {
        where: { 'id in': [...ids], ...workspaceResourceWhere(className) },
        limit: ids.size,
      },
    };
  }
  const recordsByRead = await readOptionPlan(plan);
  return Object.fromEntries(
    entries.map(([field, reference]) => {
      const ids = new Set(
        records
          .map((record) => stringRecordValue(record[field.key]))
          .filter(Boolean),
      );
      const referenced = (
        recordsByRead[referenceReadKey(reference.className as string)] ?? []
      ).filter((record) => ids.has(stringRecordValue(record.id)));
      return [field.key, referenceOptionsFromRecords(reference, referenced)];
    }),
  );
}

/** Combo picker options for one resource; see `listAdminFormOptions`. */
export async function listComboOptions(
  resource: AdminResource,
): Promise<ComboOptionsByField> {
  const plan: SmrtCollectionReadPlan = {};
  addComboReads(plan, resource);
  return comboOptionsFromReads(resource, await readOptionPlan(plan));
}

export async function countAdminRecords(): Promise<Record<string, number>> {
  const entries = await Promise.all(
    adminResources.map(async (resource) => {
      if (!workspaceResourceReadable(resource.className))
        return [resource.slug, 0] as const;
      const collection = await getAdminCollection(resource);
      return [
        resource.slug,
        await collection.count({
          where: workspaceResourceWhere(resource.className),
        }),
      ] as const;
    }),
  );
  return Object.fromEntries(entries);
}

export function serializeRecord(record: unknown): AdminRecord {
  return JSON.parse(JSON.stringify(record)) as AdminRecord;
}

export function parseResourceForm(
  resource: AdminResource,
  formData: FormData,
): AdminRecord {
  const payload: AdminRecord = {};

  for (const field of resource.fields) {
    if (field.kind === 'checkbox') {
      payload[field.key] = formData.get(field.key) === 'on';
      continue;
    }

    const raw = formData.get(field.key);
    const value = typeof raw === 'string' ? raw.trim() : '';

    if (field.kind === 'number') {
      payload[field.key] = value === '' ? null : Number(value);
      continue;
    }

    if (field.kind === 'datetime') {
      payload[field.key] = value === '' ? null : new Date(value);
      continue;
    }

    if (field.kind === 'date') {
      payload[field.key] =
        value === '' ? null : new Date(`${value}T00:00:00.000Z`);
      continue;
    }

    if (field.coerce === 'number') {
      payload[field.key] = value === '' ? null : Number(value);
      continue;
    }

    payload[field.key] = value;
  }

  return payload;
}

function normalizeLabel(value: string): string {
  return value.trim().toLowerCase();
}

function comboRecordLabel(
  combo: ComboFieldConfig,
  record: AdminRecord,
): string {
  const keys = combo.displayKeys ?? [combo.labelKey];
  const values = keys
    .map((key) => String(record[key] ?? '').trim())
    .filter(Boolean);
  return values.join(' · ') || String(record.id ?? '');
}

/**
 * Display labels for a picker, keyed by record. Records whose labels would
 * read the same get a short id suffix, so every option names one record and
 * the label submitted by the picker resolves back to the record that was
 * picked.
 */
function comboRecordLabels(
  combo: ComboFieldConfig,
  records: AdminRecord[],
): Map<AdminRecord, string> {
  const counts = new Map<string, number>();
  for (const record of records) {
    const key = normalizeLabel(comboRecordLabel(combo, record));
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return new Map(
    records.map((record) => {
      const label = comboRecordLabel(combo, record);
      const id = String(record.id ?? '');
      return [
        record,
        (counts.get(normalizeLabel(label)) ?? 0) > 1 && id && label !== id
          ? `${label} · #${id.slice(0, 8)}`
          : label,
      ];
    }),
  );
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

function inlineComboPayload(
  combo: ComboFieldConfig,
  label: string,
): AdminRecord {
  const slug = slugify(label);
  if (combo.className === 'Company') {
    return {
      companyKey: slug,
      name: label,
    };
  }

  if (combo.className === 'EmploymentRole') {
    return {
      label,
      roleKey: slug,
      roleSlug: slug,
    };
  }

  if (combo.className === 'Experience') {
    return {
      experienceKey: slug,
      startPrecision: 'year',
      endPrecision: 'year',
    };
  }

  if (combo.className === 'SkillCategory') {
    return {
      categoryKey: slug,
      label,
    };
  }

  if (combo.className === 'SkillGroup') {
    return {
      groupKey: slug,
      label,
    };
  }

  return {
    [combo.createKey ?? combo.labelKey]: label,
  };
}

async function resolveComboValue(
  combo: ComboFieldConfig,
  rawValue: string,
): Promise<AdminRecord> {
  const collection = await getCollection(combo.className);
  const records = (await collection.list({
    limit: 1000,
    where: workspaceResourceWhere(combo.className),
  })) as SmrtObject[];
  const serialized = records.map(serializeRecord);
  const normalizedRawValue = normalizeLabel(rawValue);
  const labels = comboRecordLabels(combo, serialized);
  // A label the picker offered for a look-alike ends in a short id. The other
  // look-alike may have been renamed or removed since the form was rendered,
  // so after the exact pass the id part and the unsuffixed label are matched.
  const offered = /^(.*) · #([^\s·#]{1,8})$/.exec(rawValue);
  // An id or the exact label the picker offered names one record. Only when
  // neither matches does a bare name or unqualified label pick the first
  // record that carries it.
  const existing =
    serialized.find((record) => {
      const id = String(record.id ?? '');
      const value = String(record[combo.valueKey ?? 'id'] ?? id);
      return (
        id === rawValue ||
        value === rawValue ||
        normalizeLabel(labels.get(record) ?? '') === normalizedRawValue
      );
    }) ??
    (offered
      ? serialized.find(
          (record) =>
            String(record.id ?? '').slice(0, 8) === offered[2] &&
            normalizeLabel(comboRecordLabel(combo, record)) ===
              normalizeLabel(offered[1]),
        )
      : undefined) ??
    serialized.find((record) => {
      const value = String(record[combo.valueKey ?? 'id'] ?? record.id ?? '');
      const label = String(record[combo.labelKey] ?? '');
      const displayLabel = comboRecordLabel(combo, record);
      return (
        normalizeLabel(label) === normalizedRawValue ||
        normalizeLabel(displayLabel) === normalizedRawValue ||
        normalizeLabel(value) === normalizedRawValue
      );
    });

  if (existing?.id) return existing;

  // A picker label whose record is gone is never created as a new name.
  if (offered) error(400, `${combo.className} not found: ${rawValue}`);

  if (combo.allowCreate === false) {
    error(400, `${combo.className} not found: ${rawValue}`);
  }

  assertWorkspaceResourceWritable(combo.className);
  const created = await collection.create(
    workspaceResourcePayload(
      combo.className,
      inlineComboPayload(combo, rawValue),
    ),
  );
  await created.save();
  return serializeRecord(created);
}

async function resolveComboFields(
  resource: AdminResource,
  payload: AdminRecord,
): Promise<void> {
  for (const field of resource.fields) {
    if (field.kind !== 'combo' || !field.combo) continue;
    const raw = payload[field.key];
    if (typeof raw !== 'string' || raw.trim() === '') {
      payload[field.key] = '';
      continue;
    }

    const record = await resolveComboValue(field.combo, raw.trim());
    payload[field.key] = String(
      record[field.combo.valueKey ?? 'id'] ?? record.id ?? '',
    );
    if (field.combo.snapshotKey && !payload[field.combo.snapshotKey]) {
      payload[field.combo.snapshotKey] = String(
        record[field.combo.labelKey] ?? raw.trim(),
      );
    }
  }
}

function approvalUserId(payload: AdminRecord): string {
  return typeof payload.approvedByUserId === 'string'
    ? payload.approvedByUserId.trim()
    : '';
}

function hasOwnPayloadKey(payload: AdminRecord, key: string): boolean {
  return Object.hasOwn(payload, key);
}

function dateValue(value: unknown): Date | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value;
  if (typeof value !== 'string' || value.trim() === '') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function submissionMethodFromApplyMethod(value: unknown): string {
  const applyMethod = typeof value === 'string' ? value.trim() : '';
  if (applyMethod === 'platform') return 'job_board';
  if (
    ['company_site', 'email', 'recruiter', 'referral', 'other'].includes(
      applyMethod,
    )
  ) {
    return applyMethod;
  }
  return '';
}

function assertAdminAccountStatusPayload(
  resource: AdminResource,
  payload: AdminRecord,
): void {
  if (
    (resource.className === 'Application' || resource.className === 'Source') &&
    hasOwnPayloadKey(payload, 'accountStatus')
  ) {
    payload.accountStatus = normalizeAccountStatus(payload.accountStatus);
  }
}

function sameStoredValue(submitted: unknown, stored: unknown): boolean {
  if (typeof submitted === 'boolean') {
    return submitted === (stored === true || stored === 1 || stored === '1');
  }
  return String(submitted ?? '') === String(stored ?? '');
}

/**
 * The generic edit form posts every configured field and the update path adds
 * the ownership scope, so a class with a write allow-list (`CandidateProfile`)
 * would reject every submission on fields the owner never touched. A value
 * equal to the stored one is not a write: drop it, and leave any real change
 * to a protected field for the allow-list to reject.
 */
function dropUnchangedProtectedFields(
  resource: AdminResource,
  payload: AdminRecord,
  current: AdminRecord,
): void {
  const allowed = agentWritableFields(resource.className);
  if (!allowed) return;
  for (const key of Object.keys(payload)) {
    if (allowed.includes(key)) continue;
    if (sameStoredValue(payload[key], current[key])) delete payload[key];
  }
}

function normalizeAdminAgentPayload(
  resource: AdminResource,
  payload: AdminRecord,
): void {
  try {
    normalizeAgentWritablePayload(resource.className, payload);
  } catch (cause) {
    if (cause instanceof AgentFieldContractError) {
      error(400, cause.message);
    }
    throw cause;
  }
}

export function assertAdminWorkflowPayload(
  resource: AdminResource,
  payload: AdminRecord,
  user?: AdminActor,
  currentRecord?: AdminRecord | null,
  now = new Date(),
): void {
  if (resource.className !== 'Application') {
    return;
  }

  if (hasOwnPayloadKey(payload, 'materialWriteLock')) {
    error(403, 'Application material-write locks are system-managed.');
  }

  if (hasFinalApplicationApprovalMutation(payload)) {
    error(
      400,
      'Final submission approval must be recorded from the application review page.',
    );
  }
  if (
    applicationSubmissionRequiresDedicatedAction({ currentRecord, payload })
  ) {
    error(400, applicationDedicatedActionMessage({ currentRecord, payload }));
  }

  const hasStatus = hasOwnPayloadKey(payload, 'status');
  const statusValue = hasStatus ? String(payload.status ?? '').trim() : '';
  if (hasStatus) {
    if (statusValue && !toApplicationStatus(statusValue)) {
      error(400, `Invalid application status: ${statusValue}.`);
    }
    payload.status = normalizeApplicationStatus(statusValue);
  }

  let scopeInvalidatedApproval = false;
  if (
    currentRecord &&
    applicationApprovalScopeChanged({ currentRecord, payload })
  ) {
    const currentStatus = currentRecord?.status ?? payload.status;
    if (applicationMaterialsAreLockedOrLeased(currentStatus, currentRecord)) {
      error(
        400,
        'Submitted or closed applications cannot have their approved materials changed.',
      );
    }
    if (applicationApprovalShouldInvalidate(currentRecord.status)) {
      payload.status = 'awaiting_user';
      clearApplicationApprovalFields(payload);
      scopeInvalidatedApproval = true;
    }
  }

  const nextStatus =
    hasStatus || scopeInvalidatedApproval
      ? payload.status
      : currentRecord?.status;
  const requiresApproval = applicationStatusRequiresApproval(nextStatus);
  const approvedByUserId = approvalUserId(payload);
  const isSubmitted = toApplicationStatus(nextStatus) === 'submitted';

  if (requiresApproval || approvedByUserId) {
    if (!user?.id) {
      error(400, 'Application approval requires an authenticated user.');
    }

    if (approvedByUserId && approvedByUserId !== user.id) {
      error(
        400,
        'Application approval requires approvedByUserId matching the authenticated user.',
      );
    }

    payload.approvedByUserId = user.id;
    if (
      !dateValue(payload.approvedAt) &&
      !dateValue(currentRecord?.approvedAt)
    ) {
      payload.approvedAt = now;
    }
  }

  if (hasStatus || scopeInvalidatedApproval) {
    const violation = validateApplicationStatusTransition({
      approvedByUserId:
        payload.approvedByUserId ?? currentRecord?.approvedByUserId,
      currentStatus: currentRecord?.status,
      nextStatus: payload.status,
    });
    if (violation) {
      error(400, violation);
    }
  }

  if (isSubmitted) {
    if (
      !dateValue(payload.submittedAt) &&
      !dateValue(currentRecord?.submittedAt)
    ) {
      payload.submittedAt = now;
    }

    if (!payload.submissionMethod && !currentRecord?.submissionMethod) {
      payload.submissionMethod = submissionMethodFromApplyMethod(
        payload.applyMethod ?? currentRecord?.applyMethod,
      );
    }

    if (!payload.submittedByRole && !currentRecord?.submittedByRole) {
      payload.submittedByRole = currentRecord?.approvedByUserId
        ? 'agent_with_approval'
        : 'owner';
    }

    if (
      payload.submittedByRole === 'owner' &&
      user?.id &&
      !payload.submittedByUserId
    ) {
      payload.submittedByUserId = user.id;
    }

    const submissionViolation = validateSubmittedApplicationPayload({
      currentRecord,
      payload,
      user,
    });
    if (submissionViolation) {
      error(400, submissionViolation);
    }
  }
}

async function assertWorkspaceReferences(
  resource: AdminResource,
  payload: AdminRecord,
): Promise<void> {
  for (const [field, reference] of referenceFieldEntries(resource)) {
    const id = stringRecordValue(payload[field.key]);
    if (!id || !reference.className) continue;
    const ownership = workspaceResourceWhere(reference.className);
    if (!Object.keys(ownership).length) continue;
    const target = await (await getCollection(reference.className)).get(id);
    if (!workspaceRecordAllowed(reference.className, target))
      error(404, 'Referenced record not found in this candidate workspace.');
  }
}

export async function createAdminRecord(
  resource: AdminResource,
  formData: FormData,
  user?: AdminActor,
) {
  assertAdminResourceIsWritable(resource);
  const collection = await getAdminCollection(resource);
  const payload = workspaceResourcePayload(
    resource.className,
    parseResourceForm(resource, formData),
  );
  await resolveComboFields(resource, payload);
  await assertWorkspaceReferences(resource, payload);
  normalizeAdminAgentPayload(resource, payload);
  if (resource.className === 'ResumeAsset') {
    assertAdminResumeAssetIsWritable({}, payload);
  }
  assertAdminAccountStatusPayload(resource, payload);
  assertAdminWorkflowPayload(resource, payload, user);
  const record = await collection.create(payload);
  await record.save();
  if (resource.className === 'Source') {
    await syncSourceSchedule(
      record as unknown as Parameters<typeof syncSourceSchedule>[0],
    );
    await syncSourceAccountTasks(record as unknown as AdminRecord);
  }
  // Candidate-owned application and review-task workflows require a verified
  // profile subject. Generic admin CRUD deliberately has none; the dedicated
  // workflow routes perform these synchronizations inside that authority.
  if (resource.className === 'ResumeVariant') {
    await syncResumeVariantApplicationApprovals(
      String(record.id ?? ''),
      requireCandidateWorkspaceSubject(),
    );
  }
  if (resource.className === 'PreferenceRule') {
    await refreshOpportunityAssessmentProjections({
      subject: requireCandidateWorkspaceSubject(),
    });
  }
  queueResumeRefreshAfterSourceWrite(resource);
  return serializeRecord(record);
}

export async function updateAdminRecord(
  resource: AdminResource,
  formData: FormData,
  user?: AdminActor,
) {
  assertAdminResourceIsWritable(resource);
  const id = String(formData.get('id') ?? '');
  if (!id) {
    error(400, 'Missing record id');
  }

  const collection = await getAdminCollection(resource);
  const record = await collection.get(id);
  if (!record || !workspaceRecordAllowed(resource.className, record)) {
    error(404, 'Record not found');
  }
  if (resource.className === 'ResumeAsset') {
    assertAdminResumeAssetIsWritable(serializeRecord(record));
  }

  const payload = workspaceResourcePayload(
    resource.className,
    parseResourceForm(resource, formData),
  );
  await resolveComboFields(resource, payload);
  await assertWorkspaceReferences(resource, payload);
  dropUnchangedProtectedFields(resource, payload, serializeRecord(record));
  normalizeAdminAgentPayload(resource, payload);
  if (resource.className === 'ResumeAsset') {
    assertAdminResumeAssetIsWritable(serializeRecord(record), payload);
  }
  assertAdminAccountStatusPayload(resource, payload);
  assertAdminWorkflowPayload(resource, payload, user, serializeRecord(record));
  let resumeVariantReservation: Awaited<
    ReturnType<typeof reserveResumeVariantApplicationWrite>
  >['reservation'] = null;
  if (resource.className === 'ResumeVariant') {
    const { reservation, violation } =
      await reserveResumeVariantApplicationWrite(
        id,
        requireCandidateWorkspaceSubject(),
      );
    if (violation) {
      error(409, violation);
    }
    resumeVariantReservation = reservation;
  }
  try {
    if (resource.className === 'Application') {
      if (
        !(await commitApplicationIfCurrent(
          record as unknown as Record<string, unknown>,
          applicationUpdatesFromPayload(payload),
        ))
      ) {
        error(
          409,
          'Application changed before this update could be saved. Reload and review the current application.',
        );
      }
    } else {
      Object.assign(record, payload);
      await record.save();
    }
  } catch (cause) {
    if (resumeVariantReservation) {
      await releaseResumeVariantApplicationWrite(
        resumeVariantReservation,
        requireCandidateWorkspaceSubject(),
      );
    }
    throw cause;
  }
  if (resumeVariantReservation) {
    const release = await releaseResumeVariantApplicationWrite(
      resumeVariantReservation,
      requireCandidateWorkspaceSubject(),
    );
    if (!release.applicationLocksReleased) {
      error(
        409,
        'Resume variant changed, but application materials could not be unlocked. Reload and review the current applications.',
      );
    }
    if (!release.workflowTasksSynced) {
      error(
        500,
        'Resume variant changed, but application review tasks could not be synchronized. Reload and review the current applications.',
      );
    }
  }
  if (resource.className === 'Source') {
    await syncSourceSchedule(
      record as unknown as Parameters<typeof syncSourceSchedule>[0],
    );
    await syncSourceAccountTasks(record as unknown as AdminRecord);
  }
  // See createAdminRecord: generic CRUD must not manufacture an owner for a
  // candidate-owned workflow side effect.
  if (resource.className === 'ResumeVariant') {
    await syncResumeVariantApplicationApprovals(
      id,
      requireCandidateWorkspaceSubject(),
    );
  }
  if (resource.className === 'PreferenceRule') {
    await refreshOpportunityAssessmentProjections({
      subject: requireCandidateWorkspaceSubject(),
    });
  }
  queueResumeRefreshAfterSourceWrite(resource);
  return serializeRecord(record);
}

export async function deleteAdminRecord(
  resource: AdminResource,
  formData: FormData,
) {
  assertAdminResourceIsWritable(resource);
  const id = String(formData.get('id') ?? '');
  if (!id) {
    error(400, 'Missing record id');
  }

  const collection = await getAdminCollection(resource);
  if (resource.className === 'ResumeAsset') {
    const record = await collection.get(id);
    if (!record) {
      error(404, 'Record not found');
    }
    assertAdminResumeAssetIsWritable(serializeRecord(record));
  }
  if (resource.className === 'ResumeVariant') {
    const record = await collection.get(id);
    if (!record) {
      error(404, 'Record not found');
    }

    const violation = await resumeVariantDeleteViolation(
      id,
      requireCandidateWorkspaceSubject(),
    );
    if (violation) {
      error(400, violation);
    }
  }
  const ownedRecord = await collection.get(id);
  if (!workspaceRecordAllowed(resource.className, ownedRecord))
    error(404, 'Record not found');
  const deleted = await collection.delete(id);
  if (!deleted) {
    error(404, 'Record not found');
  }
  if (resource.className === 'Source') {
    await deleteSourceSchedule(id);
  }
  if (resource.className === 'PreferenceRule') {
    await refreshOpportunityAssessmentProjections({
      subject: requireCandidateWorkspaceSubject(),
    });
  }
  queueResumeRefreshAfterSourceWrite(resource);

  return { deleted: true };
}

export { type AdminRecord, DEFAULT_ADMIN_RECORD_PAGE_SIZE };
