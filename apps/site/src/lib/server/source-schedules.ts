import { randomUUID } from 'node:crypto';
import { AgentScheduleCollection } from '@happyvertical/smrt-agents';
import type { SmrtObject } from '@happyvertical/smrt-core';
import { resolveDatabase } from '@happyvertical/smrt-core';
import {
  type SmrtJob,
  SmrtJobCollection,
  type SmrtJobData,
} from '@happyvertical/smrt-jobs';
import { getAppConfig } from './app-config.js';
import { getDbConfig, getSmrtOptions } from './db.js';
import {
  SCHEDULED_SOURCE_QUEUE,
  SOURCE_CRAWL_QUEUE,
  SOURCE_CRAWL_TIMEOUT_MS,
} from './job-queues.js';
import {
  type RuntimeWorkspaceSubject,
  withRuntimeWorkspaceSubject,
} from './job-workspace-subject.js';
import type { SourceLike } from './opportunity-source-crawler.js';
import { getCollection } from './smrt.js';
import { captureSourceCrawlOperator } from './source-crawl-operator.js';
import { assertActiveOperableRootSource } from './source-provenance.js';
import { getCurrentWorkspaceSubject } from './workspace-subject.js';

export { SCHEDULED_SOURCE_QUEUE, SOURCE_CRAWL_QUEUE, SOURCE_CRAWL_TIMEOUT_MS };

export const SOURCE_JOB_OBJECT_TYPE = '@willgriffin/iolaus-site:Source';
export const SOURCE_CRAWL_METHOD = 'crawl';

export const refreshCadences = [
  'daily',
  'weekly',
  'monthly',
  'ad_hoc',
] as const;
export type RefreshCadence = (typeof refreshCadences)[number];

type SmrtDatabase = Awaited<ReturnType<typeof resolveDatabase>>;

export interface SourceScheduleRecord {
  id: string;
  agentType: string;
  agentId: string;
  cron: string | null;
  enabled: boolean;
  method: string;
  methodArgs: Record<string, unknown>;
  nextRun: Date | null;
  status: 'active' | 'inactive';
}

export interface SyncSourceScheduleOptions {
  db?: SmrtDatabase;
  now?: Date;
  saveSource?: boolean;
  /** Server-captured operator authority; never accepted from client input. */
  runtimeWorkspaceSubject?: RuntimeWorkspaceSubject;
}

export interface SyncAllSourceSchedulesSummary {
  disabled: number;
  enabled: number;
  total: number;
}

export interface EnqueueSourceCrawlOptions {
  collection?: {
    create: (data: SmrtJobData) => Promise<SmrtJob>;
  };
  now?: Date;
  reason?: string;
  sourceCollection?: {
    get: (id: string) => Promise<unknown | null | undefined>;
  };
}

export interface SourceCrawlJobArgs extends Record<string, unknown> {
  runtimeWorkspaceSubject?: RuntimeWorkspaceSubject;
  includeGeneric?: boolean;
  limit?: number;
  reason?: string;
  sourceCrawlId?: string;
}

interface ScheduleSource extends SourceLike {
  refreshCadence?: unknown;
  nextCheckAt?: Date | string | null;
  save?: () => Promise<unknown>;
}

