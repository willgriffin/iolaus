import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  owner: vi.fn(),
  assert: vi.fn(),
  resolve: vi.fn(),
  profile: vi.fn(),
  source: vi.fn(),
  project: vi.fn(),
  tailoring: vi.fn(),
  configs: vi.fn(),
  render: vi.fn(),
  write: vi.fn(),
  read: vi.fn(),
  remove: vi.fn(),
  reserve: vi.fn(),
  prepare: vi.fn(),
  getPrepared: vi.fn(),
  publish: vi.fn(),
  unpublish: vi.fn(),
  getOwner: vi.fn(),
  resolvePublic: vi.fn(),
  list: vi.fn(),
  listRevisions: vi.fn(),
}));
vi.mock('@happyvertical/smrt-core', async (original) => ({
  ...(await original<typeof import('@happyvertical/smrt-core')>()),
  resolveDatabase: vi.fn(async () => ({})),
}));
vi.mock('./app-config.js', () => ({
  isSharedHosted: () => true,
  publicProfilesEnabled: () =>
    process.env.IOLAUS_PUBLIC_PROFILES_ENABLED === 'true',
}));
vi.mock('./db.js', () => ({ getDbConfig: () => ({}) }));
vi.mock('./owner-principal.js', () => ({ runAsOwner: mocks.owner }));
vi.mock('./workspace-workflow-capabilities.js', () => ({
  workspaceWorkflowOperation: () => ({
    collection: 'workflow',
    action: 'public-profile.manage',
  }),
}));
vi.mock('./workspace-subject.js', () => ({
  workspaceSubjectFromLocals: () => ({ userId: 'owner', tenantId: 'tenant' }),
  resolveWorkspaceSubjectForProfile: mocks.resolve,
}));
vi.mock('./private-workspace.js', () => ({
  candidateProfileWhere: () => ({ tenantId: 'tenant', ownerUserId: 'owner' }),
  getPrivateRecord: mocks.profile,
}));
vi.mock('./resume-data.js', () => ({
  loadAdminResumeSource: mocks.source,
  getResumeTailoringConfig: mocks.tailoring,
}));
vi.mock('./public-profile-render.js', () => ({
  projectPublicProfileSnapshot: mocks.project,
  renderPublicProfilePdf: mocks.render,
}));
vi.mock('./resume-files.js', () => ({
  getResumeFilesystem: async () => ({
    write: mocks.write,
    read: mocks.read,
    delete: mocks.remove,
  }),
}));
vi.mock('./smrt.js', () => ({
  getCollection: async (name: string) => ({
    list: name === 'ResumeTailoringConfig' ? mocks.configs : mocks.list,
  }),
}));
vi.mock('./public-profile-store.js', () => ({
  createPublicProfileStore: () => ({
    listRevisions: mocks.listRevisions,
    reserve: mocks.reserve,
    prepare: mocks.prepare,
    getPrepared: mocks.getPrepared,
    publish: mocks.publish,
    unpublish: mocks.unpublish,
    getOwner: mocks.getOwner,
    resolvePublic: mocks.resolvePublic,
  }),
}));

import { createHash } from 'node:crypto';
import {
  getPublicProfile,
  getPublicProfileManager,
  getPublicProfilePdf,
  getPublicProfilePreviewPdf,
  preparePublicProfile,
  publishPublicProfile,
  unpublishPublicProfile,
} from './public-profile-service.js';

