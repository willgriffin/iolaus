import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import PublicProfilePage from './+page.svelte';

const base = {
  identity: null,
  profiles: [{ id: 'profile', label: 'Nurse' }],
  tailoringConfigs: [],
  prepared: null,
  previousVisibility: null,
  publicUrl: null,
};
const published = {
  id: 'identity',
  handle: 'synthetic-nurse',
  candidateProfileId: 'profile',
  status: 'published' as const,
  revision: 1,
  currentRevisionId: 'revision',
};

function checkedBoxes(data: Record<string, unknown>): string[] {
  const { body } = render(PublicProfilePage, {
    props: { data: data as never, form: null },
  });
  const boxes = [
    ...body.matchAll(/<input type="checkbox" name="([a-z]+)"([^>]*)>/g),
  ];
  expect(boxes.map((box) => box[1]).sort()).toEqual(
    [
      'education',
      'email',
      'experience',
      'links',
      'location',
      'other',
      'phone',
      'skills',
    ].sort(),
  );
  return boxes
    .filter((box) => /\bchecked\b/.test(box[2]))
    .map((box) => box[1])
    .sort();
}

describe('public profile prepare form defaults', () => {
  it('keeps every contact field off and every section on for a first prepare', () => {
    expect(checkedBoxes(base)).toEqual([
      'education',
      'experience',
      'other',
      'skills',
    ]);
  });

  it('keeps the first-prepare defaults when there is an identity but no reviewed version', () => {
    expect(
      checkedBoxes({
        ...base,
        identity: {
          ...published,
          status: 'unpublished',
          currentRevisionId: null,
        },
      }),
    ).toEqual(['education', 'experience', 'other', 'skills']);
  });

  it('starts an update from the choices of the version last reviewed', () => {
    expect(
      checkedBoxes({
        ...base,
        identity: published,
        previousVisibility: {
          contacts: {
            email: false,
            phone: false,
            location: true,
            links: true,
          },
          sections: {
            experience: true,
            education: true,
            other: false,
            skills: true,
          },
        },
      }),
    ).toEqual(['education', 'experience', 'links', 'location', 'skills']);
  });

  it('never turns a contact field on that the last version had off', () => {
    const checked = checkedBoxes({
      ...base,
      identity: published,
      previousVisibility: {
        contacts: { email: false, phone: false, location: false, links: false },
        sections: {
          experience: true,
          education: true,
          other: true,
          skills: true,
        },
      },
    });
    for (const field of ['email', 'phone', 'location', 'links'])
      expect(checked).not.toContain(field);
  });
});
