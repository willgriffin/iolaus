// MUST be first: hydrate dependency manifests before any @happyvertical model
// package is imported below, so their classes register with complete schemas
// under tsx (no build scanner). See manifest-preload.ts for the full rationale.
import '../src/lib/server/manifest-preload.js';
// A manifest supplies field definitions but does not evaluate model modules.
// Evaluate the ingestion closure before the schema diff so its private intake
// tables become registered migration candidates in standalone `tsx` scripts.
import '@happyvertical/smrt-ingestion/models';
// Private chat tables are declared through public metadata-only registration.
import '../src/lib/server/deployment/register-schemas.js';
import {
  ObjectRegistry,
  generateSchemaDiff,
  getSQLFromDiff,
  hasActionableChanges,
  migratePostgresSystemTimestamps,
  resolveDatabase,
} from '@happyvertical/smrt-core';
import {
  getDDLStrategy,
  planForeignKeyCreation,
} from '@happyvertical/smrt-core/schema';
import {
  MigrationTracker,
  createMigrationDefinition,
  generateMigrationTimestamp,
  collectMigrateRecordInput,
  decideMigrationRun,
  recordSuccessfulMigrate,
} from '@happyvertical/smrt-core/migrations';
import { randomUUID } from 'node:crypto';
import {
  MembershipCollection,
  RoleCollection,
  SessionCollection,
  TenantCollection,
  UserCollection,
  UsersOAuthAccessTokenRevocationCollection,
  UsersOAuthAuthorizationCodeCollection,
  UsersOAuthAuthorizationCollection,
  UsersOAuthClientCollection,
  UsersOAuthRefreshFamilyCollection,
  UsersOAuthRefreshGrantCollection,
} from '@happyvertical/smrt-users';
import { PlaceCollection, PlaceTypeCollection } from '@happyvertical/smrt-places';
import {
  FactCollection,
  FactContentCollection,
  FactEvidenceCollection,
  FactSourceCollection,
  FactSubjectCollection,
  FactTagCollection,
} from '@happyvertical/smrt-facts';
import {
  OidcIdentityCollection,
  ProfileCollection,
  ProfileRelationshipCollection,
  ProfileRelationshipTypeCollection,
  ProfileTypeCollection,
} from '@happyvertical/smrt-profiles';
import { SmrtJobCollection, SmrtJobEventCollection } from '@happyvertical/smrt-jobs';
import { TagCollection } from '@happyvertical/smrt-tags';
import { adminResources } from '../src/lib/admin/resources.js';
import { getDbConfig, getSmrtOptions } from '../src/lib/server/db.js';
import { seedSystemRolesWithPermissions } from '../src/lib/server/role-permissions.js';
import { ensureOpportunityIntelligenceJobDedupe } from '../src/lib/server/opportunity-intelligence-job-schema.js';
import {
  ensureOpportunityIntelligenceControl,
  ensureOpportunityIntelligenceGovernanceSchema,
} from '../src/lib/server/opportunity-intelligence-governance.js';
import { ensureSourceScheduleTable } from '../src/lib/server/source-schedules.js';
import { getCollection } from '../src/lib/server/smrt.js';
import { releaseIntegrityTextBridges } from '../src/lib/server/integrity-text-bridge.js';

export const smrtNativeBackfillVersion = '20260525_smrt_native_employment_backfill';
export const resumeAdminBackfillVersion = '20260525_resume_admin_backfill';
export const resumeSourceBackfillVersion = '20260526_resume_source_model_backfill';

type SmrtDatabase = Awaited<ReturnType<typeof resolveDatabase>>;

const smrtDatabaseMigrationLockId = '@willgriffin/iolaus-site:smrt-database-migration';
/** How long a migration waits for another one to finish. */
const smrtDatabaseMigrationLockWaitMs = 120_000;
/** How often a waiting migration asks for the lock again. */
const smrtDatabaseMigrationLockPollMs = 1_000;

function getStatementsFromDiff(diff: Awaited<ReturnType<typeof generateSchemaDiff>>): string[] {
  const statements: string[] = [];
  const strategy = getDDLStrategy('postgres');
  const tablePlan = planForeignKeyCreation(diff.added_tables, strategy.engine);

  for (const schema of tablePlan.schemas) {
    statements.push(strategy.generateCreateTable(schema));
    statements.push(...strategy.generateIndexes(schema));
    statements.push(...strategy.generateTriggers(schema));
  }

  statements.push(...tablePlan.deferredStatements);
  statements.push(...getSQLFromDiff(diff));
  return statements.filter((statement) => statement.trim().length > 0);
}

