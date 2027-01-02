/**
 * Numbers that the rules here don't have, or that stand at 0 when nobody states
 * them:
 * - the share of SNAP's first month, when a household may get only a part. An
 *   amount of SNAP is always the one for a full month, and says so. In
 *   California and New York the share is an input, and isn't used.
 * - the taxable income of the federal and New York's income tax. The rules don't
 *   work it out from other incomes, so the app asks for it. A stated $0 counts.
 *
 * Such an output goes out without a value, and with the reason. Every other
 * output of the same calculation goes out as it is. Which outputs rest on a
 * number is read from the compiled rules by scripts/missing-numbers.ts, which
 * also says how a number comes off the list.
 */
import lists from "./missing-number-outputs.json";
import { computeProgram as calculate, type BuildOptions, type Facts, type ShapedResult } from "./request-builder";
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
const COLORADO = {
  flag: "initial_application_month",
  days: ["application_date", "application_for_initial_month_benefits_day_of_month"],
  /** Whether it's that month. Asked for by themselves they go by what the call says, and without a word on it they have no value. */
  rules: ["household_initial_month", "snap_initial_month_proration_applies"],
  /** What is about the first month by its name. */
  share: ["snap_initial_month_prorated_allotment", "snap_initial_month_allotment_after_minimum_issuance", "snap_initial_month_proration_days", "snap_initial_month_proration_factor"],
};

/** A call about SNAP as one for a full month, and whether it named the first one, its day or its share. What the amount reads
 *  of them is left out. A flag that is neither yes nor no stays: that's a mistake. */
export function forFullMonth(options: BuildOptions): { options: BuildOptions; named: boolean } {
  const { program: { slug }, facts = {}, outputsOverride } = options;
  const colorado = slug === "us-co-snap";
  if (!colorado && !FIRST_MONTH.programs.includes(slug)) return { options, named: false };
  if (colorado && outputsOverride?.every((name) => COLORADO.rules.includes(name))) return { options, named: false };
  const flag = colorado ? COLORADO.flag : FIRST_MONTH.flag, days = colorado ? COLORADO.days : [FIRST_MONTH.day, FIRST_MONTH.share];
  if (facts[flag] !== true && !days.some((name) => facts[name] != null)) return { options, named: false };
  const out = [...(typeof facts[flag] === "boolean" ? [flag] : []), ...(colorado ? days : [FIRST_MONTH.share])];
  return { options: { ...options, facts: Object.fromEntries(Object.entries(facts).filter(([name]) => !out.includes(name))) }, named: true };
}

/** What the app says about the first month in the answer (paused-answer.ts). */
export const FIRST_MONTH_REASON = "Axiom can't calculate the part of the first month yet.";
export const FIRST_MONTH_OFFICE = "Your State's SNAP office can tell you what you get for the first month.";
const OFFICES: Record<string, string> = { "us-ca-snap": "county CalFresh office", "us-co-snap": "county SNAP office", "us-ny-snap": "local SNAP office" };
/** And under every amount of SNAP, once in an answer. `named`: the call named the first month, or its day. */
export const fullMonthNotice = (slug: string, named = false) =>
  `This is the amount for a full month. Your first payment can be smaller, or $0. Ask your ${OFFICES[slug] ?? "SNAP office"} what you get for the month you apply.${named ? " Axiom can't work out the part for that month yet." : ""}`;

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

const missingShare = (facts: Facts = {}) => (amount(facts[FIRST_MONTH.share]) ?? -1) < 0;

/** The $0 of a result about the first month that rests on a number nobody stated.
 *  A household that isn't eligible keeps its $0, which holds for any month. */
function firstMonthGap(slug: string, facts: Facts, { outputs }: ShapedResult): Gap | null {
  const { programs, share, own } = FIRST_MONTH;
  const eligible = outputs.find((o) => o.name === "snap_eligible");
  if (eligible && eligible.value !== "holds") return null;
  const open = slug === "us-co-snap" ? [...COLORADO.share, ...([COLORADO.flag, ...COLORADO.days].every((name) => facts[name] == null) ? COLORADO.rules : [])]
    : programs.includes(slug) && missingShare(facts) ? Object.entries(OUTPUTS[slug]).flatMap(([input, names]) => (input === own || (amount(facts[input]) ?? -1) < 0 ? names : [])) : [];
  const names = outputs.filter((o) => o.name !== "snap_benefit" && open.includes(o.name) && (o.value === 0 || slug === "us-co-snap")).map((o) => o.name);
  if (names.length === 0) return null;
  return {
    outputs: names,
    inputs: [share],
    reason: FIRST_MONTH_REASON,
    hint:
      `${names.join(" and ")} ${names.length > 1 ? "have" : "has"} no value for the first month. Give no amount for it. The app writes under your answer that it can't be calculated yet, and whom to ask: don't write that yourself. ` +
      "`snap_benefit` is the amount for a full month.",
  };
}

/** Whether a result rests on the taxable income of an income tax. */
export const restsOnTaxableIncome = (slug: string, name: string) =>
  Object.hasOwn(TAXABLE_INCOME, slug) && OUTPUTS[slug][TAXABLE_INCOME[slug].input].includes(name);

/** The amounts of SNAP that a household gets in a full month. What the rules work out on the way to them isn't one. */
const MONTHLY = ["snap_benefit", "snap_allotment", "snap_monthly_allotment", "snap_regular_month_allotment"];
/** Whether the sentence on a full month goes under a result. */
export const isFullMonth = ({ program }: BuildOptions, name: string, value: unknown): boolean =>
  program.program_id === "snap" && typeof value === "number" && value > 0 && MONTHLY.includes(name);
/** The amounts of SNAP for a household that a tool's result gives, $0 too. */
export function benefitsIn(result: unknown): number[] {
  const { error, outputs, name, value } = (result ?? {}) as Partial<ShapedResult> & { error?: string; name?: string; value?: unknown };
  return error ? [] : [...(outputs ?? []), { name, value }].flatMap((one) => (MONTHLY.includes(one.name ?? "") && typeof one.value === "number" ? [one.value] : []));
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

/** The request builder's calculation, for the tools. */
export async function computeProgram(options: BuildOptions): Promise<ShapedResult> {
  return withholdMissing(options, await calculate(options));
}

export function withholdMissing({ program, facts = {} }: BuildOptions, result: ShapedResult): ShapedResult {
  const gap = firstMonthGap(program.slug, facts, result) ?? taxableIncomeGap(program.slug, facts, result);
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
