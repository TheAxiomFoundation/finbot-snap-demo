/**
 * Numbers that the rules here don't have, or that stand at 0 when nobody states
 * them:
 * - the share of SNAP's first month, when a household may get only a part. In
 *   California and New York it's an input. In Colorado the benefit is always a
 *   full month's.
 * - the taxable income of the federal and New York's income tax. The rules don't
 *   work it out from other incomes, so the app asks for it. A stated $0 counts.
 *
 * Such an output goes out without a value, and with the reason. Every other
 * output of the same calculation goes out as it is. Which outputs rest on a
 * number is read from the compiled rules by scripts/missing-numbers.ts, which
 * also says how a number comes off the list.
 */
import lists from "./missing-number-outputs.json";
import { computeProgram as calculate, type BuildOptions, type Facts, type ShapedOutput, type ShapedResult } from "./request-builder";
import { isAllotment } from "./snap-members";
import { withheldFor, withoutFigures } from "./withheld-results";

const OUTPUTS: Record<string, Record<string, string[]>> = lists;
const FIRST_MONTH = {
  programs: ["us-ca-snap", "us-ny-snap"],
  flag: "household_initial_month",
  share: "snap_initial_month_prorated_allotment",
  /** California's day of the application. */
  day: "application_date_day_of_month",
  /** The rule that reads the share. Only an eligible household's benefit does. */
  issued: "snap_initial_month_issued_allotment",
  /** What New York's own figure rests on. That figure needs more facts that
   *  nobody states, so its $0 never counts. */
  own: "first_full_month_benefit_level",
};

/** Colorado's first month starts with the day of the application (10 CCR 2506-1, 4.207.2(C)). */
export const COLORADO = {
  flag: "initial_application_month",
  date: "application_date",
  day: "application_for_initial_month_benefits_day_of_month",
  /** What a household gets in the month that is asked about. */
  month: ["snap_benefit", "snap_allotment"],
  /** What is about the first month by its name. */
  share: ["snap_initial_month_prorated_allotment", "snap_initial_month_allotment_after_minimum_issuance", "snap_initial_month_proration_days", "snap_initial_month_proration_factor"],
};

/** What the app says about the first month in the answer (paused-answer.ts). */
export const FIRST_MONTH_REASON = "Axiom can't calculate the part of the first month yet.";
export const FIRST_MONTH_OFFICE = "Your State's SNAP office can tell you what you get for the first month.";
/** And under every amount of SNAP, once in an answer. */
export const FULL_MONTH = "This is the amount for a full month. In the month you apply, you get a part of it, counted from the day the office gets your application.";

/** The income taxes, and the taxable income that each is calculated on. */
const TAXABLE_INCOME: Record<string, { input: string; name: string; means: string; stated: string }> = {
  "us-fiit": { input: "taxable_income", name: "taxable income", means: "your income after deductions", stated: "has named an income and the deductions from it" },
  "us-ny-income-tax": {
    input: "ny_pit_pilot_state_taxable_income", name: "New York taxable income",
    means: "the taxable income on your New York return, after New York's own deductions and exclusions", stated: "has named a New York income and all of New York's deductions and exclusions from it",
  },
};
/** What a tool returns in place of a result when nothing else was asked for. */
export const TAXABLE_INCOME_MISSING = "taxable_income_missing";

interface Gap { outputs: string[]; inputs: string[]; reason?: string; question?: string; hint: string }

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
  // A trace through the issued allotment also shows eligibility.
  const first = facts[flag] === true && (eligible !== undefined || provenance.snap_benefit?.rule_path.some((id) => id.endsWith(`#${issued}`)));
  const open = Object.entries(OUTPUTS[slug]).flatMap(([input, names]) => (input === own || (amount(facts[input]) ?? -1) < 0 ? names : []));
  const names = outputs.filter((o) => o.value === 0 && open.includes(o.name) && (o.name !== "snap_benefit" || first)).map((o) => o.name);
  if (names.length === 0) return null;
  return {
    outputs: names,
    inputs: [share],
    reason: FIRST_MONTH_REASON,
    hint:
      `${names.join(" and ")} ${names.length > 1 ? "have" : "has"} no value for the first month. Give no amount for it. The app writes under your answer that it can't be calculated yet, and whom to ask: don't write that yourself. Only when another call gave an amount for a first month does it write nothing: if this one is still open then, say so yourself. ` +
      `Send ${share} only with an amount that the user stated, and calculate snap_benefit with it. ` +
      `For a full month's amount, calculate snap_benefit without ${flag}, and say that it is a full month's.`,
  };
}

/** Whether a result rests on the taxable income of an income tax. */
export const restsOnTaxableIncome = (slug: string, name: string) =>
  Object.hasOwn(TAXABLE_INCOME, slug) && OUTPUTS[slug][TAXABLE_INCOME[slug].input].includes(name);

/** The day of the month on which a household applies, if it's stated. */
const dayOfApplication = (facts: Facts) => amount(facts[COLORADO.day]) ?? amount(/^\d{4}-\d{2}-(\d{2})/.exec(String(facts[COLORADO.date] ?? ""))?.[1]);
/** Whether somebody applies after the first day of a month. */
export const appliesLater = (facts: Facts) => ![null, 1].includes(dayOfApplication(facts));

