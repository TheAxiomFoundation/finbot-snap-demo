/**
 * Cash assistance in Arizona, Connecticut and Delaware, whose rules measure
 * against numbers that the pinned release doesn't have. They are inputs that
 * stand at 0, so the calculation gave every family $0.
 *
 * An output that rests on such a number goes out without a value, and with the
 * reason, unless the call states the number. Every other output of the same
 * calculation goes out as it is. Which outputs those are is read from the
 * compiled rules by scripts/missing-numbers.ts, which also says how a number
 * comes off the list.
 */
import lists from "./missing-number-outputs.json";
import { formatValue } from "./money";
import { computeProgram as calculate, type BuildOptions, type ShapedResult } from "./request-builder";

const OUTPUTS: Record<string, Record<string, string[]>> = lists;
const MISSING: Record<string, { state: string; numbers: Array<{ input: string; basis: string; when?: string }> }> = {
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

/** Delaware's payment standards are encoded as they stood until September 2026
 *  (rulespec-us#4036). */
const OLD_TABLE = { program: "us-de-tanf", output: "de_tanf_payment_standard" };

/** An amount above 0. The engine would take true for $1. */
const stated = (value: unknown) => typeof value !== "boolean" && Number.isFinite(Number(value)) && Number(value) > 0;

/** The request builder's calculation, for the tools. */
export async function computeProgram(options: BuildOptions): Promise<ShapedResult> {
  return withholdMissing(options, await calculate(options));
}

export function withholdMissing({ program, facts = {} }: BuildOptions, result: ShapedResult): ShapedResult {
  const disclosures: string[] = [];
  const old = program.slug === OLD_TABLE.program && result.outputs.find((o) => o.name === OLD_TABLE.output)?.value;
  if (typeof old === "number") {
    disclosures.push(`${formatValue(old, "USD")} is Delaware's payment standard through September 2026. The State raised its payment standards on October 1, 2026, so from then on this amount is too low.`);
  }
  const { state, numbers } = MISSING[program.slug] ?? { state: "", numbers: [] };
  const reads = (input: string) => result.outputs.map((o) => o.name).filter((name) => OUTPUTS[program.slug][input].includes(name));
  const missing = numbers.filter(({ input, when }) => !stated(facts[input]) && (!when || facts[when] === true) && reads(input).length > 0);
  const names = [...new Set(missing.flatMap(({ input }) => reads(input)))];
  if (names.length > 0) {
    disclosures.push(
      `Axiom can't calculate cash assistance in ${state} yet. ${missing.map(({ basis }) => basis).join(". ")}, and Axiom's rules don't have ${missing.length > 1 ? "these numbers" : "that number"}. ` +
      "The State's cash assistance office can say whether a family qualifies and for how much."
    );
  }
  if (disclosures.length === 0) return result;
  const inputs = missing.map(({ input }) => input);
  const named = names.length > 0 ? new RegExp(`\\b(${names.join("|")})\\b`) : null;
  return {
    ...result,
    outputs: result.outputs.map((o) => {
      if (!names.includes(o.name)) return o;
      const { name, label, unit, semantics, entity, published_output, acknowledged_incomplete, legal_id } = o;
      return { name, label, value: null, unit, semantics, entity, published_output, acknowledged_incomplete, legal_id };
    }),
    // A note about one of them explains the value that isn't given.
    applied: { ...result.applied, notes: result.applied.notes.filter((note) => !named?.test(note)), disclosures: [...result.applied.disclosures, ...disclosures] },
    provenance: Object.fromEntries(Object.entries(result.provenance).filter(([name]) => !names.includes(name))),
    ...(names.length > 0 && {
      not_calculated: {
        outputs: names,
        missing_inputs: inputs,
        hint:
          `The outputs listed here have no value, because nobody gave ${inputs.join(" or ")}. Say so in your own words, with the reason from applied.disclosures and the State's office. ` +
          `For these outputs give no amount and no eligibility verdict, also not from the other outputs, and send ${inputs.join(" or ")} only with a figure that the user stated. Every other output holds: use it as usual.`,
      },
    }),
  };
}
