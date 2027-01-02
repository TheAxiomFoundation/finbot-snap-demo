/**
 * SNAP results that turn on a limit on income, because a State rounds
 * elsewhere than the rules here do.
 *
 * - California and New York count the cents in every step up to the net income.
 *   The rules here take whole dollars for the earnings deduction and for the
 *   shelter deduction, and the app sends whole dollars.
 * - New York takes 130, 150 or 200 percent of the poverty line and rounds last.
 *   The rules here take the percentage of a month's poverty line that is
 *   rounded up already.
 *
 * The check says whether that decides who can get SNAP (snap-needs.ts). It
 * gives no figure of its own, and leaves every amount as it is that only the
 * cents change.
 */
import type { BuildOptions, Facts } from "./request-builder";
import { withFacts } from "./snap-allowance";
import { memberFacts } from "./snap-household";
import { isAllotment, readResults, Unchecked } from "./snap-members";

const NONE: ReadonlySet<string> = new Set();
const EARNED = "snap_gross_monthly_earned_income";
const OTHER_INCOME = "snap_total_monthly_unearned_income";
const EXCLUDED = "snap_income_exclusions";
const RENT = "household_shelter_costs_incurred";
const CARE = "snap_allowable_monthly_dependent_care_expenses";
const SUPPORT = "snap_allowable_monthly_child_support_payments";
const MEDICAL = "snap_total_medical_expenses";

/** What the net income is made of, by the rules on the facts as sent. */
const STEPS = [
  "snap_total_gross_income", "snap_standard_deduction", "snap_excess_medical_deduction_for_net_income", "snap_homeless_shelter_deduction_for_net_income",
  "snap_total_allowable_shelter_expenses", "snap_excess_shelter_cost", "snap_excess_shelter_deduction_for_net_income",
] as const;
const NET_LIMIT = "snap_net_income_limit_100_percent_fpl_48_states_dc";

/** An amount to a hundredth of a cent: a sum of cents isn't exact in binary. */
const exact = (amount: number) => Math.round(amount * 10_000) / 10_000;
const stated = (everyone: readonly Facts[], name: string) => Math.max(0, ...everyone.map((own) => Number(own[name]) || 0));

/** What the app leaves off or adds when it sends whole dollars. */
const cents = (everyone: readonly Facts[], name: string) => stated(everyone, name) - Math.round(stated(everyone, name));

/** The net income with all its cents, from the steps of the rules: 18 NYCRR 387.15(a) and (b), and for California
 *  MPP 63-503.31, .311 and .312, which round the last figure to the nearest dollar. */
export function netWithCents(slug: string, everyone: readonly Facts[], step: Record<string, number>, entitled = step.snap_excess_medical_deduction_for_net_income > 0 || everyone.some((own) => own.snap_member_is_elderly_or_disabled === true)): number {
  const amount = (name: string) => stated(everyone, name);
  const off = (name: string) => cents(everyone, name);
  const medical = entitled ? Math.max(0, amount(MEDICAL) - 35) : 0;
  const before = Math.max(0, exact(
    step.snap_total_gross_income + off(EARNED) + off(OTHER_INCOME) - off(EXCLUDED)
    - 0.2 * amount(EARNED) - step.snap_standard_deduction - medical - amount(CARE) - amount(SUPPORT) - step.snap_homeless_shelter_deduction_for_net_income,
  ));
  // The homeless deduction stands in place of a shelter deduction (7 CFR 273.9(d)(6)(i)).
  const shelter = step.snap_homeless_shelter_deduction_for_net_income > 0 ? 0 : step.snap_total_allowable_shelter_expenses;
  const excess = Math.max(0, exact((shelter > 0 ? shelter + off(RENT) : 0) - before / 2));
  // The rules' own shelter deduction is the cap where it's less than their excess cost.
  const cap = step.snap_excess_shelter_deduction_for_net_income < step.snap_excess_shelter_cost ? step.snap_excess_shelter_deduction_for_net_income : Infinity;
  const net = Math.max(0, exact(before - Math.min(excess, cap)));
  return slug === "us-ca-snap" ? Math.floor(net + 0.5) : net;
}

/** A year's poverty line for this size, from three limits for a month that are rounded up from it. It's a multiple
 *  of ten dollars, and the three leave room for one. */
const yearlyLine = (limits: ReadonlyArray<readonly [percent: number, limit: number]>) => 10 * Math.floor(exact(Math.min(...limits.map(([percent, limit]) => (limit * 1200) / percent))) / 10);

