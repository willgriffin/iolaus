import type { ResumeSource } from '@willgriffin/iolaus-resume';
import { describe, expect, it } from 'vitest';
import type {
  CareerEditorSection,
  CareerSectionKey,
} from './career-management';
import { buildCareerPresentation } from './career-presentation';

function fixture() {
  const keys: CareerSectionKey[] = [
    'profile',
    'experiences',
    'projects',
    'achievements',
    'duties',
    'education',
    'other',
    'links',
    'skillCategories',
    'skillGroups',
  ];
  const rows: Record<CareerSectionKey, Record<string, unknown>[]> = {
    profile: [],
    experiences: [],
    projects: [],
    achievements: [],
    duties: [],
    education: [],
    other: [],
    links: [],
    skillCategories: [],
    skillGroups: [],
  };
  rows.profile = [
    { id: 'profile', name: 'Alex Rivera', summary: 'Canonical summary' },
  ];
  rows.experiences = [
    {
      id: 'raw-experience',
      experienceKey: 'canonical-experience',
      summary: 'Short summary',
    },
    {
      id: 'missing-company',
      experienceKey: 'hidden-experience',
      summary: 'Hidden details',
    },
  ];
  rows.projects = [
    {
      id: 'raw-project',
      projectKey: 'canonical-project',
      experienceId: 'raw-experience',
      name: 'Project',
    },
    {
      id: 'orphan-project',
      projectKey: 'orphan-key',
      experienceId: 'absent-parent',
      name: 'Orphan project',
    },
  ];
  rows.achievements = [
    {
      id: 'project-only',
      projectId: 'raw-project',
      experienceId: 'raw-experience',
      resumePlacement: 'project',
      title: 'Project achievement',
      body: 'Original source body',
    },
    {
      id: 'both',
      projectId: 'raw-project',
      experienceId: 'raw-experience',
      resumePlacement: 'both',
      title: 'Both locations',
      body: 'Original both body',
    },
  ];
  rows.education = [
    { id: 'valid-education', title: 'Degree', detail: 'Original detail' },
    { id: 'hidden-education', title: 'Incomplete degree', detail: '' },
  ];
  rows.other = [
    {
      id: 'valid-other',
      role: 'Developer',
      company: 'Example',
      period: '2020',
      body: '',
    },
    { id: 'hidden-other', role: 'Developer', company: '', period: '2020' },
  ];
  rows.skillCategories = [
    {
      id: 'raw-category',
      categoryKey: 'canonical-category',
      label: 'Languages',
    },
  ];
  const projectAchievement = {
    id: 'project-only',
    title: 'Project achievement',
    body: 'Original source body',
    tags: [],
  };
  const both = {
    id: 'both',
    title: 'Both locations',
    body: 'Original both body',
    tags: [],
  };
  const source: ResumeSource = {
    profile: {
      name: 'Alex Rivera',
      title: 'Engineer',
      email: '',
      links: [],
      summary: 'Canonical summary',
    },
    skills: {
      skillGroups: [],
      groups: [
        {
          id: 'canonical-category',
          label: 'Languages',
          skills: Array.from({ length: 30 }, (_, index) => ({
            id: 'skill-' + index,
            label: 'Skill ' + index,
          })),
        },
      ],
    },
    experience: {
      positions: [
        {
          id: 'canonical-experience',
          role: 'Staff Engineer',
          company: 'Northstar',
          start: '2020',
          end: 'Present',
          blurb: 'Short summary',
          achievements: [both],
          projects: [
            {
              id: 'canonical-project',
              name: 'Project',
              achievements: [projectAchievement, both],
            },
          ],
        },
      ],
      other: [
        {
          role: 'Developer',
          company: 'Example',
          period: '2020',
          body: '',
          tags: [],
        },
      ],
      education: [
        { title: 'Degree', institution: '', detail: 'Original detail' },
      ],
    },
  };
  const sections: CareerEditorSection[] = keys.map((key) => ({
    key,
    label: key,
    href: '/admin/' + key,
    fields: [],
    records: rows[key].map((row) => ({ id: String(row.id), values: {} })),
  }));
  const dependencies = {
    experienceRoles: [
      { experienceId: 'raw-experience', titleSnapshot: 'Staff Engineer' },
      { experienceId: 'missing-company', titleSnapshot: 'Developer' },
    ],
    experienceCompanies: [
      { experienceId: 'raw-experience', companyNameSnapshot: 'Northstar' },
    ],
    skillMembers: [
      {
        id: 'excluded-skill',
        categoryId: 'raw-category',
        label: 'Excluded skill',
        useOnResume: false,
      },
    ],
  };
  return { source, rows, sections, dependencies };
}
describe('Resume record presentation', () => {
  it('places an included project bullet under its actual canonical parent even when its other raw relationship is excluded', () => {
    const f = fixture();
    f.rows.achievements[0].experienceId = 'missing-company';
    const data = buildCareerPresentation(
      f.source,
      f.sections,
      f.rows,
      f.dependencies,
      'default',
    );
    expect(
      data.sections.find((section) => section.key === 'achievements')
        ?.records[0].presentation,
    ).toMatchObject({ inResume: true, parentExperienceId: 'raw-experience' });
  });
  it('uses raw record IDs and canonical stable keys, while keeping all metadata read only', () => {
    const f = fixture();
    const before = JSON.stringify(f);
    const data = buildCareerPresentation(
      f.source,
      f.sections,
      f.rows,
      f.dependencies,
      'default',
    );
    const experience = data.sections.find(
      (section) => section.key === 'experiences',
    )?.records[0];
    expect(experience?.id).toBe('raw-experience');
    expect(experience?.presentation).toMatchObject({
      title: 'Staff Engineer · Northstar',
      context: '2020 – Present',
      inResume: true,
    });
    expect(JSON.stringify(f)).toBe(before);
  });
  it('classifies missing relationships, orphan projects and incomplete education with truthful reasons', () => {
    const f = fixture();
    const data = buildCareerPresentation(
      f.source,
      f.sections,
      f.rows,
      f.dependencies,
      'default',
    );
    for (const [key, id] of [
      ['experiences', 'missing-company'],
      ['projects', 'orphan-project'],
      ['education', 'hidden-education'],
      ['other', 'hidden-other'],
    ]) {
      const record = data.sections
        .find((section) => section.key === key)
        ?.records.find((row) => row.id === id);
      expect(record?.presentation?.inResume).toBe(false);
      expect(record?.presentation?.hiddenReason).toBeTruthy();
    }
    expect(data.skillExclusions).toEqual([
      {
        id: 'excluded-skill',
        title: 'Excluded skill',
        context: 'Languages',
        href: '/admin/skills',
      },
    ]);
  });
  it('keeps project-only and both-placement bullets included globally, without duplicates', () => {
    const f = fixture();
    const data = buildCareerPresentation(
      f.source,
      f.sections,
      f.rows,
      f.dependencies,
      'default',
    );
    const achievements = data.sections.find(
      (section) => section.key === 'achievements',
    )?.records;
    expect(
      achievements?.map((record) => [record.id, record.presentation?.inResume]),
    ).toEqual([
      ['project-only', true],
      ['both', true],
    ]);
    expect(
      achievements?.every(
        (record) =>
          record.presentation?.parentExperienceId === 'raw-experience',
      ),
    ).toBe(true);
  });
  it('bounds previews and shows only three skill labels plus the remaining count', () => {
    const f = fixture();
    f.rows.profile[0].summary = 'x'.repeat(1000);
    const data = buildCareerPresentation(
      f.source,
      f.sections,
      f.rows,
      f.dependencies,
      'default',
    );
    const preview = data.sections.find((section) => section.key === 'profile')
      ?.records[0].presentation?.preview;
    expect(preview?.length).toBeLessThanOrEqual(160);
    expect(preview).toBe(`${'x'.repeat(157)}…`);
    expect(
      data.sections.find((section) => section.key === 'skillCategories')
        ?.records[0].presentation?.preview,
    ).toBe('Skill 0 · Skill 1 · Skill 2 · +27 more');
  });
  it('does not infer membership from titles or duplicate stable keys', () => {
    const f = fixture();
    f.rows.experiences.push({
      id: 'ambiguous',
      experienceKey: 'canonical-experience',
      summary: 'Same title unrelated native record',
    });
    f.sections
      .find((section) => section.key === 'experiences')
      ?.records.push({ id: 'ambiguous', values: {} });
    const data = buildCareerPresentation(
      f.source,
      f.sections,
      f.rows,
      f.dependencies,
      'default',
    );
    expect(
      data.sections
        .find((section) => section.key === 'experiences')
        ?.records.filter((record) =>
          ['raw-experience', 'ambiguous'].includes(record.id),
        )
        .every((record) => record.presentation?.inResume === null),
    ).toBe(true);
  });
  it('uses canonical string normalization before classifying whitespace fields or stable keys', () => {
    const f = fixture();
    f.rows.education[1].title = '   ';
    f.rows.education[1].detail = '   ';
    f.rows.other[1].company = '   ';
    f.rows.experiences[0].experienceKey = '  canonical-experience  ';
    const data = buildCareerPresentation(
      f.source,
      f.sections,
      f.rows,
      f.dependencies,
      'default',
    );
    expect(
      data.sections.find((section) => section.key === 'education')?.records[1]
        .presentation?.inResume,
    ).toBe(false);
    expect(
      data.sections.find((section) => section.key === 'other')?.records[1]
        .presentation?.inResume,
    ).toBe(false);
    expect(
      data.sections.find((section) => section.key === 'experiences')?.records[0]
        .presentation?.inResume,
    ).toBe(true);
  });
  it('reports incomplete bounded reads and does not turn unavailable records into hidden entries', () => {
    const f = fixture();
    f.dependencies.experienceRoles = Array.from({ length: 1000 }, () => ({
      experienceId: 'raw-experience',
      titleSnapshot: 'Staff Engineer',
    }));
    const data = buildCareerPresentation(
      f.source,
      f.sections,
      f.rows,
      f.dependencies,
      'default',
    );
    expect(data.loadedComplete).toBe(false);
    expect(
      data.sections.find((section) => section.key === 'experiences')?.records[1]
        .presentation?.inResume,
    ).toBeNull();
    expect(
      data.sections.find((section) => section.key === 'projects')?.records[1]
        .presentation?.inResume,
    ).toBeNull();
  });
  it('keeps stored skill evidence private to the career presentation with role and usage dates distinct', () => {
    const f = fixture();
    f.rows.skillGroups = [
      {
        id: 'group-1',
        groupKey: 'group-1',
        label: 'Platform',
        evidenceJson: JSON.stringify([
          {
            proposalExperienceId: 'proposal-1',
            experienceId: 'raw-experience',
            role: 'Staff Engineer',
            company: 'Northstar',
            roleStartDate: '2020-01',
            roleEndDate: '2024-01',
            usage: 'Built services.',
            depth: 'hands_on',
            quote: 'Built a service.',
            page: 1,
            startDate: '2022-02',
            endDate: '2022-09',
          },
        ]),
      },
    ];
    f.sections
      .find((section) => section.key === 'skillGroups')
      ?.records.push({ id: 'group-1', values: {} });
    const data = buildCareerPresentation(
      f.source,
      f.sections,
      f.rows,
      f.dependencies,
      'default',
    );
    expect(
      data.sections.find((section) => section.key === 'skillGroups')?.records[0]
        .presentation?.evidence,
    ).toEqual([
      expect.objectContaining({
        role: 'Staff Engineer',
        company: 'Northstar',
        roleStartDate: '2020-01',
        roleEndDate: '2024-01',
        startDate: '2022-02',
        endDate: '2022-09',
      }),
    ]);
  });
  it('reports records under an experience or project the owner hid as hidden by choice, not as unavailable', () => {
    const f = fixture();
    const add = (key: CareerSectionKey, row: Record<string, unknown>) => {
      f.rows[key].push(row);
      f.sections
        .find((section) => section.key === key)
        ?.records.push({ id: String(row.id), values: {} });
    };
    // A complete experience (role and company) that is switched off.
    add('experiences', {
      id: 'off-experience',
      experienceKey: 'off-experience-key',
      useOnResume: false,
    });
    f.dependencies.experienceRoles.push({
      experienceId: 'off-experience',
      titleSnapshot: 'Consultant',
    });
    f.dependencies.experienceCompanies.push({
      experienceId: 'off-experience',
      companyNameSnapshot: 'Harbor',
    });
    add('projects', {
      id: 'project-under-off',
      projectKey: 'project-under-off-key',
      experienceId: 'off-experience',
      name: 'Rollout',
    });
    add('achievements', {
      id: 'bullet-under-off',
      experienceId: 'off-experience',
      body: 'Bullet on the hidden experience',
    });
    add('duties', {
      id: 'duty-under-off-project',
      projectId: 'project-under-off',
      body: 'Duty on a project of the hidden experience',
    });
    // A project switched off under an experience that is shown.
    add('projects', {
      id: 'off-project',
      projectKey: 'off-project-key',
      experienceId: 'raw-experience',
      name: 'Shelved',
      useOnResume: false,
    });
    add('achievements', {
      id: 'bullet-under-off-project',
      projectId: 'off-project',
      body: 'Bullet on the hidden project',
    });
    const data = buildCareerPresentation(
      f.source,
      f.sections,
      f.rows,
      f.dependencies,
      'default',
    );
    const presentation = (key: CareerSectionKey, id: string) =>
      data.sections
        .find((section) => section.key === key)
        ?.records.find((record) => record.id === id)?.presentation;
    const withExperience = {
      inResume: false,
      hiddenWithParent: true,
      hiddenReason: 'Hidden because its experience is not shown on the resume.',
    };
    expect(presentation('experiences', 'off-experience')).toMatchObject({
      inResume: false,
      manuallyExcluded: true,
      hiddenReason: 'Hidden from the canonical resume.',
    });
    expect(presentation('projects', 'project-under-off')).toMatchObject(
      withExperience,
    );
    expect(presentation('achievements', 'bullet-under-off')).toMatchObject(
      withExperience,
    );
    expect(presentation('duties', 'duty-under-off-project')).toMatchObject(
      withExperience,
    );
    expect(presentation('projects', 'off-project')).toMatchObject({
      inResume: false,
      manuallyExcluded: true,
    });
    expect(
      presentation('achievements', 'bullet-under-off-project'),
    ).toMatchObject({
      inResume: false,
      hiddenWithParent: true,
      hiddenReason: 'Hidden because its project is not shown on the resume.',
    });
    // Records that are switched off themselves, or simply shown, are not
    // "hidden with a parent".
    expect(
      presentation('experiences', 'off-experience')?.hiddenWithParent,
    ).toBeUndefined();
    expect(
      presentation('projects', 'off-project')?.hiddenWithParent,
    ).toBeUndefined();
    expect(
      presentation('projects', 'raw-project')?.hiddenWithParent,
    ).toBeUndefined();
  });
  it('keeps a record switched off on its own marked as manually excluded under a hidden experience', () => {
    const f = fixture();
    const add = (key: CareerSectionKey, row: Record<string, unknown>) => {
      f.rows[key].push(row);
      f.sections
        .find((section) => section.key === key)
        ?.records.push({ id: String(row.id), values: {} });
    };
    add('experiences', {
      id: 'off-experience',
      experienceKey: 'off-experience-key',
      useOnResume: false,
    });
    add('achievements', {
      id: 'off-bullet',
      experienceId: 'off-experience',
      body: 'Switched off itself, under a hidden experience',
      useOnResume: false,
    });
    const data = buildCareerPresentation(
      f.source,
      f.sections,
      f.rows,
      f.dependencies,
      'default',
    );
    expect(
      data.sections
        .find((section) => section.key === 'achievements')
        ?.records.find((record) => record.id === 'off-bullet')?.presentation,
    ).toMatchObject({
      inResume: false,
      manuallyExcluded: true,
      hiddenWithParent: true,
      hiddenReason: 'Hidden from the canonical resume.',
    });
  });
  it('still reports an ambiguous experience and its records as unavailable when it is hidden', () => {
    const f = fixture();
    for (const id of ['twin-a', 'twin-b']) {
      const row = {
        id,
        experienceKey: 'twin-key',
        useOnResume: id === 'twin-a' ? false : undefined,
      };
      f.rows.experiences.push(row);
      f.sections
        .find((section) => section.key === 'experiences')
        ?.records.push({ id, values: {} });
    }
    const bullet = { id: 'twin-bullet', experienceId: 'twin-a', body: 'Body' };
    f.rows.achievements.push(bullet);
    f.sections
      .find((section) => section.key === 'achievements')
      ?.records.push({ id: 'twin-bullet', values: {} });
    const data = buildCareerPresentation(
      f.source,
      f.sections,
      f.rows,
      f.dependencies,
      'default',
    );
    expect(
      data.sections
        .find((section) => section.key === 'achievements')
        ?.records.find((record) => record.id === 'twin-bullet')?.presentation,
    ).toMatchObject({
      inResume: null,
      hiddenReason: 'Canonical membership is unavailable for the loaded data.',
    });
  });
  it('explains an other-experience entry the resume leaves out because its role is switched off as an experience', () => {
    const f = fixture();
    f.rows.experiences[0].useOnResume = false;
    f.rows.other.push({
      id: 'kept-other',
      role: 'Consultant',
      company: 'Example',
      period: '2018',
    });
    f.sections
      .find((section) => section.key === 'other')
      ?.records.push({ id: 'kept-other', values: {} });
    // The assembled resume kept one entry and left the duplicate out.
    f.source.experience.positions = [];
    f.source.experience.other = [
      { role: 'Consultant', company: 'Example', period: '2018', body: '' },
    ];

    const data = buildCareerPresentation(
      f.source,
      f.sections,
      f.rows,
      f.dependencies,
      'default',
    );
    const other = data.sections.find((section) => section.key === 'other');
    const byId = (id: string) =>
      other?.records.find((record) => record.id === id)?.presentation;

    expect(byId('valid-other')).toMatchObject({
      hiddenReason: expect.stringContaining('switched off under Experience'),
      inResume: false,
    });
    // Its own switch is still on and still offered: it is neither shown as
    // switched off by hand nor locked to the experience.
    expect(byId('valid-other')?.hiddenWithParent).toBeUndefined();
    expect(byId('valid-other')?.manuallyExcluded).toBeUndefined();
    expect(byId('kept-other')).toMatchObject({ inResume: true });
    expect(byId('kept-other')?.hiddenWithParent).toBeUndefined();
    // An incomplete entry keeps its own explanation.
    expect(byId('hidden-other')).toMatchObject({
      hiddenReason: 'Add a role, company and period to render this entry.',
      inResume: false,
    });
  });

  it('does not guess at a left-out other-experience entry when no experience is switched off', () => {
    const f = fixture();
    f.source.experience.other = [];

    const data = buildCareerPresentation(
      f.source,
      f.sections,
      f.rows,
      f.dependencies,
      'default',
    );

    expect(
      data.sections.find((section) => section.key === 'other')?.records[0]
        .presentation,
    ).toMatchObject({ inResume: true });
  });
});