/** The framework's marker on index DDL it only runs in an atomic migration. */
const nullEqualIndexMarker = '-- smrt:null-equal-conflict-index';

/**
 * A rolling migration cannot build a NULL-equal unique index, because it builds
 * indexes concurrently and the framework requires that one to be atomic. The
 * restriction protects tables in use. A table this migration creates is empty
 * and, without foreign keys, touches no other table, so creating it with its
 * indexes in one transaction blocks nothing. Every other statement, including a
 * NULL-equal index on an existing table, stays in the rolling set.
 */
export function separateAtomicNewTables(
  statements: string[],
  addedTables: Awaited<ReturnType<typeof generateSchemaDiff>>['added_tables'],
): { atomic: string[]; rolling: string[] } {
  const strategy = getDDLStrategy('postgres');
  const pending = new Set(statements);
  const atomic = addedTables.flatMap((schema) => {
    if (schema.foreignKeys?.length || schema.dependencies?.length) return [];
    const own = [
      strategy.generateCreateTable(schema),
      ...strategy.generateIndexes(schema),
      ...strategy.generateTriggers(schema),
    ].filter((statement) => pending.has(statement));
    return own.some((statement) =>
      statement.trimStart().startsWith(nullEqualIndexMarker),
    )
      ? own
      : [];
  });
  const separated = new Set(atomic);
  return {
    atomic,
    rolling: statements.filter((statement) => !separated.has(statement)),
  };
}

