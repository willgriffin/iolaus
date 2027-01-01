// @vitest-environment happy-dom
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicOpportunity } from '$lib/public-opportunity-contract.js';

const client = vi.hoisted(() => ({
  mutate: vi.fn(),
  load: vi.fn(),
  mergeGuest: vi.fn(),
  destroy: vi.fn(),
  refreshAvailable: vi.fn(),
  getEntries: vi.fn(),
}));
vi.mock('$app/navigation', () => ({ replaceState: vi.fn() }));
vi.mock('$app/state', () => ({
  page: {
    url: new URL('http://localhost/opportunities?search=test'),
    state: {},
  },
}));
vi.mock('$lib/shortlist-client.js', () => ({
  createShortlistClient: () => client,
}));

import Harness from './SearchTriageRaceHarness.svelte';

let component: ReturnType<typeof mount> | undefined;
let target: HTMLDivElement;
const deferred = () => {
  let resolve!: () => void, reject!: (error: Error) => void;
  const promise = new Promise<void>((next, fail) => {
    resolve = next;
    reject = fail;
  });
  return { promise, resolve, reject };
};
function opportunity(id: string): PublicOpportunity {
  return {
    id,
    title: `Role ${id}`,
    normalized_title: `Role ${id}`,
    company: null,
    location: { text: '', countries: [], remote: null, timezones: [] },
    seniority: 'unknown',
    function: '',
    employment_type: '',
    work_mode: '',
    skills: { required: [], preferred: [] },
    compensation: null,
    posted_at: null,
    updated_at: '2026-01-01T00:00:00.000Z',
    expires_at: null,
    analysis_version: 'test',
    source_content_version: 1,
    posting_url: `https://jobs.test/${id}`,
    url: `/opportunities/${id}`,
  };
}
function button(name: string) {
  const found = [...target.querySelectorAll<HTMLButtonElement>('button')].find(
    (item) =>
      item.getAttribute('aria-label') === name ||
      item.textContent?.trim() === name,
  );
  if (!found) throw new Error(`Missing ${name}`);
  return found;
}
beforeEach(() =>
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline'))),
);
afterEach(async () => {
  if (component) await unmount(component);
  component = undefined;
  target?.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('SearchTriage delayed mutations', () => {
  it('restores the only card when Undo starts at the end of a deck', async () => {
    client.load.mockResolvedValue([]);
    client.mergeGuest.mockResolvedValue(undefined);
    client.mutate.mockResolvedValue(undefined);
    target = document.createElement('div');
    document.body.append(target);
    component = mount(Harness, { target });
    component.replaceDeck([opportunity('A')]);
    await new Promise((resolve) => setTimeout(resolve));
    await tick();
    flushSync();
    client.mutate.mockClear();
    button('Save').click();
    await tick();
    flushSync();
    expect(target.textContent).toContain('You have reached the end');
    button('Undo last choice').click();
    await tick();
    flushSync();
    expect(target.textContent).toContain('Role A');
    expect(button('Undo last choice').disabled).toBe(true);
  });

  it('does not show a rejected old decision on a replacement deck', async () => {
    const saveA = deferred();
    client.load.mockResolvedValue([]);
    client.mergeGuest.mockResolvedValue(undefined);
    client.mutate.mockImplementation(
      (_opportunity: PublicOpportunity, change: { decision?: string }) =>
        change.decision === 'saved'
          ? saveA.promise
          : Promise.resolve(undefined),
    );
    target = document.createElement('div');
    document.body.append(target);
    component = mount(Harness, { target });
    component.replaceDeck([opportunity('A'), opportunity('B')]);
    await new Promise((resolve) => setTimeout(resolve));
    await tick();
    flushSync();
    client.mutate.mockClear();
    button('Save').click();
    await tick();
    flushSync();
    expect(client.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'A' }),
      { decision: 'saved' },
    );
    button('List view').click();
    await tick();
    flushSync();
    button('Review Role B').click();
    component.replaceDeck([opportunity('C')]);
    await tick();
    flushSync();
    saveA.reject(new Error('Save A failed'));
    await new Promise((resolve) => setTimeout(resolve));
    await tick();
    flushSync();
    expect(target.textContent).toContain('Role C');
    expect(
      target.querySelector('.triage-content > .error[role=alert]'),
    ).toBeNull();
  });

  it('does not let a delayed decision or undo rewrite a newer deck, card, or list origin', async () => {
    const saveA = deferred(),
      undoC = deferred();
    let savedC = false;
    client.load.mockResolvedValue([]);
    client.mergeGuest.mockResolvedValue(undefined);
    client.mutate.mockImplementation(
      (_opportunity: PublicOpportunity, change: { decision?: string }) => {
        if (_opportunity.id === 'A' && change.decision === 'saved')
          return saveA.promise;
        if (_opportunity.id === 'C' && change.decision === 'saved') {
          savedC = true;
          return Promise.resolve(undefined);
        }
        if (_opportunity.id === 'C' && change.decision === 'seen' && savedC)
          return undoC.promise;
        return Promise.resolve(undefined);
      },
    );
    target = document.createElement('div');
    document.body.append(target);
    component = mount(Harness, { target });
    component.replaceDeck([opportunity('A'), opportunity('B')]);
    await new Promise((resolve) => setTimeout(resolve));
    await tick();
    flushSync();
    client.mutate.mockClear();
    button('Save').click();
    await tick();
    flushSync();
    button('List view').click();
    await tick();
    flushSync();
    button('Review Role B').click();
    component.replaceDeck([opportunity('C'), opportunity('D')]);
    await tick();
    flushSync();
    saveA.resolve();
    await tick();
    flushSync();
    expect(target.textContent).toContain('Role C');
    expect(button('Undo last choice').disabled).toBe(true);

    button('Save').click();
    await tick();
    flushSync();
    button('Undo last choice').click();
    await tick();
    flushSync();
    expect(client.mutate).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 'C' }),
      { decision: 'seen' },
    );
    expect(button('Undo last choice').disabled).toBe(true);
    button('List view').click();
    await tick();
    flushSync();
    button('Review Role D').click();
    component.replaceDeck([opportunity('E')]);
    await tick();
    flushSync();
    undoC.resolve();
    await tick();
    flushSync();
    expect(target.textContent).toContain('Role E');
    expect(button('Undo last choice').disabled).toBe(true);
  });
});

