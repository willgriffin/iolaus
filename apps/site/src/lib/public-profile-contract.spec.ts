import { describe, expect, it } from 'vitest';
import {
  type PublicProfileSnapshotV1,
  publicProfileVisibilityFromSnapshot,
} from './public-profile-contract';

const empty: PublicProfileSnapshotV1 = {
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
const position = {
  role: 'Nurse',
  company: 'Clinic',
  start: '2020',
  end: 'Present',
  summary: 'Ward nursing.',
  bullets: [],
  projects: [],
};

describe('visibility read back from a reviewed snapshot', () => {
  it('offers no contact field the snapshot did not carry', () => {
    expect(publicProfileVisibilityFromSnapshot(empty).contacts).toEqual({
      email: false,
      phone: false,
      location: false,
      links: false,
    });
  });

  it('offers exactly the contact fields the snapshot carried', () => {
    expect(
      publicProfileVisibilityFromSnapshot({
        ...empty,
        location: 'Synthetic City',
        links: [{ label: 'Site', url: 'https://example.invalid/' }],
      }).contacts,
    ).toEqual({ email: false, phone: false, location: true, links: true });
    expect(
      publicProfileVisibilityFromSnapshot({
        ...empty,
        email: 'nurse@example.invalid',
        phone: '555-0100',
      }).contacts,
    ).toEqual({ email: true, phone: true, location: false, links: false });
  });

  it('keeps a withheld section off and a shown section on', () => {
    expect(
      publicProfileVisibilityFromSnapshot({
        ...empty,
        experience: [position],
        skills: [{ label: 'Clinical', skills: ['Triage'] }],
      }).sections,
    ).toEqual({
      experience: true,
      education: false,
      other: false,
      skills: true,
    });
  });
});