export interface SmrtDatabaseMigrationLockWait {
  /** Give up after this long. */
  waitMs?: number;
  /** Ask again this often. */
  pollMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Serialize complete startup schema work across deployment replicas.
 *
 * MigrationTracker deliberately runs PostgreSQL concurrent-index DDL outside
 * a transaction, so this uses the upstream SQL adapter's pinned session API
 * and a session advisory lock rather than a transaction-scoped lock. The
 * session is released in all cases, which releases the advisory lock even if
 * this process cannot explicitly unlock it.
 *
 * A migration that has to wait asks for the lock again every second and is
 * idle in between. It must not wait inside one blocking `pg_advisory_lock`
 * statement: a running statement holds a snapshot, and `CREATE INDEX
 * CONCURRENTLY` in the migration that holds the lock waits for every older
 * snapshot to end. The waiter's would not end until it got the lock, so the
 * index build timed out whenever another replica was waiting.
 */
export async function withSmrtDatabaseMigrationLock<T>(
  work: (database: SmrtDatabase) => Promise<T>,
  db?: SmrtDatabase,
  wait: SmrtDatabaseMigrationLockWait = {},
): Promise<T> {
  const database = db ?? (await resolveDatabase(getDbConfig()));
  if (typeof database.acquireSession !== 'function') {
    throw new Error(
      'SMRT database migration requires a PostgreSQL adapter with pinned-session support.',
    );
  }

  const waitMs = wait.waitMs ?? smrtDatabaseMigrationLockWaitMs;
  const pollMs = wait.pollMs ?? smrtDatabaseMigrationLockPollMs;
  const now = wait.now ?? Date.now;
  const sleep =
    wait.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  const session = await database.acquireSession();
  try {
    const deadline = now() + waitMs;
    for (;;) {
      const result = await session.query(
        'SELECT pg_try_advisory_lock(hashtext($1)) AS acquired',
        [smrtDatabaseMigrationLockId],
      );
      const [row] = (result?.rows ?? []) as { acquired?: unknown }[];
      if (row?.acquired === true) break;
      const remaining = deadline - now();
      if (remaining <= 0) {
        throw new Error(
          `Timed out after ${Math.round(waitMs / 1000)}s waiting for the SMRT database migration lock: another migration is still running.`,
        );
      }
      await sleep(Math.min(pollMs, remaining));
    }
    return await work(database);
  } finally {
    await session.release();
  }
}

/**
 * Bring legacy SMRT system timestamps forward before migration schema
 * inspection or collection bootstrap. The upstream migration is atomic and
 * idempotent, so calling it at both mutation entry points is safe. Production
 * was audited with a UTC PostgreSQL session before selecting this explicit
 * legacy timezone.
 */
export async function prepareSmrtDatabaseCompatibility(
  db?: SmrtDatabase,
): Promise<SmrtDatabase> {
  const database = db ?? (await resolveDatabase(getDbConfig()));
  await migratePostgresSystemTimestamps(database, { legacyTimezone: 'UTC' });
  return database;
}

export async function getPendingSchemaStatements(db?: SmrtDatabase) {
  const database = db ?? (await resolveDatabase(getDbConfig()));
  const schemas = ObjectRegistry.getAllSchemasAsDefinitions();
  const diff = await generateSchemaDiff(database, schemas);
  const statements = getStatementsFromDiff(diff);

  return {
    db: database,
    diff,
    schemaCount: Object.keys(schemas).length,
    statements,
    hasChanges: hasActionableChanges(diff),
  };
}

/**
 * Refuse before any DDL when this process did not load every table of the
 * build, or loaded a different definition. The production build would refuse
 * the database afterwards, with the schema already changed.
 */
export function assertPlanCoversBuild(): void {
  const { build, fingerprint } = collectMigrateRecordInput();
  if (!build?.fingerprint || build.fingerprint === fingerprint) return;
  const missing = build.unloaded
    .map(({ packageName, tables }) => `${packageName} (${tables.join(', ')})`)
    .join('; ');
  throw new Error(
    `The migration does not plan the schema this build expects.${missing ? ` Not loaded: ${missing}.` : ' The installed packages differ from the build.'}`,
  );
}

/**
 * Name the differences that the framework will not change by itself, such as a
 * column whose stored type cannot be converted. They produce no DDL, so they
 * were silent. They do not stop the migration: a deployment may have run with
 * one for a long time, and refusing would take its workers down.
 */
function reportUnresolvedSchemaDrift(
  diff: Awaited<ReturnType<typeof generateSchemaDiff>>,
): void {
  const { stops } = decideMigrationRun({
    changes: diff.changes ?? [],
    engine: 'postgres',
  });
  for (const stop of stops) {
    console.warn(`Schema difference needs manual repair: ${stop.message}`);
  }
}

export async function migrateSmrtDatabase(
  db?: SmrtDatabase,
  options: { maintenanceWindow?: boolean } = {},
) {
  assertPlanCoversBuild();
  const database = await prepareSmrtDatabaseCompatibility(db);
  const pending = await getPendingSchemaStatements(database);
  reportUnresolvedSchemaDrift(pending.diff);
  if (!pending.hasChanges || pending.statements.length === 0) {
    await recordSuccessfulMigrate(pending.db);
    return { ...pending, applied: false, bridgeReleases: [], results: [] };
  }

  // SMRT 0.44.0 converges legacy `text` id columns to `uuid` before it
  // provisions dependent foreign keys (smrt#2611). PostgreSQL refuses that
  // conversion while this application's own stored generated `text` bridge
  // column depends on the id column, so release the bridge first; the guards
  // that own it rebuild it after this migration, inside the same advisory lock.
  const bridgeReleases = await releaseIntegrityTextBridges(
    pending.db,
    pending.statements,
  );

  const timestamp = generateMigrationTimestamp();
  const apply = async (
    name: string,
    statements: string[],
    atomic: boolean,
  ) => {
    if (statements.length === 0) return [];
    const tracker = new MigrationTracker({
      db: pending.db,
      // Native NULL-equal conflict DDL requires an explicit atomic maintenance
      // window. Existing index replacement remains the separate upstream
      // migrateNullEqualIndexes operation with its catalog/dependency preflight.
      useConcurrentIndexes: !atomic,
    });
    const applied = await tracker.applyAll(
      [
        createMigrationDefinition(`${timestamp}_${name}`, statements, [], {
          description: 'Synchronize SMRT object schemas',
          packageName: '@willgriffin/iolaus-site',
          version: '0.1.0',
        }),
      ],
      { postgresSafe: !atomic, reconcile: true },
    );
    const failed = applied.find((result) => !result.success);
    if (failed) {
      throw failed.error instanceof Error
        ? failed.error
        : new Error(String(failed.error ?? `Migration ${failed.name} failed`));
    }
    return applied;
  };

  const { atomic, rolling } = options.maintenanceWindow
    ? { atomic: pending.statements, rolling: [] }
    : separateAtomicNewTables(pending.statements, pending.diff.added_tables);
  const results = [
    ...(await apply(
      options.maintenanceWindow ? 'smrt_schema_sync' : 'smrt_new_tables',
      atomic,
      true,
    )),
    ...(await apply('smrt_schema_sync', rolling, false)),
  ];

  // A production build refuses its first query until the database records that
  // this build's schema was applied. The backfills that follow run queries, so
  // the record belongs here, not at the end of the migration script.
  await recordSuccessfulMigrate(pending.db);
  return { ...pending, applied: true, bridgeReleases, results };
}

export async function initializeSmrtCollections(db?: SmrtDatabase): Promise<string[]> {
  await prepareSmrtDatabaseCompatibility(db);
  const options = getSmrtOptions();
  const initialized: string[] = [];

  await getCollection('CliAuthRequest');
  initialized.push('CliAuthRequest');

  // Data-surface action state. Neither object is an admin resource -- both are
  // deliberately absent from every generated surface -- so their tables only
  // exist if the migration asks for their collections explicitly.
  for (const className of [
    'DataSurfaceIdempotencyRecord',
    'DataSurfacePreviewToken',
    // Private assistant-turn reservations are not generated resources. The
    // table is still part of the native manifest migration so idempotency and
    // accounting state survive a process restart.
    'AdminAssistantTurn',
    // Per-user hosted AI spend ledger and operator cap overrides.
    'AiUserBudget',
    'AiUserSpendEntry',
    // Operator-managed invite allowlist for shared hosted workspaces.
    'HostedInvite',
    // Non-PII audit trail of hosted account deletions.
    'AccountDeletionRecord',
    'ResumeImportWriteOperation',
    'SkillTerm',
    'OpportunityAnalysis',
    'OpportunitySkill',
    'MatchModel',
    'RequirementEvidenceDecision',
  ]) {
    await getCollection(className);
    initialized.push(className);
  }

  for (const className of [
    'OpportunityIntelligenceControl',
    'OpportunityIntelligenceRequest',
    'OpportunityIntelligenceResult',
  ]) {
    await getCollection(className);
    initialized.push(className);
  }

  for (const resource of adminResources) {
    await getCollection(resource.className);
    initialized.push(resource.className);
  }

  const users = await UserCollection.create(options);
  const tenants = await TenantCollection.create(options);
  const memberships = await MembershipCollection.create(options);
  const sessions = await SessionCollection.create(options);
  // OAuth state is deliberately absent from generated CRUD surfaces. Prepare
  // its durable tables under the migration owner before serving account links.
  for (const create of [
    () => UsersOAuthClientCollection.create(options),
    () => UsersOAuthAuthorizationCodeCollection.create(options),
    () => UsersOAuthRefreshGrantCollection.create(options),
    () => UsersOAuthRefreshFamilyCollection.create(options),
    () => UsersOAuthAccessTokenRevocationCollection.create(options),
    () => UsersOAuthAuthorizationCollection.create(options),
  ]) {
    const oauthCollection = await create();
    initialized.push(oauthCollection.constructor.name);
  }
  const roles = await RoleCollection.create(options);
  const profiles = await ProfileCollection.create(options);
  const profileTypes = await ProfileTypeCollection.create(options);
  const profileRelationships = await ProfileRelationshipCollection.create(options);
  const profileRelationshipTypes = await ProfileRelationshipTypeCollection.create(options);
  const oidcIdentities = await OidcIdentityCollection.create(options);
  const tags = await TagCollection.create(options);
  const places = await PlaceCollection.create(options);
  const placeTypes = await PlaceTypeCollection.create(options);
  const facts = await FactCollection.create(options);
  const factSources = await FactSourceCollection.create(options);
  const factEvidences = await FactEvidenceCollection.create(options);
  const factSubjects = await FactSubjectCollection.create(options);
  const factContents = await FactContentCollection.create(options);
  const factTags = await FactTagCollection.create(options);
  const smrtJobs = await SmrtJobCollection.create(options);
  const smrtJobEvents = await SmrtJobEventCollection.create(options);

  await seedSystemRolesWithPermissions(roles);
  await seedEmploymentProfileTypes(profileTypes);
  await seedEmploymentRelationshipTypes(profileRelationshipTypes);
  await seedEmploymentTagContexts(tags);
  await seedEmploymentPlaceTypes(placeTypes);
  await ensureSourceScheduleTable();
  // Migration supplies its owner connection so this creates or repairs the
  // physical guard before runtime roles are activated. Runtime callers only
  // attest the guard and never issue DDL.
  await ensureOpportunityIntelligenceJobDedupe(db);
  await ensureOpportunityIntelligenceGovernanceSchema();
  await ensureOpportunityIntelligenceControl();

  initialized.push(
    users.constructor.name,
    tenants.constructor.name,
    memberships.constructor.name,
    sessions.constructor.name,
    roles.constructor.name,
    profiles.constructor.name,
    profileTypes.constructor.name,
    profileRelationships.constructor.name,
    profileRelationshipTypes.constructor.name,
    oidcIdentities.constructor.name,
    tags.constructor.name,
    places.constructor.name,
    placeTypes.constructor.name,
    facts.constructor.name,
    factSources.constructor.name,
    factEvidences.constructor.name,
    factSubjects.constructor.name,
    factContents.constructor.name,
    factTags.constructor.name,
    smrtJobs.constructor.name,
    smrtJobEvents.constructor.name,
    '_smrt_agent_schedules',
  );

  return initialized;
}

export async function isSmrtNativeBackfillApplied(db: SmrtDatabase): Promise<boolean> {
  const existing = await db.single`
    SELECT 1 FROM _smrt_migrations WHERE version = ${smrtNativeBackfillVersion} LIMIT 1
  `;
  return Boolean(existing);
}

export async function recordSmrtNativeBackfillApplied(db: SmrtDatabase): Promise<void> {
  await db.execute`
    INSERT INTO _smrt_migrations (id, version, description)
    VALUES (${randomUUID()}, ${smrtNativeBackfillVersion}, ${'SMRT-native employment search data backfill'})
    ON CONFLICT(version) DO NOTHING
  `;
}

export async function isResumeAdminBackfillApplied(db: SmrtDatabase): Promise<boolean> {
  const existing = await db.single`
    SELECT 1 FROM _smrt_migrations WHERE version = ${resumeAdminBackfillVersion} LIMIT 1
  `;
  return Boolean(existing);
}

export async function recordResumeAdminBackfillApplied(db: SmrtDatabase): Promise<void> {
  await db.execute`
    INSERT INTO _smrt_migrations (id, version, description)
    VALUES (${randomUUID()}, ${resumeAdminBackfillVersion}, ${'Resume admin source data backfill'})
    ON CONFLICT(version) DO NOTHING
  `;
}

export async function isResumeSourceBackfillApplied(db: SmrtDatabase): Promise<boolean> {
  const existing = await db.single`
    SELECT 1 FROM _smrt_migrations WHERE version = ${resumeSourceBackfillVersion} LIMIT 1
  `;
  return Boolean(existing);
}

export async function recordResumeSourceBackfillApplied(db: SmrtDatabase): Promise<void> {
  await db.execute`
    INSERT INTO _smrt_migrations (id, version, description)
    VALUES (${randomUUID()}, ${resumeSourceBackfillVersion}, ${'Resume source model backfill'})
    ON CONFLICT(version) DO NOTHING
  `;
}

async function seedEmploymentProfileTypes(profileTypes: ProfileTypeCollection) {
  for (const profileType of [
    { slug: 'person', name: 'Person', description: 'Human profile.' },
    { slug: 'organization', name: 'Organization', description: 'Company or organization profile.' },
    { slug: 'agent', name: 'Agent', description: 'Agent or automation profile.' },
  ]) {
    await profileTypes.getOrCreateBySlug(profileType.slug, {
      name: profileType.name,
      description: profileType.description,
    });
  }
}

async function seedEmploymentTagContexts(tags: TagCollection) {
  for (const context of [
    'skill',
    'domain',
    'role',
    'industry',
    'decision_reason',
    'preference',
    'source',
    'credential',
  ]) {
    // getOrCreate persists a new tag; re-saving an existing one is a no-op
    // rewrite on every migrate (#286).
    await tags.getOrCreate(context, context);
  }
}

async function seedEmploymentRelationshipTypes(
  relationshipTypes: ProfileRelationshipTypeCollection,
) {
  for (const relationshipType of [
    { slug: 'works_at', name: 'Works At' },
    { slug: 'founder_of', name: 'Founder Of' },
    { slug: 'recruiter_for', name: 'Recruiter For' },
    { slug: 'hiring_manager_at', name: 'Hiring Manager At' },
    { slug: 'contact_for', name: 'Contact For' },
  ]) {
    await relationshipTypes.getOrCreateBySlug(relationshipType.slug, {
      name: relationshipType.name,
      reciprocal: false,
    });
  }
}

async function seedEmploymentPlaceTypes(placeTypes: PlaceTypeCollection) {
  for (const placeType of [
    { slug: 'country', name: 'Country' },
    { slug: 'region', name: 'Region' },
    { slug: 'city', name: 'City' },
    { slug: 'metro', name: 'Metro' },
    { slug: 'remote_region', name: 'Remote Region' },
  ]) {
    await placeTypes.getOrCreate(placeType.slug, placeType.name);
  }
}
