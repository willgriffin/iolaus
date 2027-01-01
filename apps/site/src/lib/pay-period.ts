/**
 * The smallest upper bound still shown as a yearly amount, in the posting's
 * own currency (#434).
 *
 * Some stored postings carry a project budget or an hourly rate in the
 * yearly pay bounds, from sources that state no period. Below this figure an
 * amount is not a yearly salary in any currency the catalog lists, so it is
 * shown with no period. It is deliberately low: yearly salaries start well
 * above it even in the strongest of those currencies, and currencies with
 * smaller units only move real salaries further away from it. A budget at or
 * above it keeps the label; nothing is guessed about what the amount is.
 */
export const LOWEST_YEARLY_PAY_SHOWN = 5_000;

/**
 * The period to show beside a pay amount: the stored one, or none when the
 * amount is labelled yearly but its upper bound, or only bound, is too low
 * to be a yearly salary. Display only: stored values, filters and sorting
 * are not affected.
 */
export function shownPayPeriod(pay: {
  max?: number | null;
  min?: number | null;
  period?: string | null;
}): string {
  const period = pay.period ?? '';
  if (period !== 'year') return period;
  const finite = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value);
  const upper = finite(pay.max) ? pay.max : finite(pay.min) ? pay.min : null;
  return upper !== null && upper < LOWEST_YEARLY_PAY_SHOWN ? '' : period;
}
