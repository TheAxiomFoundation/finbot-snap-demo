/**
 * SNAP's first month and tax results that need more facts. A stated $0 counts.
 *
 * Such an output goes out without a value, and with the reason. Every other
 * output of the same calculation goes out as it is. Which outputs rest on a
 * number is read from the compiled rules by scripts/missing-numbers.ts, which
 * also says how a number comes off the list.
 */
import { OASDI_LIMIT_2026 } from "./catalog-overlay";
import lists from "./missing-number-outputs.json";
import { buildRequest, computeProgram as calculate, SENIOR_SSN, seniorFilers, type BuiltRequest, type BuildOptions, type Facts, type ShapedResult } from "./request-builder";
import { GAINS_TAXES, withheldFor } from "./withheld-results";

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
export const FIRST_MONTH_OFFICE = "Your State's SNAP office can tell you what you get for the first month.";
export const FULL_MONTH_ONLY = "The SNAP calculated here is for a full month.";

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

/** `questions`: the parts of the question, where different results wait for them. Any
 *  result on a program's taxable income settles the part under the program's name. */
interface Gap { outputs: string[]; inputs: string[]; reason?: string; question?: string; questions?: Array<{ result: string; question: string }>; hint: string }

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
      `${names.join(" and ")} ${names.length > 1 ? "have" : "has"} no value for the first month. Give no amount for it. The app writes under your answer that it can't be calculated yet, and whom to ask: don't write that yourself. Only when another call gave an amount for a first month does it write nothing: if this one is still open then, say so yourself. ` +
      `Send ${share} only with an amount that the user stated, and calculate snap_benefit with it. ` +
      `For a full month's amount, calculate snap_benefit without ${flag}, and say that it is a full month's.`,
  };
}

/** Whether a result rests on the taxable income of an income tax. */
export const restsOnTaxableIncome = (slug: string, name: string) =>
  Object.hasOwn(TAXABLE_INCOME, slug) && OUTPUTS[slug][TAXABLE_INCOME[slug].input].includes(name);

const incomeQuestion = (year: string) => `What's your adjusted gross income for ${year}? That's your income before the standard or itemized deductions.`;

const statusQuestion = "How do you file: single, jointly, separately, as head of household or as a surviving spouse?";

/** What the assistant is told wherever the call has to say who files. */
const WHO_FILES =
  "For the senior deduction, list the person who files in members, with is_taxpayer: true and their age at the end of the year. On a joint return, list the spouse too, with is_spouse_of_taxpayer: true and that age. " +
  "Put each mark into that person's own facts, never both on one person, and none on anybody else. An age in the top-level facts has to be the taxpayer's. Facts about a child or another relative belong in that person's own entry.";

/** Questions about the people whose records went to the engine, or none where the
 *  deduction is $0 whatever is still open. A person without an SSN on the return
 *  adds nothing at any age. Until it's said how they file, there can be a spouse. */
export function seniorQuestions({ facts = {} }: BuildOptions, year: string, amountsOnly: boolean, { taxpayer, spouse }: NonNullable<BuiltRequest["senior"]>) {
  const status = amount(facts.filing_status), income = amount(facts.adjusted_gross_income), couple = status === null || status === 1;
  // 26 USC 151(d)(5)(C)(iii): from these incomes on it's $0 at any age.
  if (status === 2 || (amountsOnly && income !== null && income >= (couple ? 250_000 : 175_000))) return {};
  const ageOf = (p?: Facts) => (p?.[SENIOR_SSN] === false ? 0 : amount(p?.age));
  const age = ageOf(taxpayer), other = couple ? ageOf(spouse) : 0;
  if (age !== null && other !== null && Math.max(age, other) < 65) return {};
  const who = [...(age === null ? ["you"] : []), ...(other === null && (spouse || status === 1) ? ["your spouse"] : [])].join(" and ");
  return {
    age: who && `How old will ${who} be at the end of ${year}?`,
    status: status === null && statusQuestion,
    income: income === null && incomeQuestion(year),
  };
}

