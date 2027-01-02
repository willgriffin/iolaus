import {
  MembershipCollection,
  RoleCollection,
  TenantCollection,
  type User,
} from '@happyvertical/smrt-users';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getAppConfig } from './app-config';
import * as rolePermissions from './role-permissions';

const getAuthMock = vi.hoisted(() => vi.fn());

const inviteMock = vi.hoisted(() => ({ isEmailInvited: vi.fn() }));
const magicLinkMock = vi.hoisted(() => ({ consumeMagicLink: vi.fn() }));

vi.mock('@happyvertical/auth', () => ({ getAuth: getAuthMock }));
vi.mock('./hosted-invite', () => inviteMock);
vi.mock('./magic-link-login', () => magicLinkMock);

import {
  canUseLocalDevLogin,
  completeMagicLinkLogin,
  completeOidcLogin,
  ensureHostedWorkspaceAccess,
  ensureSingleTenantAccess,
  getOidcAuth,
  getRuntimeCookieName,
  hostedWorkspaceTenantSlug,
  isAuthorizedHostedOidcUser,
  isAuthorizedOidcAdmin,
  shouldUseSecureCookies,
  tenantSlugsFor,
  tokenClaimsToOidcClaims,
} from './auth';

describe('shouldUseSecureCookies', () => {
  it('keeps deployed cookies secure behind TLS termination', () => {
    expect(shouldUseSecureCookies('self-hosted', 'http:')).toBe(true);
    expect(shouldUseSecureCookies('cloud', 'http:')).toBe(true);
    expect(shouldUseSecureCookies('local', 'http:')).toBe(false);
    expect(shouldUseSecureCookies('local', 'https:')).toBe(true);
  });
});

const authEnvNames = [
  'IOLAUS_OIDC_ADMIN_EMAILS',
  'IOLAUS_OIDC_CLIENT_ID',
  'IOLAUS_OIDC_ISSUER_MODE',
  'IOLAUS_OIDC_REALM',
  'IOLAUS_OIDC_SERVER_URL',
  'IOLAUS_PUBLIC_URL',
  'IOLAUS_WORKSPACE_MODE',
  'SMRT_APP_ID',
  'SMRT_RUNTIME_PROFILE',
] as const;
const originalEnvironment = Object.fromEntries(
  authEnvNames.map((name) => [name, process.env[name]]),
);

afterEach(() => {
  getAuthMock.mockReset();
  vi.restoreAllMocks();
  for (const name of authEnvNames) {
    const original = originalEnvironment[name];
    if (original === undefined) delete process.env[name];
    else process.env[name] = original;
  }
});

describe('getOidcAuth', () => {
  function configureHostedRootOidc() {
    process.env.SMRT_RUNTIME_PROFILE = 'self-hosted';
    process.env.SMRT_APP_ID = 'career-hub';
    process.env.IOLAUS_PUBLIC_URL = 'https://jobs.example.invalid';
    process.env.IOLAUS_OIDC_ISSUER_MODE = 'root';
    process.env.IOLAUS_OIDC_SERVER_URL = 'https://identity.example.invalid';
    delete process.env.IOLAUS_OIDC_REALM;
    process.env.IOLAUS_OIDC_CLIENT_ID = 'career-hub';
    process.env.IOLAUS_OIDC_ADMIN_EMAILS = 'owner@example.com';
  }

  it('returns the released client only when discovery matches the configured issuer', async () => {
    configureHostedRootOidc();
    const client = {
      getDiscoveryDocument: vi.fn().mockResolvedValue({
        issuer: 'https://identity.example.invalid',
      }),
    };
    getAuthMock.mockResolvedValue(client);

    await expect(
      getOidcAuth(requestEventFor('https://jobs.example.invalid/login')),
    ).resolves.toBe(client);
    expect(getAuthMock).toHaveBeenCalledWith(
      expect.objectContaining({
        realm: '..',
        serverUrl: 'https://identity.example.invalid',
      }),
    );
  });

  it('rejects a mismatched discovery issuer before login or token use', async () => {
    configureHostedRootOidc();
    getAuthMock.mockResolvedValue({
      getDiscoveryDocument: vi.fn().mockResolvedValue({
        issuer: 'https://other-issuer.example.invalid',
      }),
    });

    await expect(
      getOidcAuth(requestEventFor('https://jobs.example.invalid/login')),
    ).rejects.toMatchObject({ status: 503 });
  });
});

