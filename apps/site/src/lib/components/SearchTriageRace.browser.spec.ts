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
  function pagingFetch(...responses: Array<() => Response>) {
    const pages = [...responses];
    return vi.fn(async (url: string) =>
      String(url).startsWith('/opportunities/results')
        ? (pages.shift()?.() ?? json({}, 500))
        : json({}, 404),
    );
  }
  async function mountList() {
    client.load.mockResolvedValue([]);
    client.mergeGuest.mockResolvedValue(undefined);
    target = document.createElement('div');
    document.body.append(target);
    component = mount(Harness, { props: { input: filtered }, target });
    component.replaceDeck([opportunity('A')], 'cursor-1');
    await new Promise((resolve) => setTimeout(resolve));
    await tick();
    flushSync();
    button('List view').click();
    await tick();
    flushSync();
  }
  async function settle() {
    await new Promise((resolve) => setTimeout(resolve));
    await tick();
    flushSync();
  }

  it('retries the same page request after a transient pagination failure', async () => {
    const fetchMock = pagingFetch(
      () => json({}, 503),
      () => json({ items: [opportunity('B')], next_cursor: null }),
    );
    vi.stubGlobal('fetch', fetchMock);
    await mountList();

    button('Load more opportunities').click();
    await settle();
    expect(target.textContent).toContain('Could not load more opportunities');
    expect(target.textContent).toContain('Role A');

    button('Retry').click();
    await settle();

    const pageCalls = () =>
      fetchMock.mock.calls.filter(([url]) =>
        String(url).startsWith('/opportunities/results'),
      );
    expect(pageCalls()).toHaveLength(2);
    for (const [url] of pageCalls())
      expect(String(url)).toContain('cursor=cursor-1');
    expect(target.textContent).toContain('Role A');
    expect(target.textContent).toContain('Role B');
  });

  it('restarts the current search without the cursor after a stale cursor', async () => {
    const fetchMock = pagingFetch(
      () => json({}, 400),
      () =>
        json({
          items: [opportunity('A'), opportunity('C')],
          next_cursor: 'cursor-2',
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    await mountList();

    button('Load more opportunities').click();
    await settle();
    expect(target.textContent).toContain('Role A');
    expect(target.textContent).toContain('Retry');

    button('Retry').click();
    await settle();

    const pageCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).startsWith('/opportunities/results'),
    );
    expect(pageCalls).toHaveLength(2);
    const restartUrl = new URL(String(pageCalls[1]?.[0]), 'http://x');
    expect(restartUrl.searchParams.has('cursor')).toBe(false);
    expect(restartUrl.searchParams.getAll('skills')).toEqual(['typescript']);
    expect(restartUrl.searchParams.get('sort')).toBe('newest');
    expect(target.textContent?.match(/Role A/g)).toHaveLength(1);
    expect(target.textContent).toContain('Role C');
    expect(target.textContent).not.toContain('Could not load more');
  });
});
