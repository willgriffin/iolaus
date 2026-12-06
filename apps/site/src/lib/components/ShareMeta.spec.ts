import { render } from 'svelte/server';
import { describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  page: {
    url: new URL('https://jobgeni.us/opportunities?q=rust&cursor=abc'),
    data: {} as Record<string, unknown>,
  },
}));
vi.mock('$app/state', () => state);

import ShareMeta from './ShareMeta.svelte';

describe('ShareMeta', () => {
  it('emits canonical, Open Graph and Twitter tags without query strings', () => {
    const { head } = render(ShareMeta, {
      props: { title: 'T', description: 'D' },
    });
    expect(head).toContain(
      'rel="canonical" href="https://jobgeni.us/opportunities"',
    );
    expect(head).toContain('property="og:title" content="T"');
    expect(head).toContain('property="og:description" content="D"');
    expect(head).toContain('property="og:type" content="website"');
    expect(head).toContain(
      'property="og:image" content="https://jobgeni.us/og-card.png"',
    );
    expect(head).toContain('name="twitter:card" content="summary_large_image"');
  });

  it('prefers the configured public origin over the request origin', () => {
    state.page.url = new URL('http://internal:3000/opportunities');
    state.page.data = { shell: { origin: 'https://jobgeni.us' } };
    const { head } = render(ShareMeta, {
      props: { title: 'T', description: 'D' },
    });
    expect(head).toContain('href="https://jobgeni.us/opportunities"');
    expect(head).not.toContain('internal:3000');
  });
});
