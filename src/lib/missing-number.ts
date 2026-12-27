/**
 * Results that rest on a number which the pinned release doesn't have. It is an
 * input that stands at 0 when nobody states it, so they came out as $0:
 *
 * - Cash assistance in Arizona, Connecticut and Delaware, whose rules measure
 *   against the poverty level. Which outputs rest on it is read from the
 *   compiled rules by scripts/missing-numbers.ts, which also says how a number
 *   comes off the list.
 * - SNAP for the month of the application in California and New York, which
 *   counts from the day of the application: the rules take that share as an
 *   input.
 *
 * Such an output goes out without a value, and with the reason. Every other
 * output of the same calculation goes out as it is.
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
const FIRST_MONTH = { programs: ["us-ca-snap", "us-ny-snap"], flag: "household_initial_month", share: "snap_initial_month_prorated_allotment" };

/** Delaware's payment standards are encoded as they stood until September 2026
 *  (rulespec-us#4036). */
const OLD_TABLE = { program: "us-de-tanf", output: "de_tanf_payment_standard" };

interface Gap { outputs: string[]; inputs: string[]; reason: string; hint: string }

/** An amount above 0. The engine would take true for $1. */
const stated = (value: unknown) => typeof value !== "boolean" && Number.isFinite(Number(value)) && Number(value) > 0;

function cashGap(slug: string, facts: Facts, outputs: ShapedOutput[]): Gap | null {
  if (!CASH[slug]) return null;
  const { state, numbers } = CASH[slug];
  const resting = (input: string) => outputs.map((o) => o.name).filter((name) => OUTPUTS[slug][input].includes(name));
  const missing = numbers.filter(({ input, when }) => !stated(facts[input]) && (!when || facts[when] === true) && resting(input).length > 0);
  if (missing.length === 0) return null;
  const inputs = missing.map(({ input }) => input);
  return {
    outputs: [...new Set(inputs.flatMap(resting))],
    inputs,
    reason:
      `Axiom can't calculate cash assistance in ${state} yet. ${missing.map(({ basis }) => basis).join(". ")}, and Axiom's rules don't have ${missing.length > 1 ? "these numbers" : "that number"}. ` +
      "The State's cash assistance office can say whether a family qualifies and for how much.",
    hint: `Name the State's office. For these outputs give no eligibility verdict either, also not from the other outputs, and send ${inputs.join(" or ")} only with a figure that the user stated.`,
  };
}

/** The $0 of a household that is eligible, for a first month whose share nobody
 *  stated. The $0 of one that isn't eligible holds for any month. */
function firstMonthGap(slug: string, facts: Facts, outputs: ShapedOutput[]): Gap | null {
  if (!FIRST_MONTH.programs.includes(slug) || facts[FIRST_MONTH.flag] !== true || facts[FIRST_MONTH.share] !== undefined) return null;
  const [benefit, eligible] = ["snap_benefit", "snap_eligible"].map((name) => outputs.find((o) => o.name === name));
  if (benefit?.value !== 0 || benefit.zero_because || (eligible && eligible.value !== "holds")) return null;
  return {
    outputs: [benefit.name],
    inputs: [FIRST_MONTH.share],
    reason: "The first month counts from the day of the application, and Axiom can't calculate that part yet.",
    hint: `For a full month's amount, calculate again without ${FIRST_MONTH.flag}, and say that it is a full month's.`,
  };
}

/** The request builder's calculation, for the tools. */
export async function computeProgram(options: BuildOptions): Promise<ShapedResult> {
  return withholdMissing(options, await calculate(options));
}

export function withholdMissing({ program, facts = {} }: BuildOptions, result: ShapedResult): ShapedResult {
  const gap = cashGap(program.slug, facts, result.outputs) ?? firstMonthGap(program.slug, facts, result.outputs);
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
    not_calculated: {
      outputs: gap.outputs,
      missing_inputs: gap.inputs,
      hint:
        `The outputs listed here have no value, because nobody gave ${gap.inputs.join(" or ")}. Say so in your own words, with the reason from applied.disclosures, and give no amount for them. ` +
        `${gap.hint} Every other output holds: use it as usual.`,
    },
  };
}
