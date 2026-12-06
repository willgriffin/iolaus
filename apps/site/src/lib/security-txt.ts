const CANONICAL = 'https://jobgeni.us/.well-known/security.txt';
const ADVISORY_URL =
  'https://github.com/willgriffin/iolaus/security/advisories/new';

/** RFC 9116 requires an Expires field; keep it twelve months ahead of now. */
export function securityTxt(now = new Date()): string {
  const expires = new Date(now);
  expires.setUTCFullYear(expires.getUTCFullYear() + 1);
  return [
    'Contact: mailto:security@jobgeni.us',
    `Contact: ${ADVISORY_URL}`,
    `Expires: ${expires.toISOString().replace(/\.\d{3}Z$/u, 'Z')}`,
    'Preferred-Languages: en',
    `Canonical: ${CANONICAL}`,
    '',
  ].join('\n');
}
