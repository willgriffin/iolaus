import { createHash, randomUUID } from 'node:crypto';
import { resolveDatabase } from '@happyvertical/smrt-core';
import { error } from '@sveltejs/kit';
import { z } from 'zod';
import {
  type PublicProfileSnapshotV1,
  publicProfileSnapshotSchema,
  publicProfileVisibilityFromSnapshot,
  publicProfileVisibilitySchema,
} from '$lib/public-profile-contract.js';
import { publicProfilesEnabled } from './app-config.js';
import { getDbConfig } from './db.js';
import { type OwnerPrincipalLocals, runAsOwner } from './owner-principal.js';
import {
  candidateProfileWhere,
  getPrivateRecord,
} from './private-workspace.js';
import { projectPublicProfilePdfSnapshot } from './public-profile-pdf-tailoring.js';
import {
  projectPublicProfileSnapshot,
  renderPublicProfilePdf,
} from './public-profile-render.js';
import { createPublicProfileStore } from './public-profile-store.js';
import {
  getResumeTailoringConfig,
  loadAdminResumeSource,
} from './resume-data.js';
import { getResumeFilesystem } from './resume-files.js';
import { getCollection } from './smrt.js';
import {
  resolveWorkspaceSubjectForProfile,
  type WorkspaceSubject,
  withVerifiedWorkspaceSubject,
  workspaceSubjectFromLocals,
} from './workspace-subject.js';
import { workspaceWorkflowOperation } from './workspace-workflow-capabilities.js';

export function requirePublicProfilesEnabled() {
  if (!publicProfilesEnabled()) error(404, 'Not found');
}
async function store() {
  return createPublicProfileStore(await resolveDatabase(getDbConfig()));
}

/**
 * Who is acting. A request handler passes its hook-verified `locals`. The
 * canonical MCP server has no such locals — its principal was minted by the
 * OAuth resource adapter — so it passes the principal's locals slice plus the
 * subject it already re-verified; that subject is re-bound with
 * `withVerifiedWorkspaceSubject` inside the fresh principal context, never
 * trusted as given. Tool arguments can supply neither.
 */
export interface PublicProfileActor {
  locals: OwnerPrincipalLocals;
  subject: WorkspaceSubject;
}
export type PublicProfileActorSource =
  | OwnerPrincipalLocals
  | PublicProfileActor;

function isExplicitActor(
  source: PublicProfileActorSource,
): source is PublicProfileActor {
  return (
    'subject' in source &&
    'locals' in source &&
    typeof source.subject === 'object' &&
    source.subject !== null
  );
}

async function authorized<T>(
  source: PublicProfileActorSource,
  action: string,
  fn: (subject: WorkspaceSubject) => Promise<T>,
): Promise<T> {
  requirePublicProfilesEnabled();
  const locals = isExplicitActor(source) ? source.locals : source;
  return await runAsOwner(
    locals,
    async (run) => {
      const operation = workspaceWorkflowOperation('public-profile.manage');
      await run.assertOperation(operation.collection, operation.action);
      if (isExplicitActor(source)) {
        return await withVerifiedWorkspaceSubject(
          source.subject,
          async (verified) => await fn(verified),
        );
      }
      return await fn(workspaceSubjectFromLocals(locals));
    },
    { action: `public-profile.${action}` },
  );
}
const prepareSchema = z
  .object({
    handle: z.string().min(1).max(64),
    profileId: z.string().min(1).max(128),
    visibility: publicProfileVisibilitySchema,
    /** Optional owned tailoring config that shapes this revision's PDF only. */
    pdfTailoringId: z.string().min(1).max(128).optional(),
  })
  .strict();
const publishSchema = z
  .object({
    revisionId: z.string().uuid(),
    expectedRevision: z.number().int().nonnegative(),
  })
  .strict();
const unpublishSchema = z
  .object({ expectedRevision: z.number().int().nonnegative() })
  .strict();

