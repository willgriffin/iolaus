import { render } from 'svelte/server';
import { describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ page: { status: 404 } }));
vi.mock('$app/state', () => state);

import ErrorPage from './+error.svelte';

describe('+error.svelte', () => {
  it('renders a branded 404 with a way home and a way to get help', () => {
    state.page.status = 404;
    const { body } = render(ErrorPage);
    expect(body).toContain('We could not find that page');
    expect(body).toContain('href="/"');
    expect(body).toContain('mailto:support@jobgeni.us');
    expect(body).toContain('SUPPORT.md');
  });

  it('renders a generic message for server errors', () => {
    state.page.status = 500;
    const { body } = render(ErrorPage);
    expect(body).toContain('Something went wrong');
    expect(body).toContain('>500<');
  });
});
