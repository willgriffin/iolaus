import { randomUUID } from 'node:crypto';
import {
  executeCollectionReadPlan,
  ObjectRegistry,
  resolveDatabase,
  type SmrtObject,
} from '@happyvertical/smrt-core';
import { getTestDatabase } from '@happyvertical/smrt-core/testing';
import { withTenant } from '@happyvertical/smrt-tenancy';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  assembleResumeSourceFromRecords,
  listPublishedResumeProfiles,
  loadPublishedResumeSource,
  type ResumeSourceRecords,
} from './resume-data.js';
import {
  LEGACY_RESUME_READ_PLAN,
  NORMALIZED_RESUME_READ_PLAN,
} from './resume-read-plans.js';
import { readJobSearchResume } from './resume-webmcp.js';
import './smrt.js';

type TestDatabase = Awaited<ReturnType<typeof getTestDatabase>>;
let requestDatabase: TestDatabase | undefined;

vi.mock('./db.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./db.js')>();
  return {
    ...actual,
    getSmrtOptions: () => {
      if (!requestDatabase)
        throw new Error('Expected the scoped test database.');
      return { db: requestDatabase };
    },
  };
});

vi.mock('./app-config.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./app-config.js')>()),
  isSharedHosted: () => true,
}));

const subject = { tenantId: randomUUID(), userId: randomUUID() };

const postgresUrl = process.env.RESUME_READ_PLAN_TEST_DATABASE_URL?.trim();

const readPlans = [
  ['normalized', NORMALIZED_RESUME_READ_PLAN],
  ['legacy', LEGACY_RESUME_READ_PLAN],
] as const;

const planClassNames = [
  ...new Set(
    readPlans.flatMap(([, plan]) =>
      Object.values(plan).map(([className]) => className),
    ),
  ),
];

function readPlanEntries() {
  return Object.fromEntries(
    readPlans.flatMap(([kind, plan]) =>
      Object.entries(plan).map(([key, [className, orderBy, readLimit]]) => [
        `${kind}:${key}`,
        { className, options: { limit: readLimit ?? 1000, orderBy } },
      ]),
    ),
  );
}

async function createFixtureDatabase(
  options: Parameters<typeof getTestDatabase>[0],
) {
  return await getTestDatabase({
    ...options,
    classes: [...planClassNames, 'ResumeTailoringConfig'],
  });
}

async function assertReadPlansExecute(
  db: Awaited<ReturnType<typeof getTestDatabase>>,
) {
  await expect(
    executeCollectionReadPlan(
      {
        profileLinks: {
          className: 'CandidateProfileLink',
          options: { limit: 1000, orderBy: 'sortOrder ASC' },
        },
      },
      { collectionOptions: { db }, maxConcurrency: 1 },
    ),
  ).rejects.toMatchObject({
    code: 'INVALID_ORDER_BY_SENSITIVE',
    name: 'QueryOrderByError',
  });

  await expect(
    executeCollectionReadPlan(readPlanEntries(), {
      collectionOptions: { db },
      maxConcurrency: 2,
    }),
  ).resolves.toBeDefined();
}

function emptyNormalizedRecords(): ResumeSourceRecords {
  return Object.fromEntries(
    Object.keys(NORMALIZED_RESUME_READ_PLAN).map((key) => [key, []]),
  ) as unknown as ResumeSourceRecords;
}