const identity = {
  id: 'f32dcdee-f946-4a2f-a735-409617081d11',
  handle: 'synthetic-nurse',
  revision: 0,
  status: 'draft',
  currentRevisionId: null,
};
const revisionId = 'f32dcdee-f946-4a2f-a735-409617081d12';
const bytes = Buffer.from('%PDF-synthetic');
const snapshot = {
  version: 1,
  name: 'Synthetic Nurse',
  title: 'Nurse',
  summary: '',
  links: [],
  experience: [],
  education: [],
  other: [],
  skills: [],
};
const revision = {
  id: revisionId,
  snapshot,
  sourceProfileId: 'profile',
  baseRevision: 0,
  pdfPath: `public-profiles/${identity.id}/${revisionId}/resume.pdf`,
  pdfSha256: createHash('sha256').update(bytes).digest('hex'),
  pdfBytes: bytes.length,
};
const input = {
  handle: identity.handle,
  profileId: 'profile',
  visibility: {
    contacts: { email: false, phone: false, location: false, links: false },
    sections: { experience: true, education: true, other: true, skills: true },
  },
};
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('IOLAUS_PUBLIC_PROFILES_ENABLED', 'true');
  mocks.owner.mockImplementation(async (_locals, fn) => {
    await mocks.assert();
    return await fn({ assertOperation: mocks.assert });
  });
  mocks.resolve.mockResolvedValue({
    userId: 'owner',
    tenantId: 'tenant',
    profileId: 'profile',
  });
  mocks.profile.mockResolvedValue({ email: 'private@example.invalid' });
  mocks.source.mockResolvedValue({ profile: { email: '' } });
  mocks.project.mockReturnValue(snapshot);
  mocks.render.mockResolvedValue(bytes);
  mocks.reserve.mockResolvedValue(identity);
  mocks.getOwner.mockResolvedValue(identity);
  mocks.prepare.mockImplementation(async (_subject, value) => value);
  mocks.getPrepared.mockResolvedValue(revision);
  mocks.read.mockResolvedValue(bytes);
  mocks.list.mockResolvedValue([]);
  mocks.configs.mockResolvedValue([]);
  mocks.listRevisions.mockResolvedValue([]);
  mocks.resolvePublic.mockResolvedValue({ identity, revision });
});
describe('public profile service publication fences', () => {
  it('captures owned facts, renders once and returns no artifact path to the preview', async () => {
    const result = await preparePublicProfile({}, input);
    expect(mocks.resolve).toHaveBeenCalledWith('profile');
    expect(mocks.owner).toHaveBeenCalledTimes(3);
    expect(mocks.prepare.mock.calls[0][1]).toMatchObject({
      snapshot,
      sourceProfileId: 'profile',
      baseRevision: 0,
    });
    expect(result).not.toHaveProperty('pdfPath');
    expect(mocks.write).toHaveBeenCalledTimes(1);
  });
  it('never writes an artifact when the selected source is foreign', async () => {
    mocks.resolve.mockRejectedValue(new Error('foreign profile'));
    await expect(preparePublicProfile({}, input)).rejects.toThrow('foreign');
    expect(mocks.render).not.toHaveBeenCalled();
    expect(mocks.reserve).not.toHaveBeenCalled();
  });
  it('keeps current publication intact on renderer failure', async () => {
    mocks.render.mockRejectedValue(new Error('render failed'));
    await expect(preparePublicProfile({}, input)).rejects.toThrow(
      'render failed',
    );
    expect(mocks.write).not.toHaveBeenCalled();
    expect(mocks.prepare).not.toHaveBeenCalled();
    expect(mocks.publish).not.toHaveBeenCalled();
  });
  it('rechecks authorization after rendering and never writes when revoked', async () => {
    mocks.render.mockImplementation(async () => {
      mocks.assert.mockRejectedValue(new Error('revoked'));
      return bytes;
    });
    await expect(preparePublicProfile({}, input)).rejects.toThrow('revoked');
    expect(mocks.write).not.toHaveBeenCalled();
  });
  it('removes the staged artifact when final preparation loses the race', async () => {
    mocks.prepare.mockRejectedValue(new Error('deleted or stale'));
    mocks.getPrepared.mockResolvedValue(null);
    await expect(preparePublicProfile({}, input)).rejects.toThrow('deleted');
    expect(mocks.remove).toHaveBeenCalledWith(
      expect.stringMatching(/^public-profiles\//),
    );
    expect(mocks.publish).not.toHaveBeenCalled();
  });
  it('verifies reviewed PDF integrity before publishing and re-enters authorization', async () => {
    await publishPublicProfile({}, { revisionId, expectedRevision: 0 });
    expect(mocks.owner).toHaveBeenCalledTimes(2);
    expect(mocks.publish).toHaveBeenCalledWith(
      { tenantId: 'tenant', userId: 'owner' },
      { revisionId, expectedRevision: 0 },
    );
    mocks.read.mockResolvedValue(Buffer.from('corrupt'));
    mocks.publish.mockClear();
    await expect(
      publishPublicProfile({}, { revisionId, expectedRevision: 0 }),
    ).rejects.toMatchObject({ status: 404 });
    expect(mocks.publish).not.toHaveBeenCalled();
  });
  it('public projection strips all private ownership and artifact metadata', async () => {
    expect(await getPublicProfile(identity.handle)).toEqual({
      handle: identity.handle,
      snapshot,
      publishedAt: undefined,
      revisionId,
    });
  });
  it('does not release bytes if unpublished during storage read', async () => {
    mocks.resolvePublic
      .mockResolvedValueOnce({ identity, revision })
      .mockResolvedValueOnce(null);
    expect(await getPublicProfilePdf(identity.handle)).toBeNull();
  });
  it('blocks arbitrary artifact paths and disabled feature reads', async () => {
    mocks.resolvePublic.mockResolvedValue({
      identity,
      revision: { ...revision, pdfPath: '../private.pdf' },
    });
    await expect(getPublicProfilePdf(identity.handle)).rejects.toMatchObject({
      status: 404,
    });
    expect(mocks.read).not.toHaveBeenCalled();
    vi.stubEnv('IOLAUS_PUBLIC_PROFILES_ENABLED', 'false');
    await expect(getPublicProfile(identity.handle)).rejects.toMatchObject({
      status: 404,
    });
  });
  it('unpublishes only as a fresh owner and lists only owned active source profiles', async () => {
    await unpublishPublicProfile({}, { expectedRevision: 3 });
    expect(mocks.unpublish).toHaveBeenCalledWith(
      { tenantId: 'tenant', userId: 'owner' },
      3,
    );
    mocks.list.mockResolvedValue([
      { id: 'foreign', tenantId: 'tenant', ownerUserId: 'other', active: true },
      {
        id: 'profile',
        tenantId: 'tenant',
        ownerUserId: 'owner',
        active: true,
        name: 'Nurse',
      },
    ]);
    mocks.configs.mockResolvedValue([
      {
        id: 'short',
        name: 'Two pages',
        tenantId: 'tenant',
        ownerUserId: 'owner',
        candidateProfileId: 'profile',
        active: true,
      },
      {
        id: 'retired',
        name: 'Retired',
        tenantId: 'tenant',
        ownerUserId: 'owner',
        candidateProfileId: 'profile',
        active: false,
      },
      {
        id: 'foreign',
        name: 'Foreign',
        tenantId: 'tenant',
        ownerUserId: 'other',
        candidateProfileId: 'profile',
        active: true,
      },
      {
        id: 'orphan',
        name: 'Orphan',
        tenantId: 'tenant',
        ownerUserId: 'owner',
        candidateProfileId: 'unlisted',
        active: true,
      },
    ]);
    const manager = await getPublicProfileManager({});
    expect(manager.profiles).toEqual([{ id: 'profile', label: 'Nurse' }]);
    expect(manager.tailoringConfigs).toEqual([
      { id: 'short', label: 'Two pages', profileId: 'profile' },
    ]);
  });
});

describe('public profile manager previous visibility', () => {
  const shown = {
    ...snapshot,
    location: 'Synthetic City',
    links: [{ label: 'Site', url: 'https://example.invalid/' }],
    experience: [{ role: 'Nurse' }],
    education: [{ school: 'College' }],
    skills: [{ label: 'Clinical', skills: ['Triage'] }],
  };
  const fromShown = {
    contacts: { email: false, phone: false, location: true, links: true },
    sections: { experience: true, education: true, other: false, skills: true },
  };

  it('offers none before any version has been reviewed', async () => {
    const manager = await getPublicProfileManager({});
    expect(manager.previousVisibility).toBeNull();
  });

  it('reads the published revision, not a newer superseded one', async () => {
    mocks.getOwner.mockResolvedValue({
      ...identity,
      revision: 2,
      currentRevisionId: 'published',
    });
    mocks.listRevisions.mockResolvedValue([
      {
        id: 'superseded',
        status: 'prepared',
        baseRevision: 1,
        snapshot: { ...snapshot, email: 'nurse@example.invalid' },
      },
      {
        id: 'published',
        status: 'published',
        baseRevision: 1,
        snapshot: shown,
      },
    ]);
    const manager = await getPublicProfileManager({});
    expect(manager.previousVisibility).toEqual(fromShown);
  });

  it('prefers the prepared version awaiting review over the published one', async () => {
    mocks.getOwner.mockResolvedValue({
      ...identity,
      revision: 2,
      currentRevisionId: 'published',
    });
    mocks.listRevisions.mockResolvedValue([
      { id: 'pending', status: 'prepared', baseRevision: 2, snapshot: shown },
      { id: 'published', status: 'published', baseRevision: 1, snapshot },
    ]);
    const manager = await getPublicProfileManager({});
    expect(manager.previousVisibility).toEqual(fromShown);
  });

  it('offers none for an unpublished profile with only old revisions', async () => {
    mocks.getOwner.mockResolvedValue({
      ...identity,
      revision: 3,
      currentRevisionId: null,
    });
    mocks.listRevisions.mockResolvedValue([
      { id: 'old', status: 'published', baseRevision: 1, snapshot: shown },
    ]);
    const manager = await getPublicProfileManager({});
    expect(manager.previousVisibility).toBeNull();
  });
});

describe('public profile PDF tailoring on prepare', () => {
  const achievement = (title: string) => ({ title, body: 'done', tags: [] });
  const resume = {
    profile: {
      name: 'Synthetic Nurse',
      title: 'Nurse',
      summary: '',
      links: [],
    },
    experience: {
      positions: [
        {
          id: 'ward',
          role: 'Charge Nurse',
          company: 'Example Hospital',
          start: '2020-01',
          end: 'Present',
          blurb: 'Runs a surgical ward.',
          achievements: [achievement('Rota'), achievement('Audit')],
          projects: [],
        },
      ],
      other: [],
      education: [],
    },
    skills: { skillGroups: [], groups: [] },
  };
  const config = {
    id: 'short',
    active: true,
    config: {
      title: 'Not the published headline',
      droppedAchievementTitles: { ward: ['Audit'] },
    },
  };
  beforeEach(async () => {
    const actual = await vi.importActual<
      typeof import('./public-profile-render.js')
    >('./public-profile-render.js');
    mocks.project.mockImplementation(actual.projectPublicProfileSnapshot);
    mocks.source.mockResolvedValue(resume);
    mocks.tailoring.mockResolvedValue(config);
  });

  it('never loads or applies a tailoring config when none is picked', async () => {
    await preparePublicProfile({}, input);
    expect(mocks.tailoring).not.toHaveBeenCalled();
    expect(mocks.project).toHaveBeenCalledTimes(1);
    const stored = mocks.prepare.mock.calls[0][1].snapshot;
    expect(mocks.render).toHaveBeenCalledTimes(1);
    expect(mocks.render.mock.calls[0][0]).toBe(stored);
    expect(stored.experience[0].bullets).toEqual(['Rota: done', 'Audit: done']);
  });

  it('renders the PDF from the tailored record and stores the full snapshot', async () => {
    await preparePublicProfile({}, input);
    const untailored = mocks.prepare.mock.calls[0][1].snapshot;
    mocks.prepare.mockClear();
    mocks.render.mockClear();

    await preparePublicProfile({}, { ...input, pdfTailoringId: 'short' });
    expect(mocks.tailoring).toHaveBeenCalledWith('short', {
      userId: 'owner',
      tenantId: 'tenant',
      profileId: 'profile',
    });
    const rendered = mocks.render.mock.calls[0][0];
    expect(rendered.experience[0].bullets).toEqual(['Rota: done']);
    expect(rendered.title).toBe('Nurse');
    // The page, public API and assistant read only this stored snapshot.
    expect(mocks.prepare.mock.calls[0][1].snapshot).toEqual(untailored);
    expect(mocks.prepare.mock.calls[0][1]).toMatchObject({
      pdfSha256: createHash('sha256').update(bytes).digest('hex'),
      pdfBytes: bytes.length,
    });
  });

  it.each([
    ['missing or foreign', null],
    ['inactive', { ...config, active: false }],
    ['inactive (SQLite 0)', { ...config, active: 0 }],
  ])('refuses a %s tailoring config before reserving or rendering', async (_label, found) => {
    mocks.tailoring.mockResolvedValue(found);
    await expect(
      preparePublicProfile({}, { ...input, pdfTailoringId: 'short' }),
    ).rejects.toMatchObject({ status: 400 });
    expect(mocks.reserve).not.toHaveBeenCalled();
    expect(mocks.render).not.toHaveBeenCalled();
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it('refuses a config that cannot be applied', async () => {
    mocks.tailoring.mockResolvedValue({
      ...config,
      config: { droppedAchievementTitles: { ward: 7 } },
    });
    await expect(
      preparePublicProfile({}, { ...input, pdfTailoringId: 'short' }),
    ).rejects.toMatchObject({ status: 400 });
    expect(mocks.render).not.toHaveBeenCalled();
  });

  it('serves the preview and the published profile the same stored PDF bytes', async () => {
    const shaped = Buffer.from('%PDF-shaped-by-config');
    mocks.render.mockResolvedValue(shaped);
    const files = new Map<string, Buffer>();
    mocks.write.mockImplementation(async (path: string, body: Buffer) => {
      files.set(path, Buffer.from(body));
    });
    mocks.read.mockImplementation(async (path: string) => files.get(path));
    await preparePublicProfile({}, { ...input, pdfTailoringId: 'short' });
    const prepared = mocks.prepare.mock.calls[0][1];
    mocks.getPrepared.mockResolvedValue(prepared);
    mocks.resolvePublic.mockResolvedValue({ identity, revision: prepared });

    const preview = await getPublicProfilePreviewPdf({}, prepared.id);
    await publishPublicProfile(
      {},
      { revisionId: prepared.id, expectedRevision: 0 },
    );
    const published = await getPublicProfilePdf(identity.handle);
    expect(Buffer.from(preview?.body ?? [])).toEqual(shaped);
    expect(Buffer.from(published?.body ?? [])).toEqual(shaped);
    expect(files.size).toBe(1);
  });
});
