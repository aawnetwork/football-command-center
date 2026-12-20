/** Keep the complete 2026 regular-season archive selectable after ESPN's
 * unqualified current-week scoreboard rolls back to Week 1 in the postseason.
 * Extend beyond the known 2026 range if the upstream season later reports it. */
export const CFB_2026_REGULAR_LAST_WEEK = 14;

export function cfbRegularWeekOptions(currentWeek: number | null, includeWeekZero = true): number[] {
  const observedWeek = typeof currentWeek === "number" && Number.isSafeInteger(currentWeek) &&
    currentWeek >= 0 && currentWeek <= 16 ? currentWeek : 0;
  const lastWeek = Math.max(CFB_2026_REGULAR_LAST_WEEK, observedWeek);
  const firstWeek = includeWeekZero ? 0 : 1;
  return Array.from({ length: lastWeek - firstWeek + 1 }, (_, index) => firstWeek + index);
}