function requestEventFor(
  url: string,
  clientAddress = '127.0.0.1',
  headers?: HeadersInit,
) {
  return {
    getClientAddress: () => clientAddress,
    request: new Request(url, { headers }),
    url: new URL(url),
  } as never;
}

describe('tokenClaimsToOidcClaims', () => {
  it('preserves verified-email claims for smrt-profiles account linking', () => {
    expect(
      tokenClaimsToOidcClaims({
        aud: 'iolaus-dev',
        email: 'will@example.com',
        email_verified: true,
        exp: 1,
        iat: 1,
        iss: 'https://identity.example.invalid/realms/happyvertical',
        name: 'Example Candidate',
        preferred_username: 'will',
        sub: 'subject-1',
      }),
    ).toEqual({
      email: 'will@example.com',
      email_verified: true,
      iss: 'https://identity.example.invalid/realms/happyvertical',
      name: 'Example Candidate',
      preferred_username: 'will',
      sub: 'subject-1',
    });
  });
});

describe('isAuthorizedOidcAdmin', () => {
  it('accepts a verified email from the configured allowlist', () => {
    expect(
      isAuthorizedOidcAdmin(
        { email: ' OWNER@EXAMPLE.INVALID ', email_verified: true },
        'other@example.com,owner@example.invalid',
      ),
    ).toBe(true);
  });

  it('rejects unverified, unlisted, and unconfigured identities', () => {
    expect(
      isAuthorizedOidcAdmin(
        { email: 'owner@example.invalid', email_verified: false },
        'owner@example.invalid',
      ),
    ).toBe(false);
    expect(
      isAuthorizedOidcAdmin(
        { email: 'other@example.com', email_verified: true },
        'owner@example.invalid',
      ),
    ).toBe(false);
    expect(
      isAuthorizedOidcAdmin(
        { email: 'owner@example.invalid', email_verified: true },
        undefined,
      ),
    ).toBe(false);
  });
});

describe('isAuthorizedHostedOidcUser', () => {
  it('keeps the private hosted allowlist while shared hosted mode admits verified identities', () => {
    process.env.SMRT_RUNTIME_PROFILE = 'self-hosted';
    process.env.SMRT_APP_ID = 'career-hub';
    process.env.IOLAUS_PUBLIC_URL = 'https://jobs.example.invalid';
    process.env.IOLAUS_OIDC_SERVER_URL = 'https://identity.example.invalid';
    process.env.IOLAUS_OIDC_REALM = 'career';
    process.env.IOLAUS_OIDC_CLIENT_ID = 'career-hub';
    process.env.IOLAUS_OIDC_ADMIN_EMAILS = 'owner@example.invalid';
    delete process.env.IOLAUS_WORKSPACE_MODE;

    expect(
      isAuthorizedHostedOidcUser({
        email: 'member@example.invalid',
        email_verified: true,
      }),
    ).toBe(false);
    process.env.IOLAUS_WORKSPACE_MODE = 'shared';
    expect(
      isAuthorizedHostedOidcUser({
        email: 'member@example.invalid',
        email_verified: true,
      }),
    ).toBe(true);
    expect(
      isAuthorizedHostedOidcUser({
        email: 'member@example.invalid',
        email_verified: false,
      }),
    ).toBe(false);
  });

  it('derives a bounded non-PII tenant slug from the verified user id', () => {
    expect(
      hostedWorkspaceTenantSlug('11111111-1111-4111-8111-111111111111'),
    ).toMatch(/^iolaus-user-[a-f0-9]{24}$/u);
  });
});

