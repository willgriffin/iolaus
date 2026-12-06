import { render } from 'svelte/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('$app/state', () => ({
  page: { url: new URL('https://jobgeni.us/opportunities?q=rust&cursor=abc') },
}));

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
});
