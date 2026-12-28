import {
  applyTailoring,
  type TailoringConfig,
} from '@willgriffin/iolaus-resume';
import { z } from 'zod';
import type { PublicProfileSnapshotV1 } from '../public-profile-contract.js';
import {
  MAX_POSITIONS,
  type PublicProfileProjectionInput,
  projectPublicProfileSnapshot,
} from './public-profile-render.js';

const ids = z.array(z.string().max(4_000)).max(2_000);
const cap = z.number().min(0).max(1_000);
const titles = z.record(z.string().max(512), ids);

/**
 * The tailoring keys a public PDF honours: selection and caps only. A config
 * written for an application can also rewrite the headline and summary; those
 * are stripped so the PDF never states something the published record does
 * not. Output, naming and footer keys do not apply to this renderer. Stored
 * configs are free-form JSON, so a key of the wrong shape is refused rather
 * than silently selecting nothing; a null key counts as absent.
 */
const pdfSelectionSchema = z
  .object({
    includePositionIds: ids,
    excludePositionIds: ids,
    includeExperienceIds: ids,
    excludeExperienceIds: ids,
    compactExperienceIds: ids,
    includeProjectIds: ids,
    excludeProjectIds: ids,
    includeOtherCompanies: ids,
    excludeOtherCompanies: ids,
    includeEducationTitles: ids,
    excludeEducationTitles: ids,
    hideOtherExperience: z.boolean(),
    includeDuties: z.boolean(),
    includeSkillGroupIds: ids,
    excludeSkillIds: ids,
    emphasizeTags: ids,
    excludeTags: ids,
    maxAchievementsPerPosition: cap,
    maxAchievementsPerProject: cap,
    maxOtherRoles: cap,
    maxProjectsPerPosition: cap,
    pinnedAchievementTitles: titles,
    droppedAchievementTitles: titles,
    hideSkills: z.boolean(),
  })
  .partial() satisfies z.ZodType<TailoringConfig>;

export interface PublicProfilePdfProjectionInput
  extends PublicProfileProjectionInput {
  tailoring: TailoringConfig;
}

function pdfSelection(
  config: TailoringConfig,
  visibility: PublicProfileProjectionInput['visibility'],
): TailoringConfig {
  const selection: TailoringConfig = pdfSelectionSchema.parse(
    Object.fromEntries(
      Object.entries(config ?? {}).filter(([, value]) => value != null),
    ),
  );
  // Compacting moves a position into the additional-experience list. That is
  // only a rearrangement when the owner published both sections; otherwise it
  // would carry a hidden section's content into a visible one, or silently
  // remove the position.
  const sections = visibility?.sections;
  if (
    (sections?.experience ?? true) === false ||
    (sections?.other ?? true) === false
  )
    delete selection.compactExperienceIds;
  return selection;
}

const positionKey = (position: {
  role: string;
  company: string;
  start: string;
  end: string;
}) =>
  JSON.stringify([
    position.role,
    position.company,
    position.start,
    position.end,
  ]);

/**
 * The additional-experience entries the published positions compact to: the
 * same positions the projection publishes (its window, all four heading
 * fields present), compacted and projected the same way as the PDF document.
 */
function publishedCompactEntries(
  input: PublicProfileProjectionInput,
): Set<string> {
  const { source } = input;
  const positions = source.experience.positions
    .slice(0, MAX_POSITIONS)
    .filter((position) =>
      [position.role, position.company, position.start, position.end].every(
        (value) => typeof value === 'string' && value.trim(),
      ),
    );
  const compactedOnly = applyTailoring(
    source.profile,
    { positions, other: [], education: [] },
    source.skills,
    { compactExperienceIds: positions.map((position) => position.id) },
  );
  return new Set(
    // Compacting is only honoured when additional experience is published,
    // so the caller's own visibility already shows these entries.
    projectPublicProfileSnapshot({
      ...input,
      source: compactedOnly,
    }).other.map((entry) => JSON.stringify(entry)),
  );
}

/**
 * Keep only what the published snapshot also carries. The projection caps and
 * drops records after tailoring has run, so tailoring an over-long record can
 * otherwise move an item the page truncated into the PDF's window, and a
 * compacted position can reappear after the page dropped it as incomplete.
 * Compacted entries are admitted only as the exact entry a published position
 * compacts to.
 */
function withinPublished(
  pdf: PublicProfileSnapshotV1,
  published: PublicProfileSnapshotV1,
  compacted: ReadonlySet<string>,
): PublicProfileSnapshotV1 {
  const positions = new Map(
    published.experience.map((position) => [positionKey(position), position]),
  );
  const education = new Set(published.education.map((e) => JSON.stringify(e)));
  const other = new Set(published.other.map((entry) => JSON.stringify(entry)));
  const skills = new Map(
    published.skills.map((group) => [group.label, new Set(group.skills)]),
  );
  return {
    ...pdf,
    experience: pdf.experience.flatMap((position) => {
      const source = positions.get(positionKey(position));
      if (!source) return [];
      const bullets = new Set(source.bullets);
      const projects = new Map(
        source.projects.map((project) => [project.name, project]),
      );
      return [
        {
          ...position,
          summary: source.summary,
          bullets: position.bullets.filter((bullet) => bullets.has(bullet)),
          projects: position.projects.flatMap((project) => {
            const match = projects.get(project.name);
            if (!match || match.summary !== project.summary) return [];
            const allowed = new Set(match.bullets ?? []);
            const kept = (project.bullets ?? []).filter((bullet) =>
              allowed.has(bullet),
            );
            const { bullets: _bullets, ...rest } = project;
            return [{ ...rest, ...(kept.length ? { bullets: kept } : {}) }];
          }),
        },
      ];
    }),
    education: pdf.education.filter((e) => education.has(JSON.stringify(e))),
    other: pdf.other.filter(
      (entry) =>
        other.has(JSON.stringify(entry)) ||
        compacted.has(JSON.stringify(entry)),
    ),
    skills: pdf.skills.flatMap((group) => {
      const allowed = skills.get(group.label);
      const kept = group.skills.filter((skill) => allowed?.has(skill));
      return kept.length ? [{ ...group, skills: kept }] : [];
    }),
  };
}

/**
 * The document a revision's PDF is rendered from when the owner picked a
 * tailoring config for it. It goes through the same allowlisted projection,
 * visibility and contacts as the published snapshot, and is then limited to
 * what that snapshot carries, so it can only select from what the page
 * publishes. A position whose bullets were all
 * tailored away is kept: this renderer prints its heading and blurb.
 */
export function projectPublicProfilePdfSnapshot(
  input: PublicProfilePdfProjectionInput,
): PublicProfileSnapshotV1 {
  const { source, tailoring, ...rest } = input;
  const selection = pdfSelection(tailoring, input.visibility);
  const tailored = applyTailoring(
    source.profile,
    source.experience,
    source.skills,
    selection,
    { keepEmptyPositions: true },
  );
  const snapshot = withinPublished(
    projectPublicProfileSnapshot({ ...rest, source: tailored }),
    projectPublicProfileSnapshot({ ...rest, source }),
    selection.compactExperienceIds?.length
      ? publishedCompactEntries({ ...rest, source })
      : new Set(),
  );
  return selection.hideSkills ? { ...snapshot, skills: [] } : snapshot;
}
