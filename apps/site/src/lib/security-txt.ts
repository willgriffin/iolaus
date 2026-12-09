const HOSTED_HOST = 'jobgeni.us';
/** Renew before this date; security-txt.spec.ts fails inside the last 60 days. */
export const SECURITY_TXT_EXPIRES = '2027-12-06T00:00:00Z';
const ADVISORY_URL =
  'https://github.com/willgriffin/iolaus/security/advisories/new';

/** Only the hosted beta host advertises the hosted security contacts. */
export function advertisesHostedSecurityContact(origin: string): boolean {
  try {
    return new URL(origin).hostname === HOSTED_HOST;
  } catch {
    return false;
  }
}

export function securityTxt(origin: string): string {
  return [
    'Contact: mailto:security@jobgeni.us',
    `Contact: ${ADVISORY_URL}`,
    `Expires: ${SECURITY_TXT_EXPIRES}`,
    'Preferred-Languages: en',
    `Canonical: ${origin}/.well-known/security.txt`,
    '',
  ].join('\n');
}
