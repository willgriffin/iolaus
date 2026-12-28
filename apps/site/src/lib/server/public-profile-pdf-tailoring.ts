import {
  applyTailoring,
  type TailoringConfig,
} from '@willgriffin/iolaus-resume';
import { z } from 'zod';
import type { PublicProfileSnapshotV1 } from '../public-profile-contract.js';
import {
  type PublicProfileProjectionInput,
  projectPublicProfileSnapshot,
} from './public-profile-render.js';

const ids = z.array(z.string().max(512)).max(2_000);
const cap = z.number().int().min(0).max(1_000);
const titles = z.record(z.string().max(512), ids);

/**
 * The tailoring keys a public PDF honours: selection and caps only. A config
 * written for an application can also rewrite the headline and summary; those
 * are stripped so the PDF never states something the published record does
 * not. Output, naming and footer keys do not apply to this renderer. Stored
 * configs are free-form JSON, so a key of the wrong shape is refused rather
 * than silently selecting nothing.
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
  const selection: TailoringConfig = pdfSelectionSchema.parse(config ?? {});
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

/**
 * The document a revision's PDF is rendered from when the owner picked a
 * tailoring config for it. It goes through the same allowlisted projection,
 * visibility and contacts as the published snapshot, so it can only select
 * from what that snapshot publishes. A position whose bullets were all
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
  const snapshot = projectPublicProfileSnapshot({ ...rest, source: tailored });
  return selection.hideSkills ? { ...snapshot, skills: [] } : snapshot;
}
