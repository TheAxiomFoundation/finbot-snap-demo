/**
 * Facts that the SNAP rules here can't count rightly yet, for each State: the
 * reply that the tools give instead of a result, or the sentence that the app
 * writes under the amount, which stays.
 */
import type { BuildOptions, Facts } from "./request-builder";
import { memberFacts } from "./snap-household";
import type { UndeterminedSnap } from "./snap-undetermined";

const RETURNS = "temporary_absence_for_allowed_reason_with_intent_to_return";
const LEFT_HOME = ["all_household_members_experiencing_homelessness", "homeless_household_free_shelter_all_month"];
const yes = (facts: Facts, names: readonly string[]) => names.every((name) => facts[name] === true);
const above = (facts: Facts, name: string, limit = 0) => Number(facts[name] ?? 0) > limit;
const elderlyOrDisabled = (people: Facts[]) => people.some((person) => person.snap_member_is_elderly_or_disabled === true);

interface Case {
  when: (facts: Facts, people: Facts[]) => boolean;
  instead?: string;
  under?: string;
  hint?: string;
}

const CASES: Record<string, readonly Case[]> = {
  "us-ny-snap": [
    {
      // 18 NYCRR 387.12(f)(3)(v)(a) gives it for any energy aid, 7 U.S.C. 2014(e)(6)(C)(iv)(I) only with somebody elderly or disabled.
      // Both give it for heating costs of one's own, unless a central meter charges only the excess.
      when: (facts, people) => facts.household_entitled_to_heap_or_liheaa_payment === true && !elderlyOrDisabled(people) &&
        (facts.household_incurred_or_anticipated_heating_or_cooling_costs_separate_from_rent_or_mortgage !== true || facts.household_in_central_meter_housing_charged_only_for_excess_heating_or_cooling === true),
      under: "New York's rules and federal law differ on the heating allowance for households that get energy aid (HEAP). Your SNAP office can tell you which one it uses.",
    },
  ],
  "us-co-snap": [
    {
      // One thing given away and another one sold (10 CCR 2506-1, 4.408.2). The rules take the sale for both.
      when: (facts) => yes(facts, ["resource_transfer_by_counted_person_within_review_period", "resource_transferred_knowingly_to_qualify_for_snap", "transferred_resources_sold_or_traded_at_or_near_fair_market_value"]),
      instead: "Axiom can't tell yet whether this household can get SNAP in Colorado: its rules don't tell something given away from something sold. Your county office can tell you.",
    },
    {
      // Two pieces of land (4.408.1.B, 4.409.B). The rules read one of the two values.
      when: (facts) => above(facts, "real_property_county_assessor_actual_value") && above(facts, "real_property_current_assessed_valuation"),
      instead: "Axiom can't tell yet whether this household can get SNAP in Colorado: its rules count only one piece of land. Your county office can tell you.",
    },
    {
      // The cost of a home counts during an absence for one of these reasons (4.407.3.D). The rules leave it out beside free shelter.
      when: (facts) => yes(facts, LEFT_HOME) && above(facts, "household_shelter_costs_incurred") && facts[RETURNS] === undefined,
      instead: "Axiom needs one more answer before it calculates SNAP. Did you leave the home that you pay for because of work, training, illness or a disaster, and do you plan to go back?",
      hint: `Nothing was calculated. If the user already said it, send ${RETURNS} true (one of these reasons, and a plan to go back) or false, and call again. Otherwise ask with the sentences in \`error\` and wait; give no amount or eligibility opinion meanwhile.`,
    },
    {
      when: (facts) => yes(facts, [...LEFT_HOME, RETURNS]) && above(facts, "household_shelter_costs_incurred"),
      instead: "Axiom can't calculate SNAP in Colorado yet for somebody who pays for a home while staying elsewhere for free. Your county office can tell you.",
    },
    {
      // $165 for bills over $35 (4.407.61.A). The rules take the bills less $35, which is as much from $200 on.
      when: (facts, people) => elderlyOrDisabled(people) && above(facts, "total_medical_expenses", 35) && Number(facts.total_medical_expenses) < 200,
      under: "This doesn't count Colorado's standard medical deduction of $165, so the real amount may be higher. Your county office can tell you.",
    },
  ],
};

const caseOf = ({ program, facts = {}, members }: BuildOptions, kind: "instead" | "under") =>
  CASES[program.slug]?.find((one) => one[kind] && one.when(facts, memberFacts({ facts, members })));

/** The reply instead of a SNAP result, or null. */
export function uncountedSnap(options: BuildOptions): UndeterminedSnap | null {
  const found = caseOf(options, "instead");
  if (!found?.instead) return null;
  return {
    error: found.instead,
    kind: "snap_not_determined",
    program: options.program.slug,
    hint: found.hint ?? "Reply with the sentences in `error`, word for word. Don't say that the household gets an amount or $0, or is or isn't eligible, and don't leave a fact out to get a result.",
  };
}

/** The results that are the benefit itself, or whether there is one. */
const THE_BENEFIT = /^snap_(benefit|allotment|monthly_allotment|regular_month_allotment|eligible)$/;

/** The sentence under the benefit, for the line on what it took as given. */
export const sentenceUnder = (options: BuildOptions, name: string): string | undefined => (THE_BENEFIT.test(name) ? caseOf(options, "under")?.under : undefined);