/** Whether a call asks for a part of a month: a day of application says so, unless the call says that it isn't the first month. */
const asksForPart = (facts: Facts) => dayOfApplication(facts) !== 1 && (facts[COLORADO.flag] === true || (facts[COLORADO.flag] !== false && dayOfApplication(facts) !== null));

/** Colorado's amounts for a first month that doesn't start with its first day. */
function colorado(slug: string, facts: Facts, { outputs }: ShapedResult): Gap | null {
  if (slug !== "us-co-snap") return null;
  const { flag, month, share } = COLORADO;
  const part = asksForPart(facts);
  const eligible = outputs.find((o) => o.name === "snap_eligible")?.value !== "not_holds";
  const names = outputs.filter((o) => (share.includes(o.name) ? dayOfApplication(facts) !== 1 : part && eligible && month.includes(o.name))).map((o) => o.name);
  if (names.length === 0) return null;
  return {
    outputs: names,
    inputs: [flag],
    reason: FIRST_MONTH_REASON,
    hint:
      `${names.join(" and ")} ${names.length > 1 ? "have" : "has"} no value for the first month. Give no amount for it. The app writes under your answer that it can't be calculated yet, and whom to ask: don't write that yourself. ` +
      `If the user asks for a full month's amount after this answer, calculate snap_benefit without ${flag} and without a day of application.`,
  };
}

/** Whether the sentence on a full month goes under a result: under a household's SNAP, not under a first month's
 *  own amount, and not for somebody who applies on the first day of a month and gets the whole of it. */
export function isFullMonth({ program, facts = {} }: BuildOptions, name: string, value: unknown): boolean {
  if (!(typeof value === "number" && value > 0) || !/^snap_(?!initial_month)/.test(name) || !isAllotment(program, name)) return false;
  if (program.slug === "us-co-snap") return dayOfApplication(facts) !== 1;
  if (amount(facts[FIRST_MONTH.day]) === 1) return false;
  return !(facts[FIRST_MONTH.flag] === true && OUTPUTS[program.slug]?.[FIRST_MONTH.share]?.includes(name));
}

/** An income tax, and what else rests on a taxable income that nobody stated. */
function taxableIncomeGap(slug: string, facts: Facts, { outputs, period }: ShapedResult): Gap | null {
  const names = outputs.map((o) => o.name).filter((one) => restsOnTaxableIncome(slug, one) && !withheldFor(slug, one));
  if (names.length === 0) return null;
  const { input, name, means, stated } = TAXABLE_INCOME[slug];
  if (amount(facts[input]) !== null) return null;
  return {
    outputs: names,
    inputs: [input],
    question: `What's your ${name} for ${period.slice(0, 4)}? That's ${means}.`,
    hint:
      `The call states no \`${input}\`, so nothing that rests on it was calculated. Give no amount for it, $0 included. ` +
      `If the user has said what it is (a zero counts), or ${stated}, call again with it. ` +
      `Otherwise the app puts the question for it to the user: don't answer it yourself, and wait for the next message. If this answer already has another calculation of this tax, put the question yourself.`,
  };
}

/** The question for the taxable income in place of a result that has nothing
 *  without it, or null. */
export function questionInstead(program: string, { outputs, not_calculated }: Pick<ShapedResult, "outputs" | "not_calculated">) {
  if (!not_calculated?.question || !outputs.every((o) => not_calculated.outputs.includes(o.name))) return null;
  return { error: not_calculated.question, kind: TAXABLE_INCOME_MISSING, program, hint: `Nothing was calculated. ${not_calculated.hint}` };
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

/** The missing share can be identified even on a retry barred before calculation. */
export function missingFirstMonthShare({ program, facts }: BuildOptions): string | undefined {
  const { flag, programs, share } = FIRST_MONTH;
  return programs.includes(program.slug) && facts?.[flag] === true && (amount(facts[share]) ?? -1) < 0 ? share : undefined;
}

/** The request builder's calculation, for the tools. */
export async function computeProgram(options: BuildOptions): Promise<ShapedResult> {
  // A benefit lookup can lack a trace. Ask for eligibility in the same run
  // to distinguish an ineligible household's $0 from an unstated share.
  const lookup = options.outputsOverride?.length === 1 && COLORADO.month.includes(options.outputsOverride[0]) && !options.extraOutputs?.length;
  if (lookup && (missingFirstMonthShare(options) || (options.program.slug === "us-co-snap" && asksForPart(options.facts ?? {})))) {
    const result = await calculate({ ...options, extraOutputs: ["snap_eligible"] });
    return withoutFigures(withholdMissing(options, result), new Set(["snap_eligible"]));
  }
  return withholdMissing(options, await calculate(options));
}

export function withholdMissing({ program, facts = {} }: BuildOptions, result: ShapedResult): ShapedResult {
  const gap = firstMonthGap(program.slug, facts, result) ?? colorado(program.slug, facts, result) ?? taxableIncomeGap(program.slug, facts, result);
  if (!gap) return result;
  const applied = { ...result.applied, disclosures: [...result.applied.disclosures, ...(gap.reason ? [gap.reason] : [])] };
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
    not_calculated: { outputs: gap.outputs, missing_inputs: gap.inputs, ...(gap.question && { question: gap.question }), hint: gap.hint },
  };
}
