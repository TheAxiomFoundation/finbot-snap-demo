/**
 * Facts that the SNAP rules here can't count rightly yet, for each State: the
 * reply that the tools give instead of a result, or the sentence that the app
 * writes under the amount, which stays.
 */
import { computeProgram, type BuildOptions, type Facts } from "./request-builder";
import { memberFacts } from "./snap-household";
import type { UndeterminedSnap } from "./snap-undetermined";

const RETURNS = "temporary_absence_for_allowed_reason_with_intent_to_return";
const LEFT_HOME = ["all_household_members_experiencing_homelessness", "homeless_household_free_shelter_all_month"];
const yes = (facts: Facts, names: readonly string[]) => names.every((name) => facts[name] === true);
/** In whole dollars, as the rules read these inputs. */
const above = (facts: Facts, name: string, limit = 0) => Math.round(Number(facts[name] ?? 0)) > limit;
const elderlyOrDisabled = (people: Facts[]) => people.some((person) => person.snap_member_is_elderly_or_disabled === true);

interface Case {
  when: (facts: Facts, people: Facts[]) => boolean;
  instead?: string;
  under?: string;
  /** The sentence only under these results, and not under the maximum. */
  raises?: RegExp;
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
      when: (facts) => above(facts, "real_property_county_assessor_actual_value") && above(facts, "real_property_current_assessed_valuation"),
      under: "This counts one of the two land values. If they belong to two pieces of land, the answer may be different. Your county office can tell you.",
    },
    {
      // The cost of a home counts during an absence for one of these reasons (4.407.3.D). The rules leave it out beside free shelter.
      when: (facts) => yes(facts, LEFT_HOME) && above(facts, "household_shelter_costs_incurred") && facts[RETURNS] === undefined,
      under: "If you left a home that you pay for because of work, training, illness or a disaster and plan to go back, its costs may count. Your county office can tell you.",
    },
    {
      when: (facts) => yes(facts, [...LEFT_HOME, RETURNS]) && above(facts, "household_shelter_costs_incurred"),
      instead: "Axiom can't calculate SNAP in Colorado yet for somebody who pays for a home while staying elsewhere for free. Your county office can tell you.",
    },
    {
      // $165 for bills over $35 (4.407.61.A). The benefit takes the bills less $35, which is as much from $200 on.
      when: (facts, people) => elderlyOrDisabled(people) && above(facts, "total_medical_expenses", 35) && !above(facts, "total_medical_expenses", 199),
      under: "This doesn't count Colorado's standard medical deduction of $165, so the real amount may be higher. Your county office can tell you.",
      raises: /^snap_(benefit|allotment|monthly_allotment)$/,
    },
  ],
};

const casesOf = ({ program, facts = {}, members }: BuildOptions) =>
  (CASES[program.slug] ?? []).filter((one) => one.when(facts, memberFacts({ facts, members })));

/** The reply instead of a SNAP result, or null. */
export function uncountedSnap(options: BuildOptions): UndeterminedSnap | null {
  const error = casesOf(options).find((one) => one.instead)?.instead;
  if (!error) return null;
  return {
    error,
    kind: "snap_not_determined",
    program: options.program.slug,
    hint: "Reply with the sentences in `error`, word for word. Don't say that the household gets an amount or $0, or is or isn't eligible, and don't leave a fact out to get a result.",
  };
}

/** The results that are the benefit itself, or whether there is one. */
const THE_BENEFIT = /^snap_(benefit|allotment|monthly_allotment|regular_month_allotment|eligible)$/;

/** The sentences under a result, for the line on what it took as given. */
export async function sentencesUnder(options: BuildOptions, name: string, value: unknown): Promise<string[]> {
  const cases = THE_BENEFIT.test(name) ? casesOf(options).filter((one) => one.under && (one.raises?.test(name) ?? true)) : [];
  const most = cases.some((one) => one.raises)
    ? await computeProgram({ ...options, extraOutputs: undefined, outputsOverride: ["snap_maximum_allotment"] }).catch(() => null) // the result stands without it
    : null;
  const maximum = most?.outputs[0]?.value;
  return cases.filter((one) => !one.raises || typeof value !== "number" || value !== maximum).map((one) => one.under!);
}
