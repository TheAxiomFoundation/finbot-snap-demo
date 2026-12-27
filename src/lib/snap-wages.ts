/**
 * The weekly wages of somebody who lives alone, from the month's.
 *
 * SNAP's work rules exempt a person who earns in a week at least what 30 hours
 * pay at the federal minimum wage (7 U.S.C. 2015(d)(2)(E), 7 CFR
 * 273.7(b)(1)(vii)). The rules read that from the person's weekly wages, but a
 * visitor mostly states the month's, which are sent for the household. Where
 * the household is one person, the month's wages are that person's.
 */
import type { BuildOptions } from "./request-builder";
import { memberFacts } from "./snap-household";
import { householdSize } from "./snap-members";

const WEEKLY = "member_weekly_wages";
const MONTHLY: Record<string, string> = {
  "us-ca-snap": "snap_gross_monthly_earned_income",
  "us-ny-snap": "snap_gross_monthly_earned_income",
  "us-co-snap": "snap_countable_earned_income",
};

/** Who cut the work to under 30 hours a week without good cause gets no SNAP,
 *  also with these wages (7 CFR 273.7(b)(1)(vii)). */
const QUIT_OR_REDUCED = "member_voluntarily_quit_or_reduced_work_below_30_hours_without_good_cause";

/** The options with the weekly wages added. Unchanged for more than one person
 *  or an unstated number, without monthly wages, where weekly wages were sent
 *  (0 too), beside any fact on self-employment, and after a job was quit or
 *  the hours cut without good cause. */
export function withWeeklyWages(options: BuildOptions): BuildOptions {
  const [person] = memberFacts(options);
  const month = Number(options.facts?.[MONTHLY[options.program.slug]] ?? 0);
  const selfEmployed = Object.entries(person).some(([name, value]) => name.includes("self_employ") && value);
  if (householdSize(options) !== 1 || !(month > 0) || person[WEEKLY] !== undefined || selfEmployed || person[QUIT_OR_REDUCED] === true) return options;
  // A month as 52/12 = 4.33 weeks is the careful side: it makes less of a week
  // than 4.3 does, the factor of 7 CFR 273.10(c)(2)(i) and of Colorado's 10 CCR
  // 2506-1, 4.402. California's and New York's rules here hold no factor.
  const week = (month * 12) / 52;
  // The input takes whole dollars. Rounding is exact at the limit of $217.50
  // (30 x $7.25, $942.50 a month); beside another minimum wage, down.
  const weekly = person.federal_or_state_minimum_wage === undefined ? Math.round(week) : Math.floor(week);
  return { ...options, facts: { ...options.facts, [WEEKLY]: weekly } };
}