export async function getPublicProfileManager(
  locals: PublicProfileActorSource,
) {
  return await authorized(locals, 'manager', async (subject) => {
    const collection = await getCollection('CandidateProfile');
    const records = await collection.list({
      where: { ...candidateProfileWhere(subject), active: true },
      limit: 100,
    });
    const profiles = records
      .map((record) => record as unknown as Record<string, unknown>)
      .filter(
        (record) =>
          record.tenantId === subject.tenantId &&
          record.ownerUserId === subject.userId &&
          record.active === true,
      )
      .map((record) => ({
        id: String(record.id),
        label: String(
          record.name || record.title || record.profileKey || 'Resume',
        ),
      }));
    const profileIds = new Set(profiles.map((profile) => profile.id));
    const tailoringConfigs = (
      await (
        await getCollection('ResumeTailoringConfig')
      ).list({
        where: { ...candidateProfileWhere(subject), active: true },
        orderBy: 'name ASC',
        limit: 1000,
      })
    )
      .map((record) => record as unknown as Record<string, unknown>)
      .filter(
        (record) =>
          record.tenantId === subject.tenantId &&
          record.ownerUserId === subject.userId &&
          record.active !== false &&
          record.active !== 0 &&
          profileIds.has(String(record.candidateProfileId)),
      )
      .map((record) => ({
        id: String(record.id),
        label: String(record.name || record.configSlug || 'Tailoring config'),
        profileId: String(record.candidateProfileId),
      }));
    const persistence = await store();
    const identity = await persistence.getOwner(subject);
    const revisions = identity ? await persistence.listRevisions(subject) : [];
    const pending = revisions.find(
      (revision) =>
        revision.status === 'prepared' &&
        revision.baseRevision === identity?.revision,
    );
    // Only a version the owner can still act on seeds the form: the prepared
    // preview awaiting review, else the published revision. Older or
    // superseded revisions never do.
    const reviewed =
      pending ??
      (identity?.currentRevisionId
        ? revisions.find(
            (revision) => revision.id === identity.currentRevisionId,
          )
        : undefined);
    return {
      identity: identity
        ? {
            id: identity.id,
            handle: identity.handle,
            candidateProfileId: identity.candidateProfileId,
            status: identity.deletedAt
              ? ('deleted' as const)
              : identity.currentRevisionId
                ? ('published' as const)
                : identity.revision > 0
                  ? ('unpublished' as const)
                  : ('draft' as const),
            revision: identity.revision,
            currentRevisionId: identity.currentRevisionId,
          }
        : null,
      profiles,
      tailoringConfigs,
      prepared: pending
        ? {
            id: pending.id,
            snapshot: pending.snapshot,
            baseRevision: pending.baseRevision,
          }
        : null,
      previousVisibility: reviewed
        ? publicProfileVisibilityFromSnapshot(reviewed.snapshot)
        : null,
      publicUrl: identity
        ? `/people/${encodeURIComponent(identity.handle)}`
        : null,
    };
  });
}