async function assertProfileLinkProjection(
  db: Awaited<ReturnType<typeof getTestDatabase>>,
) {
  const profiles = await ObjectRegistry.getCollection('CandidateProfile', {
    db,
  });
  const links = await ObjectRegistry.getCollection('CandidateProfileLink', {
    db,
  });

  const primaryProfile = await profiles.create({
    ownerUserId: subject.userId,
    tenantId: subject.tenantId,
    active: true,
    isDefault: true,
    name: 'Published Default',
    profileKey: 'default',
    summary: 'Default summary',
    title: 'Default title',
  });
  const alternateProfile = await profiles.create({
    ownerUserId: subject.userId,
    tenantId: subject.tenantId,
    active: true,
    isDefault: false,
    name: 'Published Alternate',
    profileKey: 'alternate',
    summary: 'Alternate summary',
    title: 'Alternate title',
  });
  const linkIdPrefix = randomUUID().slice(0, -1);
  await links.create({
    ownerUserId: subject.userId,
    tenantId: subject.tenantId,
    id: `${linkIdPrefix}3`,
    href: 'https://example.invalid/default-second',
    label: 'Default second',
    candidateProfileId: primaryProfile.id,
    profileKey: 'default',
    sortOrder: 2,
  });
  await links.create({
    ownerUserId: subject.userId,
    tenantId: subject.tenantId,
    id: `${linkIdPrefix}2`,
    href: 'https://example.invalid/default-first-b',
    label: 'Default first B',
    candidateProfileId: primaryProfile.id,
    profileKey: 'default',
    sortOrder: 1,
  });
  await links.create({
    ownerUserId: subject.userId,
    tenantId: subject.tenantId,
    id: `${linkIdPrefix}1`,
    href: 'https://example.invalid/default-first-a',
    label: 'Default first A',
    candidateProfileId: primaryProfile.id,
    profileKey: 'default',
    sortOrder: 1,
  });
  await links.create({
    ownerUserId: subject.userId,
    tenantId: subject.tenantId,
    href: 'https://example.invalid/alternate',
    label: 'Alternate only',
    candidateProfileId: alternateProfile.id,
    profileKey: 'alternate',
    sortOrder: 0,
  });

  const result = await executeCollectionReadPlan(
    {
      profileLinks: {
        className: 'CandidateProfileLink',
        options: {
          limit: 1001,
          orderBy: 'id ASC',
          where: { tenantId: subject.tenantId },
        },
      },
      profiles: {
        className: 'CandidateProfile',
        options: {
          limit: 1000,
          orderBy: 'profileKey ASC',
          where: { tenantId: subject.tenantId },
        },
      },
    },
    { collectionOptions: { db }, maxConcurrency: 2 },
  );

  const profileLinks = result.profileLinks as Array<
    SmrtObject & { sortOrder: number }
  >;
  expect(profileLinks).toHaveLength(4);
  expect(profileLinks[0]?.sortOrder).toEqual(expect.any(Number));
  expect(profileLinks[0]?.toPublicJSON()).not.toMatchObject({
    href: expect.anything(),
    label: expect.anything(),
    profileKey: expect.anything(),
    sortOrder: expect.anything(),
  });

  const records = emptyNormalizedRecords();
  records.profiles = JSON.parse(JSON.stringify(result.profiles));
  records.profileLinks = JSON.parse(
    JSON.stringify(
      [...profileLinks].sort((a, b) => {
        const difference = Number(a.sortOrder) - Number(b.sortOrder);
        return difference || String(a.id).localeCompare(String(b.id));
      }),
    ),
  );

  const defaultSource = assembleResumeSourceFromRecords(records);
  expect(defaultSource?.profile.links).toEqual([
    {
      href: 'https://example.invalid/default-first-a',
      label: 'Default first A',
    },
    {
      href: 'https://example.invalid/default-first-b',
      label: 'Default first B',
    },
    { href: 'https://example.invalid/default-second', label: 'Default second' },
  ]);
  expect(defaultSource?.profile).not.toHaveProperty('profileKey');
  expect(defaultSource?.profile.links[0]).not.toHaveProperty('sortOrder');

  const alternateSource = assembleResumeSourceFromRecords(records, {
    profileKey: 'alternate',
  });
  expect(alternateSource?.profile.links).toEqual([
    { href: 'https://example.invalid/alternate', label: 'Alternate only' },
  ]);
  expect(JSON.stringify(alternateSource)).not.toContain('Default first A');
}

