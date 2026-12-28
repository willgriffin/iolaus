import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import type { PublicProfileSnapshotV1 } from '$lib/public-profile-contract';
import PublicProfileResume from './PublicProfileResume.svelte';

const snapshot = {
  version: 1,
  name: 'Avery Rivera',
  title: 'Operations Lead',
  summary: 'Leads operations.',
  links: [],
  experience: [
    {
      role: 'Operations Lead',
      company: 'Northwind Renewables',
      start: '2021-03',
      end: '',
      summary: 'Coordinates field reliability.',
      bullets: [],
      projects: [
        {
          name: 'Grid telemetry',
          summary: 'Modernized regional monitoring.',
          bullets: ['Cut false alarms.'],
        },
        { name: 'Field tablets', bullets: [] },
      ],
    },
  ],
  education: [],
  other: [],
  skills: [],
} as unknown as PublicProfileSnapshotV1;

/** Text as a reader sees it: tags and SSR hydration comments removed. */
function visibleText(body: string): string {
  return body
    .replace(/<!--.*?-->/gu, '')
    .replace(/<[^>]+>/gu, '')
    .replace(/\s+/gu, ' ');
}

describe('PublicProfileResume', () => {
  it('separates a project name from the dash before its summary', () => {
    const { body } = render(PublicProfileResume, { props: { snapshot } });
    const text = visibleText(body);

    expect(text).toContain('Grid telemetry — Modernized regional monitoring.');
    expect(text).not.toContain('Grid telemetry—');
    // A project with no summary has no dash and no stray space after its name.
    expect(body.replace(/<!--.*?-->/gu, '')).toMatch(
      /<strong[^>]*>Field tablets<\/strong><\/div>/u,
    );
  });

  it('keeps a project name and summary in one block with its bullets outside', () => {
    const { body } = render(PublicProfileResume, { props: { snapshot } });
    const markup = body.replace(/<!--.*?-->/gu, '');

    expect(markup).toMatch(
      /<div class="keep[^"]*"><strong[^>]*>Grid telemetry<\/strong> <span class="dash[^"]*" aria-hidden="true">—<\/span> Modernized regional monitoring\.<\/div><ul[^>]*><li[^>]*>Cut false alarms\.<\/li><\/ul>/u,
    );
  });
});
