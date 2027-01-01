import { render } from 'svelte/server';
import { describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  page: { status: 404, data: {} as Record<string, unknown> },
}));
vi.mock('$app/state', () => state);

import ErrorPage from './+error.svelte';

const hosted = {
  shell: {
    appName: 'JobGenius',
    publicCatalog: true,
    support: { href: 'mailto:support@jobgeni.us', label: 'support@jobgeni.us' },
  },
};

describe('+error.svelte', () => {
  it('renders a branded 404 with a way home and a way to get help', () => {
    state.page.status = 404;
    state.page.data = hosted;
    const { body } = render(ErrorPage);
    expect(body).toContain('We could not find that page');
    expect(body).toContain('href="/"');
    expect(body).toContain('href="/opportunities"');
    expect(body).toContain('mailto:support@jobgeni.us');
    expect(body).toContain('SUPPORT.md');
  });

  it('uses accurate copy for other client errors', () => {
    state.page.status = 403;
    state.page.data = hosted;
    const { body } = render(ErrorPage);
    expect(body).toContain('That request could not be completed');
    expect(body).not.toContain('We could not find');
  });

  it('renders a generic message for server errors', () => {
    state.page.status = 500;
    state.page.data = hosted;
    const { body } = render(ErrorPage);
    expect(body).toContain('Something went wrong');
    expect(body).toContain('>500<');
  });

  it('omits search and hosted contacts when not configured', () => {
    state.page.status = 404;
    state.page.data = {
      shell: {
        appName: 'My Jobs',
        publicCatalog: false,
        support: null,
      },
    };
    const { body } = render(ErrorPage);
    expect(body).toContain('My Jobs');
    expect(body).not.toContain('/opportunities');
    expect(body).not.toContain('jobgeni.us');
    expect(body).toContain('SUPPORT.md');
  });
});
