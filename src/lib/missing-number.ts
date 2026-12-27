/**
 * SNAP's first month in California and New York, when a household may get only
 * a part. The rules take that share as an input, and the pinned release doesn't
 * have it: it stands at 0 when nobody states it.
 *
 * Such an output goes out without a value, and with the reason. Every other
 * output of the same calculation goes out as it is. Which outputs rest on a
 * number is read from the compiled rules by scripts/missing-numbers.ts, which
 * also says how a number comes off the list.
 */
import lists from "./missing-number-outputs.json";
import { computeProgram as calculate, type BuildOptions, type Facts, type ShapedOutput, type ShapedResult } from "./request-builder";

const OUTPUTS: Record<string, Record<string, string[]>> = lists;
const FIRST_MONTH = {
  programs: ["us-ca-snap", "us-ny-snap"],
  flag: "household_initial_month",
  share: "snap_initial_month_prorated_allotment",
  /** The rule that reads the share. Only an eligible household's benefit does. */
  issued: "snap_initial_month_issued_allotment",
  /** What New York's own figure rests on. That figure needs more facts that
   *  nobody states, so its $0 never counts. */
  own: "first_full_month_benefit_level",
};

/** What the app says about the first month in the answer (paused-answer.ts). */
export const FIRST_MONTH_REASON = "Axiom can't calculate the part of the first month yet.";
export const FIRST_MONTH_OFFICE = "Your State's SNAP office can tell you what you get for it.";
export const FULL_MONTH_ONLY = "What's calculated here is for a full month.";
/** Whether the first month of this program rests on a share that nobody has. */
export const firstMonthOpen = (slug: string): boolean => FIRST_MONTH.programs.includes(slug);

interface Gap { outputs: string[]; inputs: string[]; reason: string; hint: string }

/** A stated amount, as the engine reads it, or null. It would also read true as
 *  $1, and false or an empty text as $0. */
const amount = (value: unknown): number | null =>
  (typeof value === "number" || (typeof value === "string" && value.trim() !== "")) && Number.isFinite(Number(value)) ? Number(value) : null;

/** The $0 of an amount for the first month that rests on a number nobody stated.
 *  A household that isn't eligible keeps its $0, which holds for any month. */
function firstMonthGap(slug: string, facts: Facts, { outputs, provenance }: ShapedResult): Gap | null {
  const { programs, flag, share, issued, own } = FIRST_MONTH;
  if (!programs.includes(slug) || (amount(facts[share]) ?? -1) >= 0) return null;
  const eligible = outputs.find((o) => o.name === "snap_eligible");
  if (eligible && eligible.value !== "holds") return null;
  // A lookup has no snap_eligible. For the benefit the engine's trace says it.
  const first = facts[flag] === true && (eligible !== undefined || provenance.snap_benefit?.rule_path.some((id) => id.endsWith(`#${issued}`)));
  const open = Object.entries(OUTPUTS[slug]).flatMap(([input, names]) => (input === own || (amount(facts[input]) ?? -1) < 0 ? names : []));
  const names = outputs.filter((o) => o.value === 0 && open.includes(o.name) && (o.name !== "snap_benefit" || first)).map((o) => o.name);
  if (names.length === 0) return null;
  return {
    outputs: names,
    inputs: [share],
    reason: FIRST_MONTH_REASON,
    hint:
      `${names.join(" and ")} ${names.length > 1 ? "have" : "has"} no value for the first month. Give no amount for it. The app writes under your answer that it can't be calculated yet, and whom to ask: don't write that yourself. ` +
      `Send ${share} only with an amount that the user stated, and calculate snap_benefit with it. ` +
      `For a full month's amount, calculate snap_benefit without ${flag}, and say that it is a full month's.`,
  };
}

/** The results by age, for an age that nobody stated: the ages that are eligible
 *  have no amount either. The note beside them names it once. */
function withoutAmounts({ unstated_ages, notes }: ShapedResult["applied"], names: string[]) {
  if (!unstated_ages) return { notes };
  return {
    unstated_ages: unstated_ages.map((entry) => ({
      ...entry,
      results: entry.results.map(({ ages, outputs }) => ({
        ages,
        outputs: outputs.snap_eligible === "not_holds" ? outputs : Object.fromEntries(Object.entries(outputs).map(([name, value]) => [name, names.includes(name) ? null : value])),
      })),
    })),
    notes: notes.map((note) => names.reduce((text, name) => text.replace(`: don't present ${name} 0 as their amount.`, "."), note)),
  };
}

/** The request builder's calculation, for the tools. */
export async function computeProgram(options: BuildOptions): Promise<ShapedResult> {
  return withholdMissing(options, await calculate(options));
}

export function withholdMissing({ program, facts = {} }: BuildOptions, result: ShapedResult): ShapedResult {
  const gap = firstMonthGap(program.slug, facts, result);
  if (!gap) return result;
  const applied = { ...result.applied, disclosures: [...result.applied.disclosures, gap.reason] };
  return {
    ...result,
    outputs: result.outputs.map((o) => {
      if (!gap.outputs.includes(o.name)) return o;
      const { name, label, unit, semantics, entity, published_output, acknowledged_incomplete, legal_id } = o;
      return { name, label, value: null, unit, semantics, entity, published_output, acknowledged_incomplete, legal_id };
    }),
    // The request builder's warning on a $0 headline states the value.
    applied: {
      ...applied,
      ...withoutAmounts({ ...applied, notes: applied.notes.filter((note) => !gap.outputs.some((name) => note.startsWith(`WARNING: ${name} is $0`))) }, gap.outputs),
    },
    provenance: Object.fromEntries(Object.entries(result.provenance).filter(([name]) => !gap.outputs.includes(name))),
    not_calculated: { outputs: gap.outputs, missing_inputs: gap.inputs, hint: gap.hint },
  };
}
