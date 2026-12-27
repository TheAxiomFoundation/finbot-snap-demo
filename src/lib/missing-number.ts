/**
 * Results that rest on a number which the pinned release doesn't have. It is an
 * input that stands at 0 when nobody states it, so they came out as $0:
 *
 * - Cash assistance in Arizona, Connecticut and Delaware, whose rules measure
 *   against the poverty level.
 * - SNAP's first month in California and New York, when a household may get
 *   only a part: the rules take that share as an input.
 *
 * Such an output goes out without a value, and with the reason. Every other
 * output of the same calculation goes out as it is. Which outputs rest on a
 * number is read from the compiled rules by scripts/missing-numbers.ts, which
 * also says how a number comes off the list.
 */
import lists from "./missing-number-outputs.json";
import { formatValue } from "./money";
import { computeProgram as calculate, type BuildOptions, type Facts, type ShapedOutput, type ShapedResult } from "./request-builder";

const OUTPUTS: Record<string, Record<string, string[]>> = lists;
const CASH: Record<string, { state: string; numbers: Array<{ input: string; basis: string; when?: string }> }> = {
  "us-az-tanf": {
    state: "Arizona",
    numbers: [
      { input: "federal_poverty_level_for_payment_standard_base_year", basis: "The payment standard is a share of the 1992 poverty level" },
      { input: "current_federal_poverty_level_for_caretaker_relative_family_size", basis: "The income limit is a share of the current poverty level" },
    ],
  },
  "us-ct-tanf": {
    state: "Connecticut",
    numbers: [
      { input: "federal_poverty_level", basis: "The need standard is 55 percent of the poverty level" },
      // The rules read it for such a family only.
      { input: "payment_standard_for_family", basis: "In subsidized housing, 8 percent of the payment standard counts as income", when: "family_living_in_subsidized_housing" },
    ],
  },
  "us-de-tanf": { state: "Delaware", numbers: [{ input: "applicable_tanf_standard_of_need", basis: "The need standard is 75 percent of the poverty level" }] },
};
/** Without a child or a pregnant member Delaware's benefit is $0 whatever the
 *  standard is. The grant before that test, de_tanf, isn't. */
const CHILD = "household_has_minor_or_pregnant_member";
const FIRST_MONTH = {
  programs: ["us-ca-snap", "us-ny-snap"],
  flag: "household_initial_month",
  share: "snap_initial_month_prorated_allotment",
  /** The rule that reads the share. Only an eligible household's benefit does. */
  issued: "snap_initial_month_issued_allotment",
};

/** Delaware's payment standards are encoded as they stood until September 2026
 *  (rulespec-us#4036). */
const OLD_TABLE = { program: "us-de-tanf", output: "de_tanf_payment_standard" };

interface Gap { outputs: string[]; inputs: string[]; reason: string; hint: string }

/** A stated amount, as the engine reads it, or null. It would also read true as
 *  $1, and false or an empty text as $0. */
const amount = (value: unknown): number | null =>
  (typeof value === "number" || (typeof value === "string" && value.trim() !== "")) && Number.isFinite(Number(value)) ? Number(value) : null;

function cashGap(slug: string, facts: Facts, outputs: ShapedOutput[]): Gap | null {
  if (!CASH[slug]) return null;
  const { state, numbers } = CASH[slug];
  const resting = (input: string) =>
    outputs.map((o) => o.name).filter((name) => OUTPUTS[slug][input].includes(name) && (facts[CHILD] !== false || name === "de_tanf"));
  const missing = numbers.filter(({ input, when }) => (amount(facts[input]) ?? 0) <= 0 && (!when || facts[when] === true) && resting(input).length > 0);
  if (missing.length === 0) return null;
  const inputs = missing.map(({ input }) => input);
  // Here only the grant before that test has no value, and the benefit is settled.
  const [what, then] = facts[CHILD] === false
    ? [`${state}'s grant before the test for a child or a pregnant member`, "Without a child or a pregnant member the benefit is $0 all the same."]
    : [`cash assistance in ${state}`, "The State's cash assistance office can say whether a family qualifies and for how much."];
  return {
    outputs: [...new Set(inputs.flatMap(resting))],
    inputs,
    reason:
      `Axiom can't calculate ${what} yet. ${missing.map(({ basis }) => basis).join(". ")}, and Axiom's rules don't have ${missing.length > 1 ? "these numbers" : "that number"}. ${then}`,
    hint:
      `The outputs listed here have no value: No amount above 0 was given for ${inputs.join(" or ")}. Say so in your own words, with the reason from applied.disclosures, and name the State's office. ` +
      `Give no amount and no eligibility verdict for them, also not from the other outputs, and send ${inputs.join(" or ")} only with a figure that the user stated.`,
  };
}

