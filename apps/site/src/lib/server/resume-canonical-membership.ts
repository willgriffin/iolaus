/** The canonical assembler's existing string-field predicates, without trimming. */
function hasText(value: unknown): boolean {
  return typeof value === 'string' && Boolean(value);
}
export function isCanonicalOtherRoleEntry(value: {
  role?: unknown;
  company?: unknown;
  period?: unknown;
}): boolean {
  return hasText(value.role) && hasText(value.company) && hasText(value.period);
}
export function isCanonicalEducationEntry(value: {
  title?: unknown;
  detail?: unknown;
}): boolean {
  return hasText(value.title) && hasText(value.detail);
}

function matchText(value: unknown): string {
  return typeof value === 'string'
    ? value
        .normalize('NFKC')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}+#]+/gu, ' ')
        .trim()
    : '';
}
/**
 * Identifies a role at a company, however it was typed: case, spacing and
 * punctuation are ignored, except `+` and `#`, which tell some titles apart. Empty when either part is missing, so an
 * incomplete record never matches anything.
 */
export function roleAtCompanyKey(role: unknown, company: unknown): string {
  const roleText = matchText(role);
  const companyText = matchText(company);
  return roleText && companyText ? `${roleText}\n${companyText}` : '';
}
