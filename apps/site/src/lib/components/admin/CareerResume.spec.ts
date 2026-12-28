import { render } from 'svelte/server';
import { describe, expect, it, vi } from 'vitest';
import CareerResume from './CareerResume.svelte';
import { data } from './career-resume-fixture';

vi.mock('$app/navigation', () => ({ beforeNavigate: vi.fn() }));

describe('Resume progressive management', () => {
  it('starts with short canonical preview cards and no forms or full child content', () => {
    const { body } = render(CareerResume, { props: { data } });
    expect(body).not.toContain('<h1');
    expect(body).toContain('role="tablist"');
    expect(body).toMatch(/id="resume-tab-details"[^>]*aria-selected="true"/);
    expect(body).toContain('id="resume-panel-details"');
    expect(body).toContain('Alex Rivera');
    expect(body).not.toContain('Staff Engineer · Northstar');
    expect(body).toContain('Canonical summary');
    expect(body).toContain('action="?/visibility"');
    expect(body).not.toContain('id="resume-inline-editor"');
    expect(body).not.toContain('<textarea');
    expect(body).not.toContain('Full achievement body');
    expect(body).not.toContain('Short achievement preview');
    expect(body).not.toContain('Hidden experience body');
    expect(body).toContain('aria-label="Edit Alex Rivera"');
    expect(body).toContain('record-summary');
  });
  it('exposes view-only hidden controls and counts for Details', () => {
    const { body } = render(CareerResume, { props: { data } });
    expect(body).toContain('Show hidden education');
    expect(body).toContain('aria-pressed="false"');
    expect(body).toContain('hidden');
    expect(body.replace(/<!--.*?-->/g, '')).toMatch(
      /0 in resume · 1 loaded\s*· 1 hidden/,
    );
    expect(body).not.toContain('name="useOnResume"');
    expect(body).not.toContain('name="candidateProfileId"');
    expect(body).toContain('Hide summary from resume');
    expect(body).toContain('action="?/visibility"');
  });
  it('keeps Details management links and replaces the heading and PDF link with tabs', () => {
    const { body } = render(CareerResume, { props: { data } });
    expect(body).not.toContain('Preview &amp; PDFs');
    expect(body).not.toContain('href="/admin/resume"');
    expect(body).toContain('href="/admin/candidate-profiles"');
    expect(body).toContain('href="/admin/education"');
    expect(body).toContain('id="resume-tab-skills"');
    expect(body).not.toContain('Generate resume');
  });
  it('offers no hide button on a record that is hidden only with its parent, and keeps the show button when it is also switched off itself', () => {
    // Server rendering shows only the first tab, and the component decides on
    // the flags alone, so the record on that tab stands in for a hidden child.
    const withFlags = (flags: {
      hiddenWithParent?: boolean;
      manuallyExcluded?: boolean;
    }) => ({
      ...data,
      sections: data.sections.map((section) =>
        section.key === 'profile'
          ? {
              ...section,
              records: section.records.map((record) => ({
                ...record,
                presentation: record.presentation && {
                  ...record.presentation,
                  ...flags,
                },
              })),
            }
          : section,
      ),
    });
    const plain = render(CareerResume, { props: { data } }).body;
    const withParent = render(CareerResume, {
      props: { data: withFlags({ hiddenWithParent: true }) },
    }).body;
    const both = render(CareerResume, {
      props: {
        data: withFlags({ hiddenWithParent: true, manuallyExcluded: true }),
      },
    }).body;
    expect(plain).toContain('aria-label="Hide summary from resume"');
    expect(withParent).not.toContain('action="?/visibility"');
    expect(withParent).not.toContain('aria-label="Hide summary from resume"');
    expect(withParent).toContain('aria-label="Edit Alex Rivera"');
    expect(both).toContain('aria-label="Show summary on resume"');
  });
  it('offers no manage link for a section that has no admin page', () => {
    const { body } = render(CareerResume, {
      props: {
        data: {
          ...data,
          sections: data.sections.map((section) =>
            section.key === 'education' ? { ...section, href: null } : section,
          ),
        },
      },
    });
    expect(body).not.toContain('href="/admin/education"');
    expect(body).not.toContain('href="null"');
    expect(body).not.toMatch(/<a[^>]*>Manage education/);
    expect(body).toContain('href="/admin/candidate-profiles"');
  });
  it('provides stable section focus targets even when a saved record leaves the default view', () => {
    const { body } = render(CareerResume, { props: { data } });
    expect(body).toContain('id="resume-hidden-education"');
    expect(body).toContain('id="resume-hidden-summary"');
    expect(body).toContain('role="status"');
    expect(body).not.toContain('Incomplete degree');
  });
  it('distinguishes bounded incomplete data from hidden entries or empty data', () => {
    const { body } = render(CareerResume, {
      props: { data: { ...data, loadedComplete: false } },
    });
    expect(body).toContain('Only part of the available data is loaded');
    expect(body).toContain('unavailable entries are not classified as hidden');
    expect(body).toContain('No entries on your resume.');
    expect(body).toContain('Show hidden to review excluded entries.');
  });
  it('escapes stored preview text without clickable stored URL injection', () => {
    const unsafe = {
      ...data,
      sections: data.sections.map((section) => ({
        ...section,
        records: section.records.map((record) => ({
          ...record,
          presentation: record.presentation
            ? {
                ...record.presentation,
                preview: '<script>alert(1)</script> javascript:alert(2)',
              }
            : undefined,
        })),
      })),
    };
    const { body } = render(CareerResume, { props: { data: unsafe } });
    expect(body).not.toContain('<script>alert(1)</script>');
    expect(body).toContain('&lt;script');
    expect(body).not.toContain('href="javascript:');
  });
});
