import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ budget: vi.fn() }));
vi.mock('$lib/server/app-config', () => ({
  getAppConfig: () => ({ appName: 'Example' }),
  isSharedHosted: () => true,
}));
vi.mock('$lib/server/admin-shell-data', () => ({
  loadAdminShellData: async () => ({}),
}));
vi.mock('$lib/public-job-posting.js', () => ({ publicJobPosting: () => null }));
vi.mock('./index.js', () => ({
  consumePublicSearchBudget: mocks.budget,
  getPublicOpportunity: async () => ({ id: 'public-1' }),
  PublicSearchError: class PublicSearchError extends Error {
    status = 429;
  },
  searchPublicOpportunities: async () => ({ items: [{ company: 'Example' }] }),
  searchPublicOpportunityResults: async () => ({ items: [] }),
}));

import { load as company } from '../../../routes/companies/[slug]/+page.server';
import { load as search } from '../../../routes/opportunities/+page.server';
import { load as detail } from '../../../routes/opportunities/[id]/+page.server';
import { load as skill } from '../../../routes/skills/[slug]/+page.server';

type Load = (event: unknown) => unknown;
const pages: Array<[string, Load]> = [
  ['search', search as Load],
  ['opportunity', detail as Load],
  ['skill', skill as Load],
  ['company', company as Load],
];

const open = async (load: Load, locals: object) =>
  await load({
    locals,
    params: { id: 'public-1', slug: 'example' },
    setHeaders: vi.fn(),
    url: new URL('https://example.test/opportunities/'),
  });

beforeEach(() => {
  process.env.IOLAUS_PUBLIC_SEARCH_ENABLED = 'true';
  mocks.budget.mockReset();
});

describe.each(
  pages,
)('public %s page and the anonymous budget (#467)', (_name, load) => {
  it('spends it for an anonymous visitor', async () => {
    await open(load, {});
    expect(mocks.budget).toHaveBeenCalledExactlyOnceWith(3);
  });

  it('does not spend it for a signed-in visitor', async () => {
    await open(load, {
      user: { id: 'user-1' },
      workspaceSubject: { tenantId: 'tenant-1', userId: 'user-1' },
    });
    expect(mocks.budget).not.toHaveBeenCalled();
  });
});
