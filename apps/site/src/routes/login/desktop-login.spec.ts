import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const completeLocalDevLogin = vi.hoisted(() => vi.fn());
vi.mock('$lib/server/application-runtime', () => ({
  applicationRuntime: { profile: 'local' },
}));
vi.mock('$lib/server/auth', () => ({
  canUseLocalDevLogin: () => true,
  completeLocalDevLogin,
  isDesktopLaunch: () => Boolean(process.env.SMRT_DESKTOP_OWNER_LINK_SECRET),
  loginNextCookieName: 'next',
  shouldUseSecureCookies: () => false,
  startOidcLogin: vi.fn(),
}));
vi.mock('$lib/server/magic-link-login', () => ({ requestMagicLink: vi.fn() }));

import { safeNextPath } from '$lib/safe-next';
import { actions, load } from './+page.server';

const event = () =>
  ({
    cookies: { set: vi.fn() },
    locals: {},
    request: { formData: async () => new FormData() },
    url: new URL('http://127.0.0.1/login'),
  }) as unknown as Parameters<typeof load>[0] &
    Parameters<NonNullable<typeof actions.default>>[0];

describe('login in a desktop launch', () => {
  beforeEach(() => {
    completeLocalDevLogin.mockReset();
    vi.stubEnv('SMRT_DESKTOP_OWNER_LINK_SECRET', 'server-private-launch-proof');
  });
  afterEach(() => vi.unstubAllEnvs());

  it('sends the page and its form to setup without creating a session', async () => {
    const toSetup = { location: '/setup', status: 303 };
    await expect((async () => load(event()))()).rejects.toMatchObject(toSetup);
    await expect(
      (async () => actions.default?.(event()))(),
    ).rejects.toMatchObject(toSetup);
    expect(completeLocalDevLogin).not.toHaveBeenCalled();
  });

  it('keeps local sign-in for a browser launch', async () => {
    vi.stubEnv('SMRT_DESKTOP_OWNER_LINK_SECRET', '');
    await expect(
      (async () => actions.default?.(event()))(),
    ).rejects.toMatchObject({ location: safeNextPath(''), status: 303 });
    expect(completeLocalDevLogin).toHaveBeenCalledOnce();
  });
});