describe('completeOidcLogin invite gate', () => {
  function configureHosted(mode?: 'shared') {
    process.env.SMRT_RUNTIME_PROFILE = 'self-hosted';
    process.env.SMRT_APP_ID = 'career-hub';
    process.env.IOLAUS_PUBLIC_URL = 'https://jobs.example.invalid';
    process.env.IOLAUS_OIDC_ISSUER_MODE = 'root';
    process.env.IOLAUS_OIDC_SERVER_URL = 'https://identity.example.invalid';
    delete process.env.IOLAUS_OIDC_REALM;
    process.env.IOLAUS_OIDC_CLIENT_ID = 'career-hub';
    process.env.IOLAUS_OIDC_ADMIN_EMAILS = 'owner@example.invalid';
    if (mode) process.env.IOLAUS_WORKSPACE_MODE = mode;
    else delete process.env.IOLAUS_WORKSPACE_MODE;
  }

  function callbackEvent() {
    return {
      cookies: {
        delete: vi.fn(),
        // Cookie names are fingerprinted per runtime; every temporary OIDC
        // cookie here may carry the same value (state must match the query).
        get: () => 'state-1',
        set: vi.fn(),
      },
      getClientAddress: () => '127.0.0.1',
      request: new Request('https://jobs.example.invalid/auth/oidc/callback'),
      url: new URL(
        'https://jobs.example.invalid/auth/oidc/callback?code=c&state=state-1',
      ),
    } as never;
  }

  function mockProvider(email: string) {
    getAuthMock.mockResolvedValue({
      exchangeCode: vi.fn().mockResolvedValue({ idToken: 'id-token' }),
      getDiscoveryDocument: vi
        .fn()
        .mockResolvedValue({ issuer: 'https://identity.example.invalid' }),
      validateToken: vi.fn().mockResolvedValue({
        email,
        email_verified: true,
        iss: 'https://identity.example.invalid',
        sub: 'subject-1',
      }),
    });
  }

  it('sends an uninvited verified shared-mode user to the invite page without a session', async () => {
    configureHosted('shared');
    mockProvider('stranger@example.invalid');
    inviteMock.isEmailInvited.mockResolvedValue(false);

    await expect(completeOidcLogin(callbackEvent())).rejects.toMatchObject({
      location: '/not-invited',
      status: 303,
    });
    expect(inviteMock.isEmailInvited).toHaveBeenCalledWith(
      'stranger@example.invalid',
    );
  });

  it('never consults invites for a private installation', async () => {
    configureHosted();
    inviteMock.isEmailInvited.mockClear();
    mockProvider('stranger@example.invalid');

    await expect(completeOidcLogin(callbackEvent())).rejects.toMatchObject({
      status: 403,
    });
    expect(inviteMock.isEmailInvited).not.toHaveBeenCalled();
  });
});