export async function preparePublicProfile(
  locals: PublicProfileActorSource,
  input: unknown,
) {
  requirePublicProfilesEnabled();
  const parsed = prepareSchema.parse(input);
  // Capture facts once, from an explicitly selected owned profile. No private
  // edit after this point can mutate the preview or its publication.
  const captured = await authorized(locals, 'capture', async (subject) => {
    const selected = await resolveWorkspaceSubjectForProfile(parsed.profileId);
    const source = await loadAdminResumeSource(undefined, selected);
    const profile = await getPrivateRecord(
      'CandidateProfile',
      selected.profileId,
      selected,
    );
    if (!source || !profile)
      error(400, 'Set up your resume before creating a public profile.');
    // The config is read under the selected profile's own subject, so another
    // profile's or another owner's config is indistinguishable from a missing
    // one. No config means no tailoring call at all.
    const tailoring = parsed.pdfTailoringId
      ? await getResumeTailoringConfig(parsed.pdfTailoringId, selected)
      : undefined;
    if (
      parsed.pdfTailoringId &&
      (!tailoring || tailoring.active === false || tailoring.active === 0)
    )
      error(400, 'Choose one of this resume’s active tailoring configs.');
    const contacts = {
      email: String(profile.email || source.profile.email || ''),
      phone: String(profile.phone || ''),
      location: String(profile.location || ''),
    };
    let pdfSnapshot: PublicProfileSnapshotV1 | undefined;
    if (tailoring) {
      let projected: PublicProfileSnapshotV1;
      try {
        projected = projectPublicProfilePdfSnapshot({
          source,
          visibility: parsed.visibility,
          contacts,
          tailoring: tailoring.config ?? {},
        });
      } catch {
        error(400, 'This tailoring config could not be applied to the PDF.');
      }
      pdfSnapshot = publicProfileSnapshotSchema.parse(projected);
    }
    const identity = await (await store()).reserve(subject, parsed.handle);
    const recent = await (await store()).listRevisions(subject);
    if (
      recent.filter(
        (revision) =>
          Date.parse(revision.createdAt) > Date.now() - 48 * 60 * 60 * 1000,
      ).length >= 20
    )
      error(
        429,
        'You can prepare up to 20 public resume previews in 48 hours.',
      );
    const snapshot = publicProfileSnapshotSchema.parse(
      projectPublicProfileSnapshot({
        source,
        visibility: parsed.visibility,
        contacts,
      }),
    );
    return { subject, selected, identity, snapshot, pdfSnapshot };
  });
  const id = randomUUID();
  const path = `public-profiles/${captured.identity.id}/${id}/resume.pdf`;
  const filesystem = await getResumeFilesystem();
  let attemptedWrite = false;
  try {
    // The stored snapshot is always the full visible record; a picked config
    // changes only the document this revision's PDF is rendered from. The
    // bytes are hashed and stored below, so the preview and the publication
    // serve exactly this file.
    const body = await renderPublicProfilePdf(
      captured.pdfSnapshot ?? captured.snapshot,
    );
    if (body.byteLength > 10 * 1024 * 1024)
      error(413, 'The resume PDF is too large.');
    // Re-enter native authorization after rendering and at the storage/DB fences.
    await authorized(locals, 'write-artifact', async (subject) => {
      if (
        subject.userId !== captured.subject.userId ||
        subject.tenantId !== captured.subject.tenantId
      )
        error(403, 'Workspace changed.');
      await resolveWorkspaceSubjectForProfile(parsed.profileId);
      attemptedWrite = true;
      await filesystem.write(path, Buffer.from(body), { createParents: true });
    });
    const revision = await authorized(locals, 'prepare', async (subject) => {
      await resolveWorkspaceSubjectForProfile(parsed.profileId);
      return await (await store()).prepare(subject, {
        id,
        baseRevision: captured.identity.revision,
        snapshot: captured.snapshot,
        pdfPath: path,
        pdfSha256: createHash('sha256').update(body).digest('hex'),
        pdfBytes: body.byteLength,
        sourceProfileId: captured.selected.profileId,
      });
    });
    return {
      id: revision.id,
      snapshot: revision.snapshot,
      baseRevision: revision.baseRevision,
      handle: captured.identity.handle,
      pdfBytes: body.byteLength,
    };
  } catch (cause) {
    if (attemptedWrite) {
      // An interrupted commit may already have stored the preview. Retain bytes
      // unless a successful read proves they are unreferenced; cleanup can
      // reconcile an unknown outcome later without breaking a saved revision.
      try {
        const saved = await (await store()).getPrepared(captured.subject, id);
        if (!saved) await filesystem.delete(path);
      } catch {
        /* Preserve an unknown outcome for the orphan reconciler. */
      }
    }
    throw cause;
  }
}

