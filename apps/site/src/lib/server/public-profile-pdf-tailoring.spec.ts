import type { ResumeSource, TailoringConfig } from '@willgriffin/iolaus-resume';
import { describe, expect, it } from 'vitest';
import { projectPublicProfilePdfSnapshot } from './public-profile-pdf-tailoring.js';
import { projectPublicProfileSnapshot } from './public-profile-render.js';

// Synthetic evidence only.
const achievement = (title: string) => ({
  title,
  body: `${title} body`,
  tags: [],
});
const source: ResumeSource = {
  profile: {
    name: 'Avery Rivera',
    title: 'Operations Lead',
    email: '',
    summary: 'Leads grid modernization programmes.',
    links: [],
  },
  experience: {
    positions: [
      {
        id: 'lead',
        role: 'Operations Lead',
        company: 'Northwind Renewables',
        start: '2021-03',
        end: 'Present',
        blurb: 'Coordinates field reliability.',
        duties: [{ body: 'Runs the regional crews.' }],
        achievements: [achievement('Commissioning'), achievement('Safety')],
        projects: [
          {
            id: 'storage',
            name: 'Storage rollout',
            summary: 'Battery storage across the region.',
            achievements: [
              achievement('Sites'),
              achievement('Budget'),
              achievement('Handover'),
            ],
          },
          {
            id: 'metering',
            name: 'Metering',
            summary: 'Smart meter replacement.',
            achievements: [achievement('Coverage')],
          },
        ],
      },
      {
        id: 'analyst',
        role: 'Analyst',
        company: 'Harbour Utilities',
        start: '2017-01',
        end: '2021-02',
        blurb: 'Analysed outage data.',
        achievements: [achievement('Dashboards')],
      },
    ],
    other: [
      {
        role: 'Volunteer',
        company: 'Food Bank',
        period: '2015',
        body: 'Sorting.',
      },
    ],
    education: [
      { title: 'BSc', institution: 'Example University', detail: '' },
    ],
  },
  skills: {
    skillGroups: [],
    groups: [
      {
        id: 'ops',
        label: 'Operations',
        skills: [{ id: 'crew', label: 'Crews' }],
      },
    ],
  },
} as unknown as ResumeSource;

const all = {
  contacts: { email: false, phone: false, location: false, links: false },
  sections: { experience: true, education: true, other: true, skills: true },
};
const full = projectPublicProfileSnapshot({ source, visibility: all });
const pdf = (tailoring: TailoringConfig, visibility = all) =>
  projectPublicProfilePdfSnapshot({ source, visibility, tailoring });
const texts = (snapshot: typeof full): Array<string | undefined> =>
  snapshot.experience.flatMap((position) => [
    position.summary,
    ...position.bullets,
    ...position.projects.flatMap((project) => [
      project.name,
      project.summary,
      ...(project.bullets ?? []),
    ]),
  ]);