/** California's rules have three more inputs that can say that the first month
 *  comes to nothing: a share under $10, which isn't issued, and two by a yes. */
const NOTHING = ["zero_benefit_level_due_to_proration", "household_not_entitled_to_benefits_in_initial_month_under_section_63_503_324"];
function statedNothing(facts: Facts): boolean {
  const share = amount(facts.determined_prorated_allotment);
  return (share !== null && share >= 0 && share < 10) || NOTHING.some((input) => facts[input] === true);
}

/** The $0 of a household that the engine found eligible, for a first month whose
 *  share nobody stated. The $0 of one that isn't eligible holds for any month. */
function firstMonthGap(slug: string, facts: Facts, { outputs, provenance }: ShapedResult): Gap | null {
  const { programs, flag, share, issued } = FIRST_MONTH;
  if (!programs.includes(slug) || facts[flag] !== true) return null;
  if ((amount(facts[share]) ?? -1) >= 0 || statedNothing(facts)) return null;
  // A lookup has no snap_eligible: there the engine's trace says it.
  const eligible = outputs.find((o) => o.name === "snap_eligible");
  if (eligible ? eligible.value !== "holds" : !provenance.snap_benefit?.rule_path.some((id) => id.endsWith(`#${issued}`))) return null;
  const names = outputs.filter((o) => o.value === 0 && OUTPUTS[slug][share].includes(o.name)).map((o) => o.name);
  if (names.length === 0) return null;
  return {
    outputs: names,
    inputs: [share],
    reason: "Axiom can't calculate the part of the first month yet.",
    hint:
      "snap_benefit has no value for the first month: No snap_initial_month_prorated_allotment of $0 or more was given. Say so in your own words, with the reason from applied.disclosures, and give no amount for the first month. " +
      `For a full month's amount, calculate again without ${flag}, and say that it is a full month's.`,
  };
}

/** The request builder's calculation, for the tools. */
export async function computeProgram(options: BuildOptions): Promise<ShapedResult> {
  return withholdMissing(options, await calculate(options));
}

export function withholdMissing({ program, facts = {} }: BuildOptions, result: ShapedResult): ShapedResult {
  const gap = cashGap(program.slug, facts, result.outputs) ?? firstMonthGap(program.slug, facts, result);
  const old = program.slug === OLD_TABLE.program && result.outputs.find((o) => o.name === OLD_TABLE.output)?.value;
  const disclosures = [
    ...(typeof old === "number"
      ? [`${formatValue(old, "USD")} is Delaware's payment standard through September 2026. The State raised its payment standards on October 1, 2026, so from then on this amount is too low.`]
      : []),
    ...(gap ? [gap.reason] : []),
  ];
  if (disclosures.length === 0) return result;
  const applied = { ...result.applied, disclosures: [...result.applied.disclosures, ...disclosures] };
  if (!gap) return { ...result, applied };
  return {
    ...result,
    outputs: result.outputs.map((o) => {
      if (!gap.outputs.includes(o.name)) return o;
      const { name, label, unit, semantics, entity, published_output, acknowledged_incomplete, legal_id } = o;
      return { name, label, value: null, unit, semantics, entity, published_output, acknowledged_incomplete, legal_id };
    }),
    // The request builder's warning on a $0 headline states the value.
    applied: { ...applied, notes: applied.notes.filter((note) => !gap.outputs.some((name) => note.startsWith(`WARNING: ${name} is $0`))) },
    provenance: Object.fromEntries(Object.entries(result.provenance).filter(([name]) => !gap.outputs.includes(name))),
    not_calculated: { outputs: gap.outputs, missing_inputs: gap.inputs, hint: gap.hint },
  };
}
