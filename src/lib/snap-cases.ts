/**
 * Facts that the SNAP rules here can't count rightly yet, for each State: the
 * sentence that the app writes under the amount. The amount stays as it is.
 */
import type { BuildOptions, Facts } from "./request-builder";

const RETURNS = "temporary_absence_for_allowed_reason_with_intent_to_return";
const LEFT_HOME = ["all_household_members_experiencing_homelessness", "homeless_household_free_shelter_all_month"];
const yes = (facts: Facts, names: readonly string[]) => names.every((name) => facts[name] === true);
/** In whole dollars, as the rules read these inputs. */
const some = (facts: Facts, name: string) => Math.round(Number(facts[name] ?? 0)) > 0;

interface Case {
  when: (facts: Facts) => boolean;
  under: string;
}

const CASES: Record<string, readonly Case[]> = {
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
export function sentencesUnder({ program, facts = {} }: BuildOptions, name: string, value: unknown): string[] {
  if (!THE_BENEFIT.test(name) || !(value === "holds" || Number(value) > 0)) return [];
  return (CASES[program.slug] ?? []).filter((one) => one.when(facts)).map((one) => one.under);
}
