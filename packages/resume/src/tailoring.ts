import type {
  Achievement,
  Education,
  Experience,
  Position,
  Profile,
  Project,
  ResumeSource,
  Skills,
  TailoringConfig,
} from './types.js';

function hasAnyTag(
  tags: string[] | undefined,
  candidates: Set<string>,
): boolean {
  return Boolean(tags?.some((tag) => candidates.has(tag)));
}

function byPreferredTags(
  a: Achievement,
  b: Achievement,
  preferred: Set<string>,
): number {
  const aHit = hasAnyTag(a.tags, preferred) ? 1 : 0;
  const bHit = hasAnyTag(b.tags, preferred) ? 1 : 0;
  return bHit - aHit;
}

function normalizeCompany(value: string): string {
  return value.trim().toLowerCase();
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function filterByIds<T extends { id: string }>(
  items: T[],
  includeIds: string[] | undefined,
  excludeIds: string[] | undefined,
): T[] {
  const include = includeIds ? new Set(includeIds) : undefined;
  const exclude = excludeIds ? new Set(excludeIds) : undefined;
  return items.filter((item) => {
    if (include && !include.has(item.id)) return false;
    if (exclude?.has(item.id)) return false;
    return true;
  });
}

function filterEducationByTitles(
  education: Education[],
  includeTitles: string[] | undefined,
  excludeTitles: string[] | undefined,
): Education[] {
  const include = includeTitles ? new Set(includeTitles) : undefined;
  const exclude = new Set(excludeTitles ?? []);
  return education.filter((item) => {
    if (include && !include.has(item.title)) return false;
    return !exclude.has(item.title);
  });
}

function titlesForIds(
  values: Record<string, string[]> | undefined,
  ids: string[],
): Set<string> {
  return new Set(ids.flatMap((id) => values?.[id] ?? []));
}

function tailorAchievements(
  position: Position,
  config: TailoringConfig,
  fallbackIds: string[] = [],
  maxAchievements = config.maxAchievementsPerPosition,
): Achievement[] {
  const ids = [position.id, ...fallbackIds];
  const emphasizeTags = new Set(config.emphasizeTags ?? []);
  const excludeTags = new Set(config.excludeTags ?? []);
  const pinnedTitles = titlesForIds(config.pinnedAchievementTitles, ids);
  const droppedTitles = titlesForIds(config.droppedAchievementTitles, ids);

  const retained = position.achievements.filter((achievement) => {
    if (droppedTitles.has(achievement.title)) return false;
    if (pinnedTitles.has(achievement.title)) return true;
    return !hasAnyTag(achievement.tags, excludeTags);
  });

  const ordered = [...retained].sort((a, b) => {
    const pinned =
      Number(pinnedTitles.has(b.title)) - Number(pinnedTitles.has(a.title));
    if (pinned !== 0) return pinned;
    return byPreferredTags(a, b, emphasizeTags);
  });

  if (!maxAchievements) return ordered;

  const limited = ordered.slice(0, maxAchievements);
  for (const achievement of ordered) {
    if (limited.includes(achievement)) continue;
    if (pinnedTitles.has(achievement.title)) limited.push(achievement);
  }
  return limited;
}

function emphasizedTagCount(project: Project, emphasized: Set<string>): number {
  const hits = new Set<string>();
  const collect = (tags: string[] | undefined) => {
    for (const tag of tags ?? []) if (emphasized.has(tag)) hits.add(tag);
  };
  collect(project.tags);
  for (const duty of project.duties ?? []) collect(duty.tags);
  for (const achievement of project.achievements) collect(achievement.tags);
  return hits.size;
}

function projectHasRenderableContent(project: Project): boolean {
  return project.achievements.length > 0 || Boolean(project.duties?.length);
}

/**
 * Applies the per-position project cap to already tailored projects. Without
 * emphasized tags the first projects in authored order are kept. With them,
 * the projects whose rendered content carries the most emphasized tags keep
 * their slots, so a role-specific resume is not limited to whichever projects
 * happen to be authored first.
 *
 * Emphasis never outranks an authored choice: a project holding a pinned
 * achievement keeps its slot first, a project that would render no bullets
 * never displaces one that does, and excluded tags earn nothing. Ties fall
 * back to authored order, and the survivors render in authored order.
 */
function limitProjects(
  projects: Project[],
  position: Position,
  config: TailoringConfig,
): Project[] {
  const maxProjects = config.maxProjectsPerPosition;
  if (!maxProjects || projects.length <= maxProjects) return projects;

  const excludeTags = new Set(config.excludeTags ?? []);
  const emphasized = new Set(
    (config.emphasizeTags ?? []).filter((tag) => !excludeTags.has(tag)),
  );
  if (emphasized.size === 0) return projects.slice(0, maxProjects);

  const kept = new Set(
    projects
      .map((project, index) => {
        const pinnedTitles = titlesForIds(config.pinnedAchievementTitles, [
          project.id,
          position.id,
        ]);
        return {
          hasContent: Number(projectHasRenderableContent(project)),
          index,
          pinned: Number(
            project.achievements.some((achievement) =>
              pinnedTitles.has(achievement.title),
            ),
          ),
          score: emphasizedTagCount(project, emphasized),
        };
      })
      .sort(
        (a, b) =>
          b.pinned - a.pinned ||
          b.hasContent - a.hasContent ||
          b.score - a.score ||
          a.index - b.index,
      )
      .slice(0, maxProjects)
      .map((entry) => entry.index),
  );
  return projects.filter((_, index) => kept.has(index));
}

function positionHasRenderableContent(position: Position): boolean {
  return (
    position.achievements.length > 0 ||
    Boolean(position.duties?.length) ||
    Boolean(
      position.projects?.some(
        (project) => project.achievements.length > 0 || project.duties?.length,
      ),
    )
  );
}

function yearOf(value: string): string {
  // Accepts "2003-06", "2003", and the fixture form "Jun 2003".
  const match = /(?:^|\s)(\d{4})(?:-|$)/.exec(value);
  return match ? match[1] : value;
}

function startYear(period: string): number {
  const match = /(\d{4})/.exec(period);
  return match ? Number(match[1]) : 0;
}

function compactRoleFromPosition(position: Position) {
  return {
    body: position.blurb,
    company: position.company,
    period: `${yearOf(position.start)}\u2013${yearOf(position.end)}`,
    role: position.role,
    tags: position.tags,
  };
}

export interface ApplyTailoringOptions {
  /**
   * Keep a selected position whose bullets were all tailored away. A renderer
   * that prints the position's blurb on its own can still show it; the default
   * drops it, because the application resume has nothing to print for it.
   * Excluded and compacted positions are removed either way.
   */
  keepEmptyPositions?: boolean;
}

export function applyTailoring(
  profile: Profile,
  experience: Experience,
  skills: Skills,
  config: TailoringConfig | undefined,
  options: ApplyTailoringOptions = {},
): ResumeSource {
  const tailoredProfile = cloneJson(profile);
  const tailoredExperience = cloneJson(experience);
  const tailoredSkills = cloneJson(skills);

  if (!config) {
    return {
      profile: tailoredProfile,
      experience: tailoredExperience,
      skills: tailoredSkills,
    };
  }

  if (config.title) tailoredProfile.title = config.title;
  if (config.summary) tailoredProfile.summary = config.summary;

  tailoredExperience.education = filterEducationByTitles(
    tailoredExperience.education,
    config.includeEducationTitles,
    config.excludeEducationTitles,
  );

  const compactExperienceIds = new Set(config.compactExperienceIds ?? []);
  const includeExperienceIds =
    config.includeExperienceIds ?? config.includePositionIds;
  const excludeExperienceIds =
    config.excludeExperienceIds ?? config.excludePositionIds;
  const includeProjectIds = config.includeProjectIds
    ? new Set(config.includeProjectIds)
    : undefined;
  const excludeProjectIds = new Set(config.excludeProjectIds ?? []);

  const compactPositions = tailoredExperience.positions.filter((position) =>
    compactExperienceIds.has(position.id),
  );

  tailoredExperience.positions = filterByIds(
    tailoredExperience.positions,
    includeExperienceIds,
    excludeExperienceIds,
  )
    .filter((position) => !compactExperienceIds.has(position.id))
    .map((position) => ({
      ...position,
      duties: config.includeDuties === false ? [] : position.duties,
      // Tailor each project before applying the cap, so a project is ranked
      // by what it would actually render: dropped, excluded and capped
      // achievements cannot earn it a slot.
      projects: limitProjects(
        (position.projects ?? [])
          .filter((project) => {
            if (includeProjectIds && !includeProjectIds.has(project.id))
              return false;
            if (excludeProjectIds.has(project.id)) return false;
            return true;
          })
          .map((project) => ({
            ...project,
            duties: config.includeDuties === false ? [] : project.duties,
            achievements: tailorAchievements(
              {
                ...position,
                id: project.id,
                achievements: project.achievements,
              },
              config,
              [position.id],
              config.maxAchievementsPerProject ??
                config.maxAchievementsPerPosition,
            ),
          })),
        position,
        config,
      ),
      achievements: tailorAchievements(position, config),
    }))
    .filter(
      (position) =>
        options.keepEmptyPositions || positionHasRenderableContent(position),
    );

  if (config.hideOtherExperience) {
    tailoredExperience.other = [];
  } else {
    const includeCompanies = config.includeOtherCompanies
      ? new Set(config.includeOtherCompanies.map(normalizeCompany))
      : undefined;
    const excludeCompanies = new Set(
      (config.excludeOtherCompanies ?? []).map(normalizeCompany),
    );
    const excludeTags = new Set(config.excludeTags ?? []);

    tailoredExperience.other = tailoredExperience.other.filter((role) => {
      const company = normalizeCompany(role.company);
      if (includeCompanies && !includeCompanies.has(company)) return false;
      if (excludeCompanies.has(company)) return false;
      return !hasAnyTag(role.tags, excludeTags);
    });

    if (config.maxOtherRoles) {
      tailoredExperience.other = tailoredExperience.other.slice(
        0,
        config.maxOtherRoles,
      );
    }
  }

  if (compactPositions.length > 0 && !config.hideOtherExperience) {
    // Authored other roles are listed newest first; keep compacted positions
    // in that order instead of appending them after the oldest entry.
    tailoredExperience.other = [
      ...tailoredExperience.other,
      ...compactPositions.map(compactRoleFromPosition),
    ].sort((a, b) => startYear(b.period) - startYear(a.period));
  }

  if (config.includeSkillGroupIds) {
    const included = new Set(config.includeSkillGroupIds);
    tailoredSkills.groups = tailoredSkills.groups.filter((group) =>
      included.has(group.id),
    );
  }

  if (config.excludeSkillIds) {
    const excluded = new Set(config.excludeSkillIds);
    tailoredSkills.groups = tailoredSkills.groups
      .map((group) => ({
        ...group,
        skills: group.skills.filter((skill) => !excluded.has(skill.id)),
      }))
      .filter((group) => group.skills.length > 0);
  }

  if (config.emphasizeTags?.length) {
    const emphasized = new Set(config.emphasizeTags);
    tailoredSkills.groups = tailoredSkills.groups.map((group) => ({
      ...group,
      skills: [...group.skills].sort((a, b) => {
        const aHit = emphasized.has(a.id) ? 1 : 0;
        const bHit = emphasized.has(b.id) ? 1 : 0;
        return bHit - aHit;
      }),
    }));
  }

  return {
    profile: tailoredProfile,
    experience: tailoredExperience,
    skills: tailoredSkills,
  };
}
