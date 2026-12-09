import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  prepare: vi.fn(),
}));
vi.mock('$lib/server/public-search/index.js', () => ({
  listPublicSitemapEntries: mocks.list,
}));
vi.mock('$lib/server/public-search/page.js', () => ({
  preparePublicPage: mocks.prepare,
}));

import { resetSitemapCache } from '$lib/server/public-search/sitemap.js';
import { GET } from './+server';

const call = () =>
  GET({
    url: new URL('https://jobgeni.us/sitemap.xml'),
    setHeaders: vi.fn(),
  } as unknown as Parameters<typeof GET>[0]);

describe('sitemap.xml', () => {
  beforeEach(() => {
    resetSitemapCache();
    mocks.list.mockReset();
    mocks.prepare.mockReset();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('lists public routes as valid XML', async () => {
    mocks.list.mockResolvedValue([
      {
        id: 'job1',
        updated_at: '2026-01-02T00:00:00.000Z',
        company_id: 'acme',
        skills: ['rust', 'a&b'],
      },
    ]);
    const response = await call();
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/xml');
    const body = await response.text();
    expect(body).toContain('<loc>https://jobgeni.us/opportunities/job1</loc>');
    expect(body).toContain('<loc>https://jobgeni.us/companies/acme</loc>');
    expect(body).toContain('<loc>https://jobgeni.us/skills/rust</loc>');
    expect(body).toContain('<loc>https://jobgeni.us/skills/a%26b</loc>');
  });

  it('returns a 503, never a 200, when the catalog read fails', async () => {
    mocks.list.mockRejectedValue(new Error('statement timeout'));
    const response = await call();
    expect(response.status).toBe(503);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('cache-control')).not.toMatch(/public/u);
    expect(await response.text()).not.toContain('<urlset');
  });

  it('serves the last good snapshot through a transient failure', async () => {
    mocks.list.mockResolvedValueOnce([
      { id: 'job1', updated_at: null, company_id: null, skills: [] },
    ]);
    expect((await call()).status).toBe(200);
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 10 * 60_000);
    mocks.list.mockRejectedValue(new Error('down'));
    const response = await call();
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('/opportunities/job1');
  });

  it('returns 503 once the stale snapshot is older than the cap', async () => {
    mocks.list.mockResolvedValueOnce([
      { id: 'job1', updated_at: null, company_id: null, skills: [] },
    ]);
    expect((await call()).status).toBe(200);
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 2 * 60 * 60_000);
    mocks.list.mockRejectedValue(new Error('down'));
    expect((await call()).status).toBe(503);
  });

  it('shares one refresh between concurrent requests', async () => {
    mocks.list.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(
            () =>
              resolve([
                { id: 'job1', updated_at: null, company_id: null, skills: [] },
              ]),
            10,
          ),
        ),
    );
    await Promise.all([call(), call(), call()]);
    expect(mocks.list).toHaveBeenCalledTimes(1);
  });

  it('propagates the disabled-catalog 404', async () => {
    const { error } = await import('@sveltejs/kit');
    mocks.prepare.mockImplementation(() => error(404, 'not enabled'));
    await expect(call()).rejects.toMatchObject({ status: 404 });
  });
});