describe('public profile PDF tailoring', () => {
  it('matches the full snapshot when the config selects nothing', () => {
    expect(pdf({})).toEqual(full);
  });

  it('keeps a chosen subset of project bullets, down to name and summary only', () => {
    const shaped = pdf({
      droppedAchievementTitles: { storage: ['Budget'], metering: ['Coverage'] },
    });
    const [storage, metering] = shaped.experience[0].projects;
    expect(storage.bullets).toEqual([
      'Sites: Sites body',
      'Handover: Handover body',
    ]);
    expect(metering).toEqual({
      name: 'Metering',
      summary: 'Smart meter replacement.',
    });
  });

  it('drops position-level bullets while its projects keep theirs', () => {
    const shaped = pdf({
      includeDuties: false,
      droppedAchievementTitles: { lead: ['Commissioning', 'Safety'] },
    });
    expect(shaped.experience[0].bullets).toEqual([]);
    expect(shaped.experience[0].projects).toEqual(full.experience[0].projects);
  });

  it('keeps a position cut to zero bullets as its heading and blurb', () => {
    const shaped = pdf({
      includeDuties: false,
      droppedAchievementTitles: {
        lead: ['Commissioning', 'Safety'],
        storage: ['Sites', 'Budget', 'Handover'],
        metering: ['Coverage'],
        analyst: ['Dashboards'],
      },
    });
    expect(shaped.experience.map((position) => position.role)).toEqual([
      'Operations Lead',
      'Analyst',
    ]);
    expect(shaped.experience[1]).toMatchObject({
      summary: 'Analysed outage data.',
      bullets: [],
      projects: [],
    });
    expect(shaped.experience[0].projects.map((p) => p.bullets)).toEqual([
      undefined,
      undefined,
    ]);
  });

  it('still removes an excluded position and applies caps', () => {
    const shaped = pdf({
      excludeExperienceIds: ['analyst'],
      maxAchievementsPerPosition: 1,
      maxAchievementsPerProject: 2,
      maxProjectsPerPosition: 1,
    });
    expect(shaped.experience).toHaveLength(1);
    expect(shaped.experience[0].bullets).toEqual([
      'Runs the regional crews.',
      'Commissioning: Commissioning body',
    ]);
    expect(shaped.experience[0].projects).toHaveLength(1);
    expect(shaped.experience[0].projects[0].bullets).toHaveLength(2);
  });

  it('ignores the config headline and summary so the PDF says nothing the page does not', () => {
    const shaped = pdf({
      title: 'Different headline',
      summary: 'Different summary.',
      name: 'Application config',
      maxAchievementsPerPosition: 1,
    });
    expect(shaped.title).toBe(full.title);
    expect(shaped.summary).toBe(full.summary);
    expect(shaped.name).toBe(full.name);
    const published = new Set(texts(full));
    for (const text of texts(shaped)) expect(published).toContain(text);
  });

  it('never shows a section the owner hid, even through a compacted position', () => {
    const hidden = {
      ...all,
      sections: { ...all.sections, experience: false },
    };
    const shaped = pdf({ compactExperienceIds: ['analyst'] }, hidden);
    expect(shaped.experience).toEqual([]);
    expect(shaped.other).toEqual(
      projectPublicProfileSnapshot({ source, visibility: hidden }).other,
    );
  });

  it('compacts a position into additional experience when both sections are visible', () => {
    const shaped = pdf({ compactExperienceIds: ['analyst'] });
    expect(shaped.experience.map((position) => position.role)).toEqual([
      'Operations Lead',
    ]);
    expect(shaped.other.map((entry) => entry.label)).toEqual([
      'Analyst, Harbour Utilities',
      'Volunteer, Food Bank',
    ]);
  });

  it('never shows an item the page truncated or dropped', () => {
    const long = JSON.parse(JSON.stringify(source)) as ResumeSource;
    const lead = long.experience.positions[0];
    lead.duties = Array.from({ length: 10 }, (_, i) => ({ body: `Duty ${i}` }));
    lead.achievements = Array.from({ length: 25 }, (_, i) =>
      achievement(`Win ${i}`),
    );
    // Incomplete on the page (no end date), so it is not published at all.
    long.experience.positions[1].end = '';
    const published = projectPublicProfileSnapshot({
      source: long,
      visibility: all,
    });
    expect(published.experience).toHaveLength(1);
    expect(published.experience[0].bullets).toHaveLength(30);
    const shaped = projectPublicProfilePdfSnapshot({
      source: long,
      visibility: all,
      tailoring: {
        includeDuties: false,
        compactExperienceIds: ['analyst'],
        pinnedAchievementTitles: { lead: ['Win 24'] },
      },
    });
    const allowed = new Set(published.experience[0].bullets);
    expect(shaped.experience[0].bullets).toHaveLength(20);
    for (const bullet of shaped.experience[0].bullets)
      expect(allowed).toContain(bullet);
    expect(shaped.other).toEqual(published.other);
  });

  it('does not compact an unpublished stint that shares a published heading', () => {
    const twice = JSON.parse(JSON.stringify(source)) as ResumeSource;
    twice.experience.positions.push({
      ...twice.experience.positions[1],
      id: 'earlier',
      end: '',
      blurb: 'UNPUBLISHED_BLURB',
    });
    const shaped = projectPublicProfilePdfSnapshot({
      source: twice,
      visibility: all,
      tailoring: { compactExperienceIds: ['earlier', 'analyst'] },
    });
    expect(JSON.stringify(shaped)).not.toContain('UNPUBLISHED_BLURB');
    expect(shaped.other.map((entry) => entry.label)).toEqual([
      'Analyst, Harbour Utilities',
      'Volunteer, Food Bank',
    ]);
  });

  it('treats a null config key as absent', () => {
    expect(
      pdf({
        includePositionIds: null,
        maxAchievementsPerPosition: null,
      } as never),
    ).toEqual(full);
  });

  it('refuses a config key of the wrong shape instead of selecting nothing', () => {
    expect(() =>
      pdf({ droppedAchievementTitles: { lead: 7 } } as never),
    ).toThrow();
    expect(() => pdf({ excludeExperienceIds: 'analyst' } as never)).toThrow();
  });

  it('honours hideSkills and leaves the source untouched', () => {
    const before = JSON.stringify(source);
    expect(pdf({ hideSkills: true }).skills).toEqual([]);
    expect(JSON.stringify(source)).toBe(before);
  });
});