describe('SearchTriage pagination recovery', () => {
  const filtered = {
    q: '',
    skills: ['typescript'],
    location: 'Sydney',
    seniority: [],
    function: [],
    work_mode: [],
    employment_type: [],
    country: [],
    limit: 20,
    sort: 'newest' as const,
  };
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      headers: { 'content-type': 'application/json' },
      status,
    });
  // Only result-page requests count; card-detail reads are answered neutrally.
  function mockPaging(...responses: Array<() => Response | Promise<Response>>) {
    const pageRequests: URL[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const request = new URL(url, 'http://localhost');
        if (request.pathname !== '/opportunities/results') return json({}, 404);
        pageRequests.push(request);
        return responses.shift()?.() ?? json({}, 500);
      }),
    );
    return pageRequests;
  }
  async function mountList(items = [opportunity('A')]) {
    client.load.mockResolvedValue([]);
    client.mergeGuest.mockResolvedValue(undefined);
    client.mutate.mockResolvedValue(undefined);
    target = document.createElement('div');
    document.body.append(target);
    const mounted = mount(Harness, { props: { input: filtered }, target });
    component = mounted;
    mounted.replaceDeck(items, 'cursor-1');
    await settle();
    button('List view').click();
    await tick();
    return mounted;
  }
  async function settle() {
    await new Promise((resolve) => setTimeout(resolve));
    await tick();
    flushSync();
  }

  it('retries the same page request after a transient pagination failure', async () => {
    const retry = deferred();
    const requests = mockPaging(
      () => json({}, 503),
      async () => {
        await retry.promise;
        return json({
          items: [opportunity('A'), opportunity('B'), opportunity('B')],
          next_cursor: null,
        });
      },
    );
    await mountList();

    button('Load more opportunities').click();
    await settle();
    expect(target.textContent).toContain('Could not load more opportunities');
    expect(target.textContent).toContain('Role A');

    button('Retry').click();
    await settle();
    expect(requests).toHaveLength(2);
    expect(requests[0]?.searchParams.get('cursor')).toBe('cursor-1');
    expect(requests[1]?.href).toBe(requests[0]?.href);
    expect(target.textContent).toContain('Role A');

    retry.resolve();
    await settle();
    expect(target.textContent?.match(/Role A/g)).toHaveLength(1);
    expect(target.textContent?.match(/Role B/g)).toHaveLength(1);
    expect(target.textContent).not.toContain('Could not load more');
  });

  it('restarts with current filters after a rejected cursor and replaces rows on success', async () => {
    const restart = deferred();
    const requests = mockPaging(
      () => json({}, 400),
      () => json({}, 503),
      async () => {
        await restart.promise;
        return json({
          items: [opportunity('A'), opportunity('C')],
          next_cursor: 'cursor-2',
        });
      },
      () => json({ items: [opportunity('D')], next_cursor: null }),
    );
    await mountList([opportunity('A'), opportunity('B')]);

    button('Load more opportunities').click();
    await settle();
    expect(target.textContent).toContain('Role A');
    expect(target.textContent).toContain('Role B');

    button('Retry').click();
    await settle();
    expect(target.textContent).toContain('Could not restart the search');
    expect(target.textContent).toContain('Role B');

    button('Retry').click();
    await settle();
    expect(requests).toHaveLength(3);
    expect(requests[0]?.searchParams.get('cursor')).toBe('cursor-1');
    for (const request of requests.slice(1)) {
      expect(request.searchParams.has('cursor')).toBe(false);
      expect(request.searchParams.getAll('skills')).toEqual(['typescript']);
      expect(request.searchParams.get('location')).toBe('Sydney');
      expect(request.searchParams.get('sort')).toBe('newest');
    }
    expect(target.textContent).toContain('Role A');
    expect(target.textContent).toContain('Role B');

    restart.resolve();
    await settle();
    expect(target.textContent?.match(/Role A/g)).toHaveLength(1);
    expect(target.textContent).not.toContain('Role B');
    expect(target.textContent).toContain('Role C');
    expect(target.textContent).not.toContain('Could not restart the search');

    button('Load more opportunities').click();
    await settle();
    expect(requests).toHaveLength(4);
    expect(requests[3]?.searchParams.get('cursor')).toBe('cursor-2');
    expect(target.textContent).toContain('Role D');
  });

  it('ignores an obsolete restart while allowing the replacement deck to load more', async () => {
    const olderRestart = deferred();
    const newerPage = deferred();
    const requests = mockPaging(
      () => json({}, 400),
      async () => {
        await olderRestart.promise;
        return json({ items: [opportunity('B')], next_cursor: null });
      },
      async () => {
        await newerPage.promise;
        return json({ items: [opportunity('D')], next_cursor: null });
      },
    );
    const mounted = await mountList();

    button('Load more opportunities').click();
    await settle();
    button('Retry').click();
    await settle();
    expect(requests).toHaveLength(2);

    mounted.replaceDeck([opportunity('C')], 'cursor-3');
    await settle();
    button('Load more opportunities').click();
    await settle();
    expect(requests).toHaveLength(3);
    expect(requests[2]?.searchParams.get('cursor')).toBe('cursor-3');

    olderRestart.resolve();
    await settle();
    expect(target.textContent).not.toContain('Role B');
    expect(target.textContent).toContain('Role C');
    expect(button('Loading more opportunities…').disabled).toBe(true);

    newerPage.resolve();
    await settle();
    expect(target.textContent).toContain('Role C');
    expect(target.textContent).toContain('Role D');
  });
});