export async function publishPublicProfile(
  locals: PublicProfileActorSource,
  input: unknown,
) {
  const parsed = publishSchema.parse(input);
  return await authorized(locals, 'publish', async (subject) => {
    const persistence = await store();
    const revision = await persistence.getPrepared(subject, parsed.revisionId);
    if (!revision) error(404, 'Preview not found.');
    await resolveWorkspaceSubjectForProfile(revision.sourceProfileId);
    // Verify the exact reviewed artifact still exists before flipping visibility.
    await readPdf(revision);
    return await authorized(
      locals,
      'commit',
      async (freshSubject) =>
        await (await store()).publish(freshSubject, parsed),
    );
  });
}
export async function unpublishPublicProfile(
  locals: PublicProfileActorSource,
  input: unknown,
) {
  const parsed = unpublishSchema.parse(input);
  return await authorized(
    locals,
    'unpublish',
    async (subject) =>
      await (await store()).unpublish(subject, parsed.expectedRevision),
  );
}

export async function getPublicProfilePreview(
  locals: OwnerPrincipalLocals,
  id: string,
) {
  if (!z.string().uuid().safeParse(id).success) return null;
  return await authorized(locals, 'preview', async (subject) => {
    const persistence = await store();
    const revision = await persistence.getPrepared(subject, id);
    const identity = await persistence.getOwner(subject);
    return revision && identity
      ? {
          id: revision.id,
          snapshot: revision.snapshot,
          baseRevision: revision.baseRevision,
          handle: identity.handle,
        }
      : null;
  });
}
export async function getPublicProfilePreviewPdf(
  locals: OwnerPrincipalLocals,
  id: string,
) {
  if (!z.string().uuid().safeParse(id).success) return null;
  return await authorized(locals, 'preview-pdf', async (subject) => {
    const revision = await (await store()).getPrepared(subject, id);
    return revision ? await readPdf(revision) : null;
  });
}
async function readPdf(revision: {
  pdfPath: string;
  pdfSha256: string;
  pdfBytes: number;
}) {
  // Paths are constructed by this service and checked again at the read edge.
  if (
    !/^public-profiles\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/resume\.pdf$/.test(
      revision.pdfPath,
    ) ||
    revision.pdfBytes > 10 * 1024 * 1024
  )
    error(404, 'Resume unavailable.');
  const body = Buffer.from(
    (await (
      await getResumeFilesystem()
    ).read(revision.pdfPath, { raw: true })) as Uint8Array,
  );
  if (
    body.byteLength !== revision.pdfBytes ||
    createHash('sha256').update(body).digest('hex') !== revision.pdfSha256
  )
    error(404, 'Resume unavailable.');
  return { body: new Uint8Array(body), filename: 'resume.pdf' };
}
export async function getPublicProfile(handle: string) {
  requirePublicProfilesEnabled();
  const current = await (await store()).resolvePublic(handle);
  if (!current) return null;
  return {
    handle: current.identity.handle,
    snapshot: current.revision.snapshot,
    publishedAt: current.revision.createdAt,
    revisionId: current.revision.id,
  };
}
/**
 * Owner-only assistant notes for a published handle. Server-side use only:
 * the assistant's model context. Deliberately not part of getPublicProfile()
 * or any serializer, route or snapshot.
 */
export async function getPublicProfileAssistantNotes(handle: string) {
  requirePublicProfilesEnabled();
  return await (await store()).resolveAssistantNotes(handle);
}
export async function getPublicProfilePdf(handle: string) {
  requirePublicProfilesEnabled();
  const persistence = await store();
  const current = await persistence.resolvePublic(handle);
  if (!current) return null;
  const pdf = await readPdf(current.revision);
  // Re-check after potentially slow storage access; withdrawn content is never
  // released just because the initial lookup preceded the withdrawal.
  const latest = await persistence.resolvePublic(handle);
  if (!latest || latest.revision.id !== current.revision.id) return null;
  return pdf;
}