async function assertCuratedResumeReads(db: TestDatabase) {
  requestDatabase = db;
  const subject = { tenantId: randomUUID(), userId: randomUUID() };
  try {
    const profiles = await ObjectRegistry.getCollection('CandidateProfile', {
      db,
    });
    const configs = await ObjectRegistry.getCollection(
      'ResumeTailoringConfig',
      { db },
    );
    const selectedSubject = await withTenant(subject, async () => {
      const profileId = randomUUID();
      await profiles.create({
        id: profileId,
        ownerUserId: subject.userId,
        tenantId: subject.tenantId,
        active: true,
        email: 'owner@example.invalid',
        name: 'Workspace candidate',
        phone: '+1 555 0101',
        profileKey: 'default',
        title: 'Workspace engineer',
      });
      await configs.create({
        candidateProfileId: profileId,
        ownerUserId: subject.userId,
        tenantId: subject.tenantId,
        configSlug: 'canonical',
        name: 'Workspace tailoring',
      });
      const siblingProfileId = randomUUID();
      await profiles.create({
        id: siblingProfileId,
        ownerUserId: subject.userId,
        tenantId: subject.tenantId,
        active: true,
        name: 'Sibling profile',
        profileKey: 'sibling',
      });
      await configs.create({
        candidateProfileId: siblingProfileId,
        ownerUserId: subject.userId,
        tenantId: subject.tenantId,
        configSlug: 'sibling-only',
        name: 'Sibling tailoring',
      });
      return { ...subject, profileId };
    });

    for (const foreign of [
      {
        tenantId: subject.tenantId,
        userId: randomUUID(),
        key: 'foreign-owner',
      },
      {
        tenantId: randomUUID(),
        userId: subject.userId,
        key: 'foreign-tenant',
      },
    ]) {
      await withTenant(foreign, async () => {
        const profileId = randomUUID();
        await profiles.create({
          id: profileId,
          ownerUserId: foreign.userId,
          tenantId: foreign.tenantId,
          active: true,
          name: foreign.key,
          profileKey: foreign.key,
        });
        await configs.create({
          candidateProfileId: profileId,
          ownerUserId: foreign.userId,
          tenantId: foreign.tenantId,
          configSlug: foreign.key,
          name: foreign.key,
        });
      });
    }

    await withTenant(selectedSubject, async () => {
      const result = await readJobSearchResume(
        { tailoring: 'canonical' },
        selectedSubject,
      );
      expect(result.profile).toEqual({
        name: 'Workspace candidate',
        summary: '',
        title: 'Workspace engineer',
      });
      expect(result.profiles.map(({ key }) => key)).toEqual(['default']);
      expect(result.tailoring.source).toBe('stored');
      expect(result.tailoring.available.map(({ slug }) => slug)).toEqual([
        'canonical',
      ]);
      expect(JSON.stringify(result)).not.toContain('owner@example.invalid');
      expect(JSON.stringify(result)).not.toContain('+1 555 0101');

      for (const profileKey of ['foreign-owner', 'foreign-tenant', 'sibling']) {
        await expect(
          readJobSearchResume({ profileKey }, selectedSubject),
        ).rejects.toMatchObject({ status: 404 });
      }
    });

    await expect(listPublishedResumeProfiles()).resolves.toEqual([]);
    await expect(loadPublishedResumeSource()).resolves.toMatchObject({
      profile: { email: '', name: '' },
    });
  } finally {
    requestDatabase = undefined;
  }
}

describe('published resume SMRT read plans (SQLite)', () => {
  it('executes every normalized and legacy ordering term through the real collection executor', async () => {
    const db = await createFixtureDatabase({ type: 'sqlite' });
    try {
      await withTenant(subject, async () => {
        await assertReadPlansExecute(db);
        await assertProfileLinkProjection(db);
      });
    } finally {
      await db.close?.();
    }
  });

  it('returns the verified candidate resume and tailoring with contact data removed', async () => {
    const db = await createFixtureDatabase({ type: 'sqlite' });
    try {
      await assertCuratedResumeReads(db);
    } finally {
      await db.close?.();
    }
  });
});

describe.runIf(Boolean(postgresUrl))(
  'published resume SMRT read plans (PostgreSQL)',
  () => {
    let db: Awaited<ReturnType<typeof getTestDatabase>>;

    beforeAll(async () => {
      if (!postgresUrl)
        throw new Error('RESUME_READ_PLAN_TEST_DATABASE_URL is required.');
      const parsed = new URL(postgresUrl);
      const databaseName = parsed.pathname.replace(/^\/+/, '');
      if (
        !['localhost', '127.0.0.1', '::1'].includes(parsed.hostname) ||
        !databaseName.includes('resume_read_plan_test')
      ) {
        throw new Error(
          'PostgreSQL read-plan integration requires a local resume_read_plan_test database.',
        );
      }
      const database = await resolveDatabase(
        { type: 'postgres', url: postgresUrl },
        { dbid: `resume-read-plan-${randomUUID()}` },
      );
      db = await createFixtureDatabase({ db: database, type: 'postgres' });
    });

    afterAll(async () => {
      await db?.close?.();
    });

    it('preserves the same guarded read-plan and published-link semantics', async () => {
      await withTenant(subject, async () => {
        await assertReadPlansExecute(db);
        await assertProfileLinkProjection(db);
      });
    });
    it('returns the verified candidate resume and tailoring with contact data removed', async () => {
      await assertCuratedResumeReads(db);
    });
  },
);