describe('canUseLocalDevLogin', () => {
  it('allows loopback local login without OIDC, including a production build', () => {
    process.env.SMRT_RUNTIME_PROFILE = 'local';

    expect(
      canUseLocalDevLogin(requestEventFor('http://localhost:5173/login')),
    ).toBe(true);
    expect(
      canUseLocalDevLogin(requestEventFor('http://[::1]:5173/login', '::1')),
    ).toBe(true);
  });

  it('does not allow the fallback in a desktop launch', () => {
    process.env.SMRT_RUNTIME_PROFILE = 'local';
    vi.stubEnv('SMRT_DESKTOP_OWNER_LINK_SECRET', 'server-private-launch-proof');
    try {
      expect(
        canUseLocalDevLogin(requestEventFor('http://127.0.0.1:5173/login')),
      ).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('does not allow the fallback for a public deployment', () => {
    process.env.SMRT_RUNTIME_PROFILE = 'self-hosted';
    process.env.SMRT_APP_ID = 'career-hub';
    process.env.IOLAUS_PUBLIC_URL = 'https://iolaus.example.com';
    process.env.IOLAUS_OIDC_SERVER_URL = 'https://identity.example.com';
    process.env.IOLAUS_OIDC_REALM = 'iolaus';
    process.env.IOLAUS_OIDC_CLIENT_ID = 'iolaus';
    process.env.IOLAUS_OIDC_ADMIN_EMAILS = 'owner@example.com';

    expect(
      canUseLocalDevLogin(requestEventFor('http://localhost:5173/login')),
    ).toBe(false);
    expect(
      canUseLocalDevLogin(requestEventFor('https://iolaus.localhost/login')),
    ).toBe(false);
  });

  it('refuses a forged loopback host header from a remote peer', () => {
    process.env.SMRT_RUNTIME_PROFILE = 'local';

    expect(
      canUseLocalDevLogin(
        requestEventFor('http://localhost:5173/login', '203.0.113.8'),
      ),
    ).toBe(false);
  });

  it('refuses a forwarded request even when a loopback proxy is the peer', () => {
    process.env.SMRT_RUNTIME_PROFILE = 'local';

    for (const header of [
      'cf-connecting-ip',
      'fastly-client-ip',
      'forwarded',
      'via',
      'x-appengine-user-ip',
      'x-azure-clientip',
      'x-cluster-client-ip',
      'x-envoy-external-address',
      'x-forwarded-for',
      'x-forwarded-port',
      'x-forwarded-vendor-extension',
      'x-original-forwarded-for',
      'x-original-vendor-extension',
      'x-real-ip',
    ]) {
      expect(
        canUseLocalDevLogin(
          requestEventFor('http://localhost:5173/login', '127.0.0.1', {
            [header]: '203.0.113.8',
          }),
        ),
      ).toBe(false);
    }
  });
});

describe('getRuntimeCookieName', () => {
  it('isolates local browser cookies by runtime configuration', () => {
    expect(
      getRuntimeCookieName('iolaus_session', '4e90ec8f9d9b0123456789abcdef'),
    ).toBe('iolaus_session_4e90ec8f9d9b');
    expect(
      getRuntimeCookieName('iolaus_session', '6709d982e1890123456789abcdef'),
    ).toBe('iolaus_session_6709d982e189');
  });

  it('isolates public cookies with their configured-origin fingerprint', () => {
    expect(
      getRuntimeCookieName(
        'career_hub_session',
        '8c2a194fe2150123456789abcdef',
      ),
    ).toBe('career_hub_session_8c2a194fe215');
  });
});

describe('tenantSlugsFor', () => {
  it('reads legacy local data without creating a legacy tenant for new installs', () => {
    expect(tenantSlugsFor('iolaus')).toEqual(['iolaus', 'iolaus.localhost']);
    expect(tenantSlugsFor('iolaus', 'self-hosted')).toEqual(['iolaus']);
    expect(tenantSlugsFor('iolaus', 'cloud')).toEqual(['iolaus']);
    expect(tenantSlugsFor('career-hub')).toEqual(['career-hub']);
  });
});

describe('hosted workspace role selection', () => {
  it.each([
    true,
    false,
  ])('selects a scoped operator role only for configured operators (%s)', async (operator) => {
    process.env.SMRT_RUNTIME_PROFILE = 'self-hosted';
    process.env.SMRT_APP_ID = 'career-hub';
    process.env.IOLAUS_PUBLIC_URL = 'https://jobs.example.invalid';
    process.env.IOLAUS_OIDC_ISSUER_MODE = 'root';
    process.env.IOLAUS_OIDC_SERVER_URL = 'https://identity.example.invalid';
    process.env.IOLAUS_OIDC_CLIENT_ID = 'career-hub';
    process.env.IOLAUS_OIDC_ADMIN_EMAILS = operator
      ? 'owner@example.com'
      : 'someone@example.com';
    const tenant = { id: 'workspace-1' };
    const membership = {
      roleId: operator ? 'member' : 'old-operator',
      status: 'active',
      save: vi.fn(),
    };
    const roles = { findBySlug: vi.fn(async () => ({ id: 'member' })) };
    vi.spyOn(RoleCollection, 'create').mockResolvedValue(roles as never);
    vi.spyOn(TenantCollection, 'create').mockResolvedValue({
      findBySlug: vi.fn(async () => tenant),
    } as never);
    vi.spyOn(MembershipCollection, 'create').mockResolvedValue({
      findByUserAndTenant: vi.fn(async () => membership),
    } as never);
    vi.spyOn(
      rolePermissions,
      'seedSystemRolesWithPermissions',
    ).mockResolvedValue(undefined);
    const operatorRole = vi
      .spyOn(rolePermissions, 'ensureHostedOperatorRole')
      .mockResolvedValue({ id: 'catalog-operator' } as never);
    await ensureHostedWorkspaceAccess({
      id: 'owner',
      email: 'owner@example.com',
    } as User);
    expect(membership.roleId).toBe(operator ? 'catalog-operator' : 'member');
    expect(membership.save).toHaveBeenCalledOnce();
    if (operator)
      expect(operatorRole).toHaveBeenCalledWith(
        roles,
        expect.anything(),
        tenant.id,
      );
    else expect(operatorRole).not.toHaveBeenCalled();
  });
});

describe('explicit private tenant binding', () => {
  function setup(existing: { id: string; isActive: () => boolean } | null) {
    const tenants = {
      findBySlug: vi.fn().mockResolvedValue(existing),
      create: vi.fn(),
    };
    const membership = { save: vi.fn() };
    const memberships = {
      findByUserAndTenant: vi.fn().mockResolvedValue(membership),
      create: vi.fn(),
    };
    vi.spyOn(TenantCollection, 'create').mockResolvedValue(tenants as never);
    vi.spyOn(RoleCollection, 'create').mockResolvedValue({
      findBySlug: vi.fn().mockResolvedValue({ id: 'admin' }),
    } as never);
    vi.spyOn(MembershipCollection, 'create').mockResolvedValue(
      memberships as never,
    );
    vi.spyOn(
      rolePermissions,
      'seedSystemRolesWithPermissions',
    ).mockResolvedValue(undefined as never);
    return { tenants, memberships, membership };
  }
  const configuration = () =>
    getAppConfig({
      SMRT_APP_ID: 'career-hub',
      SMRT_RUNTIME_PROFILE: 'self-hosted',
      IOLAUS_PRIVATE_TENANT_SLUG: 'willgriffin.dev',
    });
  it('selects only the configured active tenant and reuses its owner membership', async () => {
    const selected = { id: 'preserved-tenant', isActive: () => true };
    const { tenants, memberships, membership } = setup(selected);
    await expect(
      ensureSingleTenantAccess({ id: 'owner' } as User, configuration()),
    ).resolves.toEqual({ tenant: selected, membership });
    expect(tenants.findBySlug).toHaveBeenCalledExactlyOnceWith(
      'willgriffin.dev',
    );
    expect(memberships.findByUserAndTenant).toHaveBeenCalledWith(
      'owner',
      'preserved-tenant',
    );
    expect(tenants.create).not.toHaveBeenCalled();
    expect(memberships.create).not.toHaveBeenCalled();
  });
  it('refuses missing and inactive targets without creating or selecting an app-ID fallback', async () => {
    for (const target of [null, { id: 'inactive', isActive: () => false }]) {
      const { tenants, memberships } = setup(target);
      await expect(
        ensureSingleTenantAccess({ id: 'owner' } as User, configuration()),
      ).rejects.toThrow('configured existing private tenant');
      expect(tenants.findBySlug).toHaveBeenCalledExactlyOnceWith(
        'willgriffin.dev',
      );
      expect(tenants.create).not.toHaveBeenCalled();
      expect(memberships.findByUserAndTenant).not.toHaveBeenCalled();
      vi.restoreAllMocks();
    }
  });
  it('does not use local legacy fallback when the explicit existing tenant is missing', async () => {
    const { tenants } = setup(null);
    await expect(
      ensureSingleTenantAccess(
        { id: 'owner' } as User,
        getAppConfig({ IOLAUS_PRIVATE_TENANT_SLUG: 'iolaus' }),
      ),
    ).rejects.toThrow();
    expect(tenants.findBySlug).toHaveBeenCalledExactlyOnceWith('iolaus');
    expect(tenants.create).not.toHaveBeenCalled();
  });
});

describe('completeMagicLinkLogin', () => {
  const magicLinkEnvironment = {
    ADDRESS_HEADER: 'X-Forwarded-For',
    IOLAUS_AUTH_MODE: 'magic-link',
    IOLAUS_MAGIC_LINK_SECRET: 'a-very-long-test-only-signing-secret-0123456789',
    IOLAUS_PUBLIC_URL: 'https://jobs.example.invalid',
    IOLAUS_WORKSPACE_MODE: 'shared',
    SMRT_APP_ID: 'career-hub',
    SMRT_RUNTIME_PROFILE: 'self-hosted',
    SMTP_FROM: 'noreply@example.invalid',
    SMTP_HOST: 'smtp.example.invalid',
    SMTP_PASSWORD: 'private',
    SMTP_USER: 'user',
  } as const;
  const touched = [...Object.keys(magicLinkEnvironment), 'IOLAUS_AUTH_MODE'];
  const saved = Object.fromEntries(touched.map((n) => [n, process.env[n]]));

  afterEach(() => {
    magicLinkMock.consumeMagicLink.mockReset();
    for (const name of touched) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  });

  it('is unavailable unless magic-link mode is configured', async () => {
    delete process.env.IOLAUS_AUTH_MODE;
    await expect(
      completeMagicLinkLogin({} as never, 'token'),
    ).rejects.toMatchObject({
      status: 404,
    });
    expect(magicLinkMock.consumeMagicLink).not.toHaveBeenCalled();
  });

  it('creates no user, workspace or session for a rejected link', async () => {
    Object.assign(process.env, magicLinkEnvironment);
    for (const status of ['invalid', 'not-invited'] as const) {
      magicLinkMock.consumeMagicLink.mockResolvedValueOnce({ status });
      // A session would need `event.cookies`; an empty event proves none is touched.
      await expect(completeMagicLinkLogin({} as never, 'token')).resolves.toBe(
        status,
      );
    }
  });
});