interface SourceListCollection {
  list: (options: { limit: number; offset?: number }) => Promise<unknown[]>;
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function sourceKey(source: Pick<SourceLike, 'id' | 'name'>): string {
  return stringValue(source.id) || stringValue(source.name) || 'source';
}

function stableHash(value: string): number {
  let hash = 2166136261;
  for (const character of value) {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function cronPartMatches(part: string, value: number): boolean {
  return part === '*' || Number(part) === value;
}

function cronMatchesDate(cron: string, date: Date): boolean {
  const [minute, hour, dayOfMonth, month, dayOfWeek] = cron.split(/\s+/);
  if (!minute || !hour || !dayOfMonth || !month || !dayOfWeek) return false;

  return (
    cronPartMatches(minute, date.getUTCMinutes()) &&
    cronPartMatches(hour, date.getUTCHours()) &&
    cronPartMatches(dayOfMonth, date.getUTCDate()) &&
    cronPartMatches(month, date.getUTCMonth() + 1) &&
    cronPartMatches(dayOfWeek, date.getUTCDay())
  );
}

function startOfNextUtcMinute(date: Date): Date {
  const next = new Date(date);
  next.setUTCSeconds(0, 0);
  next.setUTCMinutes(next.getUTCMinutes() + 1);
  return next;
}

export function normalizeRefreshCadence(value: unknown): RefreshCadence {
  const cadence = stringValue(value).toLowerCase();
  return refreshCadences.includes(cadence as RefreshCadence)
    ? (cadence as RefreshCadence)
    : 'ad_hoc';
}

export function sourceScheduleId(sourceId: string): string {
  // Keep this aligned with SMRT's legacy schedule backfill, which normalizes
  // the former `source-crawl:<uuid>` textual id into this stable slug.
  return `source-crawl-${sourceId}`;
}

export function cronForSourceCadence(
  cadenceValue: unknown,
  source: Pick<SourceLike, 'id' | 'name'>,
): string | null {
  const cadence = normalizeRefreshCadence(cadenceValue);
  if (cadence === 'ad_hoc') return null;

  const hash = stableHash(sourceKey(source));
  const minute = hash % 60;
  const hour = Math.floor(hash / 60) % 24;

  if (cadence === 'daily') return `${minute} ${hour} * * *`;
  if (cadence === 'weekly') return `${minute} ${hour} * * ${hash % 7}`;

  const dayOfMonth = (hash % 28) + 1;
  return `${minute} ${hour} ${dayOfMonth} * *`;
}

export function nextRunForCron(cron: string, now = new Date()): Date {
  const candidate = startOfNextUtcMinute(now);
  const maxMinutes = 60 * 24 * 370;

  for (let index = 0; index < maxMinutes; index += 1) {
    if (cronMatchesDate(cron, candidate)) return new Date(candidate);
    candidate.setUTCMinutes(candidate.getUTCMinutes() + 1);
  }

  throw new Error(`Unable to compute next run for cron: ${cron}`);
}

export function buildSourceSchedule(
  source: ScheduleSource,
  now = new Date(),
  operator?: RuntimeWorkspaceSubject,
): SourceScheduleRecord | null {
  const sourceId = stringValue(source.id);
  if (!sourceId) return null;

  const cron =
    source.isActive !== true ||
    !('sourceRole' in source) ||
    source.sourceRole !== 'root' ||
    ('parentSourceId' in source && Boolean(stringValue(source.parentSourceId)))
      ? null
      : cronForSourceCadence(source.refreshCadence, source);
  const enabled =
    Boolean(cron) &&
    (getAppConfig().workspaceMode !== 'shared' || Boolean(operator));

  return {
    id: sourceScheduleId(sourceId),
    agentType: SOURCE_JOB_OBJECT_TYPE,
    agentId: sourceId,
    cron,
    enabled,
    method: SOURCE_CRAWL_METHOD,
    methodArgs: {
      includeGeneric: true,
      reason: 'scheduled',
      ...(operator ? { runtimeWorkspaceSubject: operator } : {}),
    },
    nextRun: enabled && cron ? nextRunForCron(cron, now) : null,
    status: enabled ? 'active' : 'inactive',
  };
}

export async function ensureSourceScheduleTable(
  db?: SmrtDatabase,
): Promise<void> {
  const database = db ?? (await resolveDatabase(getDbConfig()));
  await AgentScheduleCollection.create({ db: database });
}

async function sourceSchedules(db: SmrtDatabase) {
  return await AgentScheduleCollection.create({ db });
}

async function assertSourceScheduleBackfillApplied(
  db: SmrtDatabase,
  sourceId?: string,
): Promise<void> {
  // Legacy rows can have a NULL or empty slug, which AgentSchedule cannot hydrate.
  // Read only the legacy identity before using collection operations so the
  // supported SMRT backfill remains the sole schema/data repair path.
  const result = sourceId
    ? await db.query(
        "SELECT id FROM _smrt_agent_schedules WHERE agent_id = ? AND agent_type = ? AND method = ? AND (slug IS NULL OR slug = '') LIMIT 1",
        [sourceId, SOURCE_JOB_OBJECT_TYPE, SOURCE_CRAWL_METHOD],
      )
    : await db.query(
        "SELECT id FROM _smrt_agent_schedules WHERE agent_type = ? AND method = ? AND (slug IS NULL OR slug = '') LIMIT 1",
        [SOURCE_JOB_OBJECT_TYPE, SOURCE_CRAWL_METHOD],
      );

  if (result.rows.length > 0) {
    const scheduleId =
      stringValue(result.rows[0]?.id) || 'legacy source schedule';
    throw new Error(
      `Source schedule ${scheduleId} requires SMRT schedule backfill; run smrt db:migrate-agent-schedule-slugs before synchronizing source schedules.`,
    );
  }
}

export async function syncSourceSchedule(
  source: ScheduleSource,
  options: SyncSourceScheduleOptions = {},
): Promise<SourceScheduleRecord | null> {
  const db = options.db ?? (await resolveDatabase(getDbConfig()));
  const schedule = buildSourceSchedule(
    source,
    options.now,
    options.runtimeWorkspaceSubject,
  );
  if (!schedule) return null;

  const schedules = await sourceSchedules(db);
  await assertSourceScheduleBackfillApplied(db, schedule.agentId);
  await schedules.getOrUpsert({
    agentId: schedule.agentId,
    agentType: schedule.agentType,
    context: '',
    cron: schedule.cron ?? '* * * * *',
    enabled: schedule.enabled,
    maxConcurrent: 1,
    method: schedule.method,
    methodArgs: schedule.methodArgs,
    nextRun: schedule.nextRun,
    slug: schedule.id,
    status: schedule.enabled ? 'active' : 'disabled',
    timeout: SOURCE_CRAWL_TIMEOUT_MS,
    timezone: 'UTC',
    ...(options.runtimeWorkspaceSubject
      ? { tenantId: options.runtimeWorkspaceSubject.tenantId }
      : {}),
  });

  // A cadence whose schedule shared mode disables is crawled by the operator
  // crawl-due job, which owns `nextCheckAt`; clearing it here made every such
  // source look due again on each sync (#286). Keep that value, but never later
  // than the cadence's own next run, so a shortened cadence still takes effect.
  // Only a live schedule, or no cadence at all, defines the next check outright.
  let nextCheckAt: Date | string | null = schedule.nextRun;
  if (!schedule.enabled && schedule.cron) {
    const cadenceNext = nextRunForCron(
      schedule.cron,
      options.now ?? new Date(),
    );
    const kept = instantOf(source.nextCheckAt);
    nextCheckAt =
      kept !== null && kept > cadenceNext.getTime()
        ? cadenceNext
        : (source.nextCheckAt ?? null);
  }
  const changed = instantOf(source.nextCheckAt) !== instantOf(nextCheckAt);
  source.nextCheckAt = nextCheckAt;
  // Saving an unchanged source still rewrites its row, appends a change-feed
  // entry and refreshes every search document under it, so skip it (#286).
  if (
    changed &&
    options.saveSource !== false &&
    typeof source.save === 'function'
  ) {
    await source.save();
  }

  return schedule;
}

function instantOf(value: Date | string | null | undefined): number | null {
  if (value == null || value === '') return null;
  const time = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

export async function deleteSourceSchedule(
  sourceId: string,
  options: Pick<SyncSourceScheduleOptions, 'db'> = {},
): Promise<void> {
  const normalizedSourceId = sourceId.trim();
  if (!normalizedSourceId) return;

  const db = options.db ?? (await resolveDatabase(getDbConfig()));
  const schedules = await sourceSchedules(db);
  const schedule = await schedules.get({
    context: '',
    slug: sourceScheduleId(normalizedSourceId),
  });
  if (
    schedule &&
    schedule.agentType === SOURCE_JOB_OBJECT_TYPE &&
    schedule.method === SOURCE_CRAWL_METHOD
  ) {
    await schedule.delete();
  }
}

async function listAllScheduleSources(
  collection: SourceListCollection,
): Promise<ScheduleSource[]> {
  const pageSize = 500;
  const sources: ScheduleSource[] = [];

  for (let offset = 0; ; offset += pageSize) {
    const page = (await collection.list({
      limit: pageSize,
      offset,
    })) as ScheduleSource[];
    sources.push(...page);
    if (page.length < pageSize) break;
  }

  return sources;
}

async function deleteOrphanSourceSchedules(
  sourceIds: string[],
  db: SmrtDatabase,
): Promise<void> {
  const schedules = await sourceSchedules(db);
  const sourceIdsSet = new Set(sourceIds);
  const candidates = await schedules.list({
    where: {
      agentType: SOURCE_JOB_OBJECT_TYPE,
      method: SOURCE_CRAWL_METHOD,
    },
  });
  for (const schedule of candidates) {
    if (!sourceIdsSet.has(stringValue(schedule.agentId)))
      await schedule.delete();
  }
}

export async function syncAllSourceSchedules(
  options: SyncSourceScheduleOptions = {},
): Promise<SyncAllSourceSchedulesSummary> {
  const db = options.db ?? (await resolveDatabase(getDbConfig()));
  await ensureSourceScheduleTable(db);
  await assertSourceScheduleBackfillApplied(db);
  const collection = await getCollection('Source');
  const sources = await listAllScheduleSources(
    collection as unknown as SourceListCollection,
  );
  const sourceIds = new Set<string>();
  const summary: SyncAllSourceSchedulesSummary = {
    disabled: 0,
    enabled: 0,
    total: 0,
  };

  for (const source of sources) {
    const sourceId = stringValue(source.id);
    if (sourceId) sourceIds.add(sourceId);
    const schedule = await syncSourceSchedule(source, { ...options, db });
    if (!schedule) continue;
    summary.total += 1;
    if (schedule.enabled) summary.enabled += 1;
    else summary.disabled += 1;
  }

  await deleteOrphanSourceSchedules(Array.from(sourceIds), db);
  return summary;
}

async function assertSourceExists(
  sourceId: string,
  options: Pick<EnqueueSourceCrawlOptions, 'sourceCollection'>,
): Promise<void> {
  const sourceCollection =
    options.sourceCollection ?? (await getCollection('Source'));
  const source = await sourceCollection.get(sourceId);
  if (!source) {
    throw new Error('Source not found.');
  }
  assertActiveOperableRootSource(
    source as Parameters<typeof assertActiveOperableRootSource>[0],
  );
}

export async function enqueueSourceCrawl(
  sourceId: string,
  args: SourceCrawlJobArgs = {},
  options: EnqueueSourceCrawlOptions = {},
): Promise<SmrtJob> {
  const normalizedSourceId = sourceId.trim();
  if (!normalizedSourceId) throw new Error('Source id is required.');
  await assertSourceExists(normalizedSourceId, options);

  const requestSubject = getCurrentWorkspaceSubject();
  let jobArgs: SourceCrawlJobArgs = {
    includeGeneric: true,
    ...args,
    reason: options.reason ?? args.reason ?? 'manual',
  };
  if (getAppConfig().workspaceMode === 'shared' || requestSubject) {
    captureSourceCrawlOperator();
    jobArgs = withRuntimeWorkspaceSubject(jobArgs);
  } else if ('runtimeWorkspaceSubject' in args) {
    throw new Error(
      'Source crawl ownership must be captured from a verified operator.',
    );
  }

  const collection =
    options.collection ??
    (await SmrtJobCollection.create({
      ...getSmrtOptions(),
    }));
  const job = await collection.create({
    args: jobArgs,
    ...(jobArgs.runtimeWorkspaceSubject
      ? { tenantId: jobArgs.runtimeWorkspaceSubject.tenantId }
      : {}),
    // LLM-backed crawls are intentionally one-shot. Operators must inspect the
    // failed run and explicitly requeue it to incur another provider attempt.
    maxAttempts: 1,
    method: SOURCE_CRAWL_METHOD,
    objectId: normalizedSourceId,
    objectType: SOURCE_JOB_OBJECT_TYPE,
    priority: 75,
    queue: SOURCE_CRAWL_QUEUE,
    runAt: options.now ?? new Date(),
    timeout: SOURCE_CRAWL_TIMEOUT_MS,
  });

  if (!('id' in job) || !job.id) {
    (job as SmrtObject).id = randomUUID();
  }

  await job.save();
  return job as SmrtJob;
}

export function isSourceCrawlEnqueueError(cause: unknown): cause is Error {
  if (!(cause instanceof Error)) return false;
  return (
    cause.message === 'Source id is required.' ||
    cause.message === 'Source not found.' ||
    cause.message.includes('not an explicitly classified root source') ||
    cause.message.includes('not explicitly active')
  );
}
