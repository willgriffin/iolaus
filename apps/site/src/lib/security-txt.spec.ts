import { describe, expect, it } from 'vitest';
import { GET } from '../routes/.well-known/security.txt/+server';
import { securityTxt } from './security-txt';

describe('security.txt', () => {
  it('has the RFC 9116 fields with a 12-month RFC 3339 expiry', () => {
    const text = securityTxt(new Date('2026-12-06T10:20:30.456Z'));
    expect(text).toContain('Contact: mailto:security@jobgeni.us\n');
    expect(text).toContain(
      'Contact: https://github.com/willgriffin/iolaus/security/advisories/new\n',
    );
    expect(text).toContain('Expires: 2027-12-06T10:20:30Z\n');
    expect(text).toContain('Preferred-Languages: en\n');
    expect(text).toContain(
      'Canonical: https://jobgeni.us/.well-known/security.txt\n',
    );
  });

  it('is served as plain text', async () => {
    const response = GET({} as Parameters<typeof GET>[0]) as Response;
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/plain');
    expect(await response.text()).toContain('security@jobgeni.us');
  });
});