/** The limits on gross income, as the rules read them. */
const GROSS: Record<string, readonly string[]> = {
  "us-ca-snap": ["snap_gross_income_limit_130_percent_fpl_48_states_dc", "calfresh_mce_gross_income_limit"],
  "us-ny-snap": [130, 150, 200].map((percent) => `ny_snap_categorical_gross_income_limit_${percent}_percent_fpl`),
};
/** New York's own: 18 NYCRR 387.14(a)(5)(i), 7 CFR 273.9(a)(3)(i). USDA's table has the same poverty line, rounded up for a month. */
const TABLE = [[100, NET_LIMIT], [130, "snap_gross_income_limit_130_percent_fpl_48_states_dc"], [165, "snap_gross_income_limit_165_percent_fpl_48_states_dc"]] as const;

const NY = "us-ny-snap";
const annualLimit = (name: string, step: Record<string, number>) => {
  const line = yearlyLine(TABLE.map(([percent, slot]) => [percent, step[slot]] as const));
  return Math.ceil((line * Number(/\d+/.exec(name)![0])) / 1200);
};

export const NY_LIMIT_NOTICE = {
  figure_only: true,
  error: "Axiom can't confirm this income limit for New York. Your local SNAP office can tell you the limit.",
  hint: "Give no figure for this limit. Do not calculate it from the federal table.",
};

/** Neither rounding is a sourced New York publication. Check only the requested
 * table rows, including when the household hasn't stated any income. */
export async function disputedLimits(options: BuildOptions, outputs: readonly { name: string; value: unknown }[]) {
  const rows = outputs.filter(({ name }) => GROSS[NY].includes(name));
  if (!rows.length) return NONE;
  const values = (await readResults(options, TABLE.map(([, name]) => name)))?.values;
  const complete = values && TABLE.every(([, name]) => typeof values[name] === "number");
  return new Set(rows.filter(({ name, value }) => !complete || value !== annualLimit(name, values as Record<string, number>)).map(({ name }) => name));
}

const verdict = (value: unknown) => value === "holds" || value === "not_holds";

/** Who can get SNAP and how much, where the cents or New York's rounding put the income on the other side of a limit that decides it. */
export async function turnOnLimits(options: BuildOptions): Promise<ReadonlySet<string>> {
  const { program } = options;
  const gross = GROSS[program.slug];
  const waiver = program.slug === NY ? "snap_income_limit_exemption_for_categorically_eligible_household" : "calfresh_mce_net_income_eligibility_test_waived";
  const older = "snap_household_has_elderly_or_disabled_member";
  const judgments = ["snap_eligible", "snap_standard_net_income_eligible", waiver, older];
  const numbers = [...new Set([...STEPS, ...gross, ...TABLE.map(([, name]) => name)])];
  const found = (await readResults(options, [...judgments, ...numbers]))?.values;
  const turns = new Set(program.outputs.filter(({ name }) => name === "snap_eligible" || isAllotment(program, name)).map(({ name }) => name));
  if (!found || judgments.some((name) => !verdict(found[name])) || numbers.some((name) => !Number.isFinite(found[name]))) return new Unchecked(turns);
  const { snap_eligible, snap_standard_net_income_eligible: passes } = found;
  const step = found as Record<string, number>;
  const everyone = memberFacts(options);
  if (found[waiver] === "not_holds" && snap_eligible === passes &&
      (netWithCents(program.slug, everyone, step, found[older] === "holds") <= step[NET_LIMIT]) !== (passes === "holds")) return turns;
  const income = step.snap_total_gross_income;
  const exactly = exact(income + cents(everyone, EARNED) + cents(everyone, OTHER_INCOME) - cents(everyone, EXCLUDED));
  for (const name of gross) {
    const printed = program.slug === NY ? annualLimit(name, step) : step[name];
    if ((exactly <= printed) === (income <= step[name])) continue;
    // Move whole dollars as the engine reads them. Preserve the mix of income
    // where possible, using wages for any reduction beyond unearned income.
    const to = Math.floor(step[name]) + (income <= step[name] ? 1 : 0);
    const unearned = Math.round(stated(everyone, OTHER_INCOME)) + to - income;
    const changed = withFacts(options, {
      [OTHER_INCOME]: Math.max(0, unearned),
      ...(unearned < 0 && { [EARNED]: Math.max(0, Math.round(stated(everyone, EARNED)) + unearned) }),
    });
    const other = (await readResults(changed, ["snap_eligible", "snap_total_gross_income", name]))?.values;
    if (!other || !Number.isFinite(other.snap_total_gross_income) || !Number.isFinite(other[name]) || !verdict(other.snap_eligible)) return new Unchecked(turns);
    if ((Number(other.snap_total_gross_income) <= Number(other[name])) === (income <= step[name]) ||
        other.snap_eligible !== snap_eligible) return turns;
  }
  return NONE;
}
