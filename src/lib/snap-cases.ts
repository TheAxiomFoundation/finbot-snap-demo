/**
 * Facts that the SNAP rules here can't count rightly yet, for each State: the
 * sentence that the app writes under the amount. The amount stays as it is.
 */
import type { BuildOptions, Facts } from "./request-builder";
import { memberFacts } from "./snap-household";

const RETURNS = "temporary_absence_for_allowed_reason_with_intent_to_return";
const LEFT_HOME = ["all_household_members_experiencing_homelessness", "homeless_household_free_shelter_all_month"];
const yes = (facts: Facts, names: readonly string[]) => names.every((name) => facts[name] === true);
/** In whole dollars, as the rules read these inputs. */
const some = (facts: Facts, name: string) => Math.round(Number(facts[name] ?? 0)) > 0;
const elderlyOrDisabled = (people: Facts[]) => people.some((person) => person.snap_member_is_elderly_or_disabled === true);

interface Case {
  when: (facts: Facts, people: Facts[]) => boolean;
  under: string;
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
      // Two pieces of land (4.408.1.B, 4.409.B). The rules read one of the two values.
      when: (facts) => some(facts, "real_property_county_assessor_actual_value") && some(facts, "real_property_current_assessed_valuation"),
      under: "This counts one of the two land values. If they belong to two pieces of land, the answer may be different. Your county office can tell you.",
    },
    {
      // The cost of a home counts during an absence for one of these reasons (4.407.3.D). The rules leave it out beside free shelter.
      when: (facts) => yes(facts, LEFT_HOME) && some(facts, "household_shelter_costs_incurred") && facts[RETURNS] === undefined,
      under: "If you left a home that you pay for because of work, training, illness or a disaster and plan to go back, its costs may count. Your county office can tell you.",
    },
  ],
};

/** The results that are the benefit itself, or whether there is one. */
const THE_BENEFIT = /^snap_(benefit|allotment|monthly_allotment|regular_month_allotment|eligible)$/;

/** The sentences under a benefit, for the line on what it took as given. A $0
 *  or a "no" gets none: it can have a reason that no other count changes. */
export function sentencesUnder({ program, facts = {}, members }: BuildOptions, name: string, value: unknown): string[] {
  if (!THE_BENEFIT.test(name) || !(value === "holds" || Number(value) > 0)) return [];
  return (CASES[program.slug] ?? []).filter((one) => one.when(facts, memberFacts({ facts, members }))).map((one) => one.under);
}
