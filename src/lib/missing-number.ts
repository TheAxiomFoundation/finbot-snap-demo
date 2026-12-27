/**
 * Cash assistance in Arizona, Connecticut and Delaware, whose rules measure
 * against a number that the pinned release doesn't have. It is an input that
 * stands at 0, so the calculation gave every family $0.
 *
 * A result is withheld only where it hangs on that number: the rules run once
 * as asked and once with the number as high as it can be. An amount that comes
 * out the same both times is the same for every number between (savings over
 * Connecticut's limit, income far over the standard), and goes out as before,
 * like everything that doesn't read the number, and like a call that states it.
 *
 * To bring a State back, delete its entry once the release has the number.
 */
import { computeProgram, resolveOutput, type BuildOptions, type Facts } from "./request-builder";

interface Missing {
  state: string;
  standard: string;
  /** The inputs, each with more than it is for a family of twenty. */
  numbers: Record<string, number>;
  /** The facts of a family that meets the other conditions. An amount is
   *  compared for one, unless the call says that it doesn't meet them: a
   *  condition nobody stated isn't a "no". */
  qualifies?: (facts: Facts) => Facts;
}
const MISSING: Record<string, Missing> = {
  "us-az-tanf": {
    state: "Arizona", standard: "the payment standard is a share of the 1992 poverty level",
    numbers: { federal_poverty_level_for_payment_standard_base_year: 60_000, current_federal_poverty_level_for_caretaker_relative_family_size: 144_000 },
    qualifies: (facts) => ({
      all_members_of_caretaker_relative_family_registered_to_case: true,
      caretaker_relative_is_parent_or_nonparent_caretaker_relative_applying_for_self_and_child: true,
      ...facts,
      // The rules read "no income test for this family" as "test failed" (rulespec-us#3976).
      kinship_foster_care_child_only_case: false, tribal_tanf_budgetary_unit_for_which_ca_needy_family_test_is_not_conducted: false,
    }),
  },
  // For subsidized housing the rules also read payment_standard_for_family, an input too.
  "us-ct-tanf": { state: "Connecticut", standard: "the need standard is 55 percent of the poverty level", numbers: { federal_poverty_level: 12_000 } },
  "us-de-tanf": {
    state: "Delaware", standard: "the need standard is 75 percent of the poverty level", numbers: { applicable_tanf_standard_of_need: 9_000 },
    qualifies: (facts) => ({ household_has_minor_or_pregnant_member: true, ...facts }),
  },
};

export const MISSING_NUMBER = "missing_number";

/** Why the result asked for can't be calculated, or null. A mistake in the call
 *  itself throws what the calculation throws for it. */
export async function missingNumber(options: BuildOptions) {
  const { program, facts = {} } = options;
  const missing = MISSING[program.slug];
  const numbers = Object.entries(missing?.numbers ?? {}).filter(([name]) => !(Number(facts[name]) > 0));
  if (numbers.length === 0) return null;
  const output = resolveOutput(program, options.outputsOverride?.[0] ?? program.primary_output);
  const family = output.unit === "USD" && missing.qualifies ? missing.qualifies(facts) : facts;
  const [asked, highest] = await Promise.all([facts, { ...family, ...Object.fromEntries(numbers) }].map((given) => computeProgram({ ...options, facts: given })));
  const valueIn = (result: typeof asked) => result.outputs.find((o) => o.name === output.name)?.value;
  if (valueIn(asked) === valueIn(highest)) return null;
  const error = `Axiom can't calculate cash assistance for ${missing.state} yet: ${missing.standard}, and Axiom's rules don't have that number. The State's cash assistance office can say whether a family qualifies and for how much.`;
  return {
    error,
    kind: MISSING_NUMBER,
    program: program.slug,
    period: asked.period,
    output: output.name,
    applied: { disclosures: [error] },
    hint: `Say this in your own words, with the State's office, and answer every other part of the question as usual. Give no amount for this program and no eligibility verdict that a tool didn't return, and never fill in ${numbers.map(([name]) => name).join(" or ")} from memory. lookup_value still gives every output of this program that doesn't hang on it.`,
  };
}