/** All missing facts for the requested tax results, in one question. */
function taxGap(options: BuildOptions, { outputs, period }: ShapedResult, senior?: BuiltRequest["senior"]): Gap | null {
  const { program: { slug }, facts = {} } = options;
  const names = outputs.map((o) => o.name), year = period?.slice(0, 4);
  const missing = new Set<string>(), inputs: string[] = [], questions: string[] = [], waiting: string[] = [];
  const ask = (affected: string[], slots: string[], question: string) => {
    affected.forEach((name) => missing.add(name));
    inputs.push(...slots);
    questions.push(question);
    waiting.push(slots[0] === TAXABLE_INCOME[slug]?.input ? slug : affected[0]);
  };
  const taxes = names.filter((name) => restsOnTaxableIncome(slug, name) && !withheldFor(slug, name));
  const tax = TAXABLE_INCOME[slug];
  if (taxes.length && amount(facts[tax.input]) === null) ask(taxes, [tax.input], `What's your ${tax.name} for ${year}? That's ${tax.means}.`);
  const seniors = names.filter((name) => name.startsWith("senior_deduction") && name !== "senior_deduction_phaseout_threshold");
  const filers = seniors.length && year >= "2025" && year <= "2028" ? (senior === undefined ? seniorFilers(options) : senior) : undefined;
  if (filers) {
    const amounts = seniors.filter((name) => !["senior_deduction_eligible", "senior_deduction_qualified_individual"].includes(name));
    const start = questions.length;
    const open = seniorQuestions(options, year, amounts.length === seniors.length, filers);
    if (open.age) ask(seniors, ["age"], open.age);
    // A deduction of $0 settles none of these: they rest on the filing status, the income or both.
    const onStatus = seniors.filter((name) => /_(eligible|amount_per_qualified_individual)$/.test(name));
    const onIncome = amounts.filter((name) => /_(modified_adjusted_gross_income|amount_per_qualified_individual)$/.test(name));
    if (open.status) ask(seniors, ["filing_status"], open.status);
    else if (onStatus.length && amount(facts.filing_status) === null) ask(onStatus, ["filing_status"], statusQuestion);
    if (open.income && amounts.length) ask(amounts, ["adjusted_gross_income"], open.income);
    else if (onIncome.length && amount(facts.adjusted_gross_income) === null) ask(onIncome, ["adjusted_gross_income"], incomeQuestion(year));
    if (questions.length > start) questions[start] = `The senior deduction counts only people whose Social Security numbers are on the return. It's up to $6,000 for you if you're 65 or older by the end of ${year}, and up to $6,000 for your spouse on a joint return if they are. Married people who file separately don't get it. It gets smaller above $75,000 of income, or $150,000 on a joint return. ${questions[start]}`;
  }
  const gains = names.filter((name) => GAINS_TAXES.includes(name));
  const sources = ["long_term_capital_gains", "qualified_dividend_income", "short_term_capital_gains"];
  if (gains.length && sources.every((key) => amount(facts[key]) === null)) ask(gains, sources, `How much did you gain in ${year} on things you'd owned for more than a year, and how much did you get in qualified dividends?`);
  if (names.includes("oasdi_wage_tax") && amount(facts.wages) === null) ask(["oasdi_wage_tax"], ["wages"], `What are your wages for ${year}, before taxes and retirement savings are taken out?`);
  const overLimit = names.includes("oasdi_wage_tax") && year === "2026" && (amount(facts.wages) ?? 0) > OASDI_LIMIT_2026;
  if (overLimit) ask(["oasdi_wage_tax"], ["wages"], `In 2026, each employer takes out Social Security tax on at most $${OASDI_LIMIT_2026.toLocaleString("en-US")} of your wages. Did all of your wages come from one employer?`);
  if (names.includes("us_tariff_duty")) {
    const value = amount(facts.customs_value) === null, country = typeof facts.country_of_origin !== "string" || !facts.country_of_origin.trim();
    if (value || country) ask(["us_tariff_duty"], [...(value ? ["customs_value"] : []), ...(country ? ["country_of_origin"] : [])],
      value ? `What did you pay for the goods, in US dollars${country ? ", and which country were they made in" : ""}?` : "Which country were the goods made in?");
  }
  if (filers === null) {
    seniors.forEach((name) => missing.add(name));
    inputs.push("is_taxpayer");
  }
  if (!missing.size) return null;
  const stated = tax && inputs.includes(tax.input) ? ` or ${tax.stated}` : "";
  let hint = "Give no amount or verdict for these results.";
  if (filers === null) hint += " This call doesn't say who files. Correct it and call again. If the user hasn't said who files, ask them.";
  if (questions.length) hint += ` If the user has stated the missing facts (a zero counts)${stated}, call again with them. Otherwise the app asks the question. If this answer already has another calculation of this tax, put the question yourself.`;
  if (filers === null || inputs.includes("age")) hint += ` ${WHO_FILES}`;
  if (overLimit) hint += ` With one employer, call again with wages of ${OASDI_LIMIT_2026}. With several employers, call once for each employer with that employer's wages up to ${OASDI_LIMIT_2026}. Give the amounts by employer without adding them.`;
  const apart = new Set(waiting).size > 1 && { questions: questions.map((question, i) => ({ result: waiting[i], question })) };
  return { outputs: [...missing], inputs, ...(questions.length && { question: questions.join(" ") }), ...apart, hint };
}

/** The question, or what the assistant has to correct, stands alone when every requested result waits for it. */
export function questionInstead(program: string, { outputs, not_calculated }: Pick<ShapedResult, "outputs" | "not_calculated">) {
  if (!not_calculated || !outputs.every((o) => not_calculated.outputs.includes(o.name))) return null;
  const { question, questions, missing_inputs, outputs: [missing_output] } = not_calculated;
  if (!question && !missing_inputs.includes("is_taxpayer")) return null;
  const missing = missing_inputs.includes(TAXABLE_INCOME[program]?.input) ? { kind: TAXABLE_INCOME_MISSING }
    : question ? { kind: "tax_facts_missing", missing_output } : { kind: "filers_unclear" };
  return { error: question ?? "This call doesn't say who files.", ...missing, program, ...(questions && { questions }), hint: `Nothing was calculated. ${not_calculated.hint}` };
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

/** Whether these results are all that a call asks for: the senior deduction, without
 *  a taxable income for the tax. */
export const onlySenior = ({ program, facts }: Pick<BuildOptions, "program" | "facts">, names: string[] = []) =>
  program.slug === "us-fiit" && amount(facts?.taxable_income) === null && names.length > 0 && names.every((name) => /(^|#)senior_deduction/.test(name));

/** The request builder's calculation, for the tools. */
export async function computeProgram(options: BuildOptions): Promise<ShapedResult> {
  if (onlySenior(options, options.extraOutputs)) options = { ...options, outputsOverride: options.extraOutputs, extraOutputs: undefined };
  const built = buildRequest(options);
  return withholdMissing(options, await calculate(options, built), built.senior);
}

export function withholdMissing(options: BuildOptions, result: ShapedResult, senior?: BuiltRequest["senior"]): ShapedResult {
  const gap = firstMonthGap(options.program.slug, options.facts ?? {}, result) ?? taxGap(options, result, senior);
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
    not_calculated: { outputs: gap.outputs, missing_inputs: gap.inputs, ...(gap.question && { question: gap.question }), ...(gap.questions && { questions: gap.questions }), hint: gap.hint },
  };
}
