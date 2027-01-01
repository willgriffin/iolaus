import { beforeEach, describe, expect, it, vi } from 'vitest';

const config = vi.hoisted(() => ({
  hosted: true,
  origin: null as string | null,
}));
vi.mock('$lib/server/app-config', () => ({
  getConfiguredPublicOrigin: () => config.origin,
  isSharedHosted: () => config.hosted,
}));

import { GET } from '../routes/.well-known/security.txt/+server';
import {
  advertisesHostedSecurityContact,
  SECURITY_TXT_EXPIRES,
  securityTxt,
} from './security-txt';

const call = (origin = 'https://jobgeni.us') =>
  GET({ url: new URL(`${origin}/.well-known/security.txt`) } as Parameters<
    typeof GET
  >[0]);

describe('security.txt', () => {
  beforeEach(() => {
    config.hosted = true;
    config.origin = null;
  });

  it('has the RFC 9116 fields with a fixed RFC 3339 expiry', () => {
    const text = securityTxt('https://jobgeni.us');
    expect(text).toContain('Contact: mailto:security@jobgeni.us\n');
    expect(text).toContain(
      'Contact: https://github.com/willgriffin/iolaus/security/advisories/new\n',
    );
    expect(text).toContain('Expires: 2027-12-06T00:00:00Z\n');
    expect(text).toContain('Preferred-Languages: en\n');
    expect(text).toContain(
      'Canonical: https://jobgeni.us/.well-known/security.txt\n',
    );
  });

  it('must be renewed at least 60 days before it expires', () => {
    const msLeft = Date.parse(SECURITY_TXT_EXPIRES) - Date.now();
    expect(msLeft).toBeGreaterThan(60 * 24 * 60 * 60_000);
  });

  it('serves plain text on the hosted beta host', async () => {
    const response = (await call()) as Response;
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/plain');
    expect(await response.text()).toContain('security@jobgeni.us');
  });

  it('is not served by self-hosted or other-host installs', () => {
    config.hosted = false;
    expect(() => call()).toThrowError(expect.objectContaining({ status: 404 }));
    config.hosted = true;
    expect(() => call('https://jobs.example.org')).toThrowError(
      expect.objectContaining({ status: 404 }),
    );
    expect(advertisesHostedSecurityContact('not a url')).toBe(false);
  });
});
