/**
 * Federal credits, minimum tax, income exclusions and the senior deduction, which the chatbot doesn't give.
 *
 * withheld-results.json has their names, read from the compiled rules by
 * scripts/withheld-results.ts. The calculation stays as it is. The tools take
 * these results out of what it returns, and refuse them when one is asked for;
 * the program list, the program pages, the pre-fetch and the system prompt show
 * the program without them.
 *
 * To bring one group back, delete its reason in the list; for all of them,
 * delete the program's entry and its label in
 * request-builder.ts, and name its headline in catalog-overlay.ts.
 */
import type { CatalogProgram } from "./catalog";
import type { Facts, ShapedResult } from "./request-builder";
import { OASDI_LIMIT_2026 } from "./catalog-overlay";
import lists from "./withheld-results.json";

interface Entry { headline: string; reasons: Record<string, { sections: string[]; sections_only?: boolean; carried_by: string[]; outputs: string[] }>; inputs: string[]; headline_inputs: string[] }
export const WITHHELD_RESULTS: Record<string, Entry> = lists;

/** The reply wherever one of the credits is asked for. */
export const CREDITS_REPLY =
  "Axiom can't calculate the child tax credit or the earned income credit yet: its rules for them aren't complete, so an amount could be wrong. The IRS can tell you whether you qualify and for how much.";
const CHILD_CREDIT_PAGE = "https://www.irs.gov/credits-deductions/individuals/child-tax-credit-and-credit-for-other-dependents";
const EARNED_INCOME_CREDIT_PAGE = "https://www.irs.gov/credits-deductions/individuals/earned-income-tax-credit-eitc";
/** The same in an answer, with the IRS's own pages. */
export const CREDITS_ANSWER = `${CREDITS_REPLY} See its pages on the [child tax credit](${CHILD_CREDIT_PAGE}) and the [earned income credit](${EARNED_INCOME_CREDIT_PAGE}).`;

export const MINIMUM_TAX_REPLY = "Axiom can't calculate the alternative minimum tax yet. The IRS can tell you whether you owe it.";
const ABROAD = "Axiom can't calculate yet how much income from abroad or from a US territory is left out of your federal tax. The IRS can tell you what applies to you.";
const MILITARY = "Axiom can't calculate yet how much pay from a combat zone is free of federal tax. The IRS can tell you what applies to you.";
const SENIOR = "Axiom can't calculate the senior deduction yet. The IRS can tell you whether you qualify and for how much.";

/** The names of the credits, in a line of an answer. Other words for them ("tax
 *  credit for my kids") can mean another credit. */
const CREDITS = /\b((additional )?child tax credits?|a?ctc|earned[- ]income (tax )?credits?|eitc|eic)\b/i;

/** For each reason in the list: what the tools say, what the app writes into an
 *  answer, and the words that name it. */
export const REASONS: Record<string, { reply: string; answer: string; words: RegExp }> = {
  credits: { reply: CREDITS_REPLY, answer: CREDITS_ANSWER, words: CREDITS },
  minimum_tax: { reply: MINIMUM_TAX_REPLY, answer: MINIMUM_TAX_REPLY, words: /\balternative minimum tax\b/i },
  // Rent abroad or a soldier's pay isn't about what is left out of the tax.
  abroad: { reply: ABROAD, answer: ABROAD, words: /(?=.*\b(abroad|overseas|foreign|US territory|Puerto Rico|American Samoa|Guam|Northern Mariana Islands)\b)(?=.*\b(exclu\w*|tax\w*|left out)\b)/i },
  military: { reply: MILITARY, answer: MILITARY, words: /(?=.*\b(combat|military)\b)(?=.*\b(exclu\w*|tax\w*|left out)\b)/i },
  senior: { reply: SENIOR, answer: SENIOR, words: /\bsenior (bonus |tax )?deduction\b|\bdeduction for (seniors|(older )?(people|adults|taxpayers)( aged?| who are)? (65|older))\b/i },
};

/** The replies that stand with the program in the list and on its page. */
export const withheldReplies = (slug: string): string[] => Object.keys(WITHHELD_RESULTS[slug]?.reasons ?? {}).map((reason) => REASONS[reason].reply);

/** The reason why a result is withheld, or null. */
export const withheldFor = (slug: string, name: string): string | null =>
  Object.entries(WITHHELD_RESULTS[slug]?.reasons ?? {}).find(([, { outputs }]) => outputs.includes(name))?.[0] ?? null;

/** What a tool returns in place of a withheld result. */
export const withheldReply = (program: string, reason: string) => ({
  error: REASONS[reason].reply,
  kind: "result_withheld" as const,
  program,
  reason,
  hint: "The app puts the sentences in `error` into the answer where they belong. Give no amount, limit or opinion for it from memory or a legal text, and don't try another tool to get one.",
});

/** The program without its withheld results and the inputs that only they read. */
export function shownProgram(program: CatalogProgram): CatalogProgram {
  const entry = WITHHELD_RESULTS[program.slug];
  if (!entry) return program;
  const outputs = shownIn(entry);
  const certified_outputs = program.certified_outputs.filter(outputs);
  return {
    ...program,
    description: program.description.replace(/Outputs: [^.]*\./, `Outputs: ${certified_outputs.join(", ")}.`),
    certified_outputs,
    acknowledged_incomplete: program.acknowledged_incomplete.filter(outputs),
    outputs: program.outputs.filter((o) => outputs(o.name)),
    inputs: Object.fromEntries(Object.entries(program.inputs).map(([entity, slots]) => [entity, slots.filter((slot) => without(entry.inputs)(slot.name))])),
    relations: program.relations.filter((relation) => !relation.gate_judgments?.length || relation.gate_judgments.some(outputs)),
  };
}

function without(names: readonly string[]): (name: string) => boolean {
  const set = new Set(names);
  return (name) => !set.has(name);
}

const withheldIn = ({ reasons }: Entry) => Object.values(reasons).flatMap((reason) => reason.outputs);
const shownIn = (entry: Entry) => without(withheldIn(entry));

/** A calculation without the withheld results. */
export function withoutWithheld(program: CatalogProgram, result: ShapedResult): ShapedResult {
  const entry = WITHHELD_RESULTS[program.slug];
  if (!entry) return result;
  const kept = shownIn(entry);
  const input = without(entry.inputs);
  const outputs = result.outputs.filter((o) => kept(o.name));
  const checks = (result.member_checks ?? []).map((m) => (m.checks ? { ...m, checks: m.checks.filter((c) => kept(c.name)) } : m));
  const member_checks = checks.filter((m) => ((m.same_as ? checks[m.same_as - 1] : m)?.checks ?? []).length > 0);
  const { assumed_facts, unstated_ages, defaulted_income_slots, overlay_defaults_in_effect, ...applied } = result.applied;
  const assumed = assumed_facts?.filter((fact) => input(fact.slot));
  const ages = unstated_ages
    ?.map((age) => ({ ...age, results: age.results.map((r) => ({ ...r, outputs: Object.fromEntries(Object.entries(r.outputs).filter(([name]) => kept(name))) })) }))
    .filter(({ results }) => new Set(results.map((r) => JSON.stringify(r.outputs))).size > 1);
  const income = defaulted_income_slots?.filter(input);
  const incomplete = outputs.filter((o) => o.acknowledged_incomplete).map((o) => o.name);
  const base = (id: string | null | undefined) => id?.split("#")[0];
  const sources = new Set(outputs.map((o) => base(o.legal_id)));
  const gone = new Set(result.outputs.filter((o) => !kept(o.name)).map((o) => base(o.legal_id)));
  return {
    ...result,
    outputs,
    member_checks: member_checks.length > 0 ? member_checks : undefined,
    applied: {
      ...applied,
      ...(assumed?.length && { assumed_facts: assumed }),
      ...(ages?.length && { unstated_ages: ages }),
      ...(income?.length && { defaulted_income_slots: income }),
      ...(overlay_defaults_in_effect && { overlay_defaults_in_effect: Object.fromEntries(Object.entries(overlay_defaults_in_effect).filter(([name]) => input(name))) }),
      notes: applied.notes.flatMap((note) => shownNote(note, income ?? [], entry)),
    },
    citations: result.citations.filter(({ id }) => sources.has(id) || !gone.has(id)),
    incomplete_note: incomplete.length > 0 ? `Flagged in the program spec as not fully encoded: ${incomplete.join(", ")}.` : null,
    provenance: Object.fromEntries(Object.entries(result.provenance).filter(([name]) => kept(name))),
  };
}

/** The reasons for which the tools no longer give what an earlier result holds. */
export function reasonsIn(slug: string, result: unknown): string[] {
  const { name, outputs } = (result ?? {}) as { name?: string; outputs?: Array<{ name?: string } | null> };
  const names = [name, ...(Array.isArray(outputs) ? outputs.map((o) => o?.name) : [])];
  return [...new Set(names.flatMap((one) => (one && withheldFor(slug, one)) || []))];
}

/** An earlier call's result as the tools would give it now. */
export function withoutWithheldResult(program: CatalogProgram, result: unknown): unknown {
  const held = (result ?? {}) as Partial<ShapedResult> & { name?: string };
  const outputs = Array.isArray(held.outputs) ? held.outputs : null;
  const [reason] = reasonsIn(program.slug, result);
  if (!reason) return result;
  if (!outputs) return withheldReply(program.slug, reason);
  const { provenance, ...shown } = withoutWithheld(program, { citations: [], provenance: {}, ...held, outputs, applied: { notes: [], ...held.applied } } as unknown as ShapedResult);
  return { ...shown, primary_output: WITHHELD_RESULTS[program.slug].headline };
}

const zeroWarning = (headline: string) => `WARNING: ${headline} is $0, but income-like slot(s) `;

/** The note, or none when it's about a withheld result. The warning on a $0
 *  headline stays only for income that the headline reads and nobody stated. */
function shownNote(note: string, income: string[], entry: Entry): string[] {
  const { headline, inputs, headline_inputs } = entry;
  const start = zeroWarning(headline);
  if (note.startsWith(start)) {
    const unstated = income.filter((name) => headline_inputs.includes(name));
    if (unstated.length === 0) return [];
    return [`${start}${unstated.join(", ")}${note.slice(note.indexOf(" stayed at their 0 defaults")).replace(" (e.g. credits computed from earned income or AGI)", "")}`];
  }
  return [...withheldIn(entry), ...inputs].some((name) => new RegExp(`\\b${name}\\b`).test(note)) ? [] : [note];
}

type Outcome = { toolName: string; args: unknown; result: unknown };

/** The federal tax itself, and the tax at the main rates that it's made of. */
const TAX_FIGURES = ["regular_tax_before_credits", "income_tax_main_rates"];
/** Gains and dividends that can have rates of their own. */
const GAINS = ["long_term_capital_gains", "qualified_dividend_income", "capital_gains_28_percent_rate_gain", "unrecaptured_section_1250_gain"];
/** Every figure that is a tax. The tax at the ordinary rates doesn't hold the one on gains, nor the other way round. */
export const GAINS_TAXES = ["capital_gains_tax", "main_capital_gains_tax", "unrecaptured_section_1250_gain_tax", "capital_gains_28_percent_rate_gain_tax"];
const TAXES = [...TAX_FIGURES, ...GAINS_TAXES];
/** The filing statuses by the number that the rules read. Any other number has
 *  the rates for a single person there, and so does a status that nobody stated. */
const FILING = ["as single", "jointly", "separately", "as head of household", "as a surviving spouse"];
/** Whether a call gave a result, for any program. */
const gave = ({ toolName, result }: Outcome) => ["compute", "lookup_value"].includes(toolName) && !(result as { error?: string } | null)?.error;

/** A call for the federal tax: what it gave, and what it stated. */
function federal(outcome: Outcome): { outputs: Array<{ name?: string; value?: unknown }>; stated: Record<string, unknown> } | null {
  const { program } = (outcome.args ?? {}) as { program?: string };
  const result = (outcome.result ?? {}) as Partial<ShapedResult> & { name?: string; value?: unknown };
  if (program === undefined || !WITHHELD_RESULTS[program] || !gave(outcome)) return null;
  return { outputs: result.outputs ?? [result], stated: result.applied?.facts_applied ?? {} };
}

const dollars = (value: number) => `${value < 0 ? "-" : ""}$${Math.abs(Math.round(value)).toLocaleString("en-US")}`;

export const EMPLOYEE_LINE = "This is what comes out of an employee's pay. If you work for yourself, you pay the employer's part too.";
/** For a year other than 2026, where the app doesn't ask about employers. */
export const WAGE_LIMIT_LINE = "This doesn't apply the yearly limit on wages for Social Security tax, so for an employee it may be too high. If you work for yourself, you pay the employer's part too.";
/** SSA's limits before 2026: 2024 from ssa.gov/OACT/COLA/cbb.html, 2025 from 90 FR 49047. */
const EARLIER_LIMITS: Record<string, number> = { "2024": 168_600, "2025": 176_100 };

/** The limits before 2024 aren't stored, so the line on the limit always comes
 *  there. After 2026 the limit is at least 2026's (42 USC 430(b)). */
function wageLine({ wages }: Facts, period: string) {
  const year = period.slice(0, 4);
  return year < "2024" || Number(wages) > (EARLIER_LIMITS[year] ?? OASDI_LIMIT_2026) ? WAGE_LIMIT_LINE : EMPLOYEE_LINE;
}

/** What each calculation counts, once per answer. */
export function taxLines(outcomes: readonly Outcome[]): string[] {
  const lines = new Set<string>(), given = outcomes.filter(gave);
  for (const { result } of given) {
    const one = (result ?? {}) as Partial<ShapedResult> & { name?: string; value?: unknown };
    const has = (name: string) => (one.outputs ?? [one]).some((o) => o.name === name && typeof o.value === "number");
    const f: Facts = one.applied?.facts_applied ?? {};
    if (has("oasdi_wage_tax")) lines.add(wageLine(f, one.applied?.period ?? "2026"));
    if (has("ny_pit_pilot_main_income_tax") && f.ny_pit_pilot_state_taxable_income !== undefined) {
      const status = f.ny_pit_pilot_filing_status_joint_or_surviving_spouse ? "jointly or as a surviving spouse" : f.ny_pit_pilot_filing_status_head_of_household ? FILING[3] : "as single or married filing separately";
      const tax = Number((one.outputs ?? [one]).find((o) => o.name === "ny_pit_pilot_main_income_tax")!.value);
      lines.add(`${given.length > 1 ? `${dollars(tax)} is` : "This is"} for a New York taxable income of ${dollars(Number(f.ny_pit_pilot_state_taxable_income))}, filing ${status}.`);
    }
    const gainTax = (one.outputs ?? [one]).find((o) => o.name === "capital_gains_tax")?.value;
    if (typeof gainTax !== "number") continue;
    const calculation = given.length > 1 ? `The ${dollars(gainTax)} calculation` : "It";
    if (Number(f.short_term_capital_gains) > 0 && Number(f.long_term_capital_gains ?? 0) >= 0 && !GAINS.some((key) => Number(f[key]) > 0))
      lines.add("There's no separate tax on a gain from something you'd owned for a year or less. It's taxed like wages, as part of your taxable income.");
    const missing = [f.short_term_capital_gains === undefined && "no losses", f.qualified_dividend_income === undefined && "no dividends"].filter(Boolean).join(" and ");
    const other = [f.capital_gains_28_percent_rate_gain === undefined && "from collectibles", f.unrecaptured_section_1250_gain === undefined && "from depreciation on a building"].filter(Boolean).join(" or ");
    const assumptions = [missing, other && `nothing ${other}`].filter(Boolean).join(", and ");
    if (Number(f.long_term_capital_gains) > 0) lines.add(`${calculation} counts the ${dollars(Number(f.long_term_capital_gains))} as a gain on things you'd owned for more than a year${assumptions ? ", with " + assumptions : ""}.`);
    else if (Number(f.qualified_dividend_income) > 0 && GAINS.every((key) => key === "qualified_dividend_income" || f[key] === undefined))
      lines.add(`${calculation} counts no gains on things you'd owned for more than a year.`);
  }
  return [...lines];
}

/** The sentence that says what each federal tax of an answer is for, with the
 *  taxable income and the filing status as the calculation read them, or null.
 *  It gives the amount, unless one tax is all that the answer calculated. */
export function incomeLine(outcomes: readonly Outcome[]): string | null {
  let onlyOne = true;
  const amounts = new Map<string, Set<string>>();
  for (const outcome of outcomes.filter(gave)) {
    const { outputs, stated } = federal(outcome) ?? { outputs: [], stated: {} };
    // The tax at the ordinary rates and the one on gains.
    const first = (names: string[]) => names.map((name) => outputs.find((o) => o.name === name)?.value).find((value) => typeof value === "number");
    const taxes = [first(TAX_FIGURES), first(GAINS_TAXES)].filter((tax) => tax !== undefined);
    onlyOne &&= taxes.length > 0 && outputs.every((o) => TAXES.includes(o.name ?? ""));
    if (taxes.length === 0 || stated.taxable_income === undefined) continue;
    const basis = `for a taxable income of ${dollars(Number(stated.taxable_income))}, filing ${FILING[Math.round(Number(stated.filing_status ?? 0))] ?? FILING[0]}.`;
    amounts.set(basis, new Set([...(amounts.get(basis) ?? []), ...taxes.map(dollars)]));
  }
  if (amounts.size === 0) return null;
  if (onlyOne && amounts.size === 1 && !taxedGains(outcomes).some) return `This is ${[...amounts.keys()][0]}`;
  return [...amounts].map(([basis, taxes]) => {
    // A $0 beside another amount says nothing.
    const named = [...taxes].filter((tax) => tax !== "$0" || taxes.size === 1);
    return `${named.join(", ").replace(/, ([^ ]*)$/, " and $1")} ${named.length > 1 ? "are" : "is"} ${basis}`;
  }).join(" ");
}

/** Whether an answer's calculations have the tax on their stated gains with
 *  them: how many have a tax at the ordinary rates, and whether every one or
 *  only some have it. */
function taxedGains(outcomes: readonly Outcome[]): { taxes: number; every: boolean; some: boolean } {
  const calls = outcomes.flatMap((outcome) => federal(outcome) ?? []).filter(({ stated }) => stated.taxable_income !== undefined);
  const having = (...names: string[]) => calls.filter(({ outputs }) => outputs.some((o) => names.includes(o.name ?? "") && typeof o.value === "number"));
  const basis = ({ stated }: (typeof calls)[number]) => ["taxable_income", "filing_status", ...GAINS].map((name) => Number(stated[name] ?? 0)).join(" ");
  const taxes = having(...TAX_FIGURES);
  const onGains = (...names: string[]) => having(...names).filter(({ stated }) => GAINS.some((name) => Number(stated[name]) > 0));
  const gains = new Set(onGains("capital_gains_tax").map(basis));
  const every = taxes.every((tax) => gains.has(basis(tax)));
  return { taxes: taxes.length, every, some: !every && onGains(...GAINS_TAXES).length > 0 };
}

/** The line under an answer that has a federal tax on a stated taxable income,
 *  or null. It's the same whatever else a call stated. Only if the answer also
 *  gave the tax on the stated gains, for each of its taxes and from the same
 *  income, status and gains, is nothing said of gains. If it gave one for some of
 *  them, the line fits each of its amounts. */
export function creditsLine(outcomes: readonly Outcome[]): string | null {
  const { taxes, every, some } = taxedGains(outcomes);
  if (taxes === 0) return null;
  const figure = every
    ? "This is the tax before credits, and the alternative minimum tax isn't in it. "
    : some
    ? "These amounts are before credits, and the alternative minimum tax isn't in them. The tax at the lower rates on long-term capital gains and qualified dividends isn't in all of them. "
    : "This is the tax at the ordinary rates, before credits. The tax at the lower rates on long-term capital gains and qualified dividends isn't in it, and neither is the alternative minimum tax. " +
      "If your income includes such gains or dividends, your tax can be different. ";
  return (
    figure +
    `Credits for [children](${CHILD_CREDIT_PAGE}) and for people with [lower wages](${EARNED_INCOME_CREDIT_PAGE}) can reduce ${some ? "the tax" : "it"} or be paid out to you; Axiom can't calculate them yet. The IRS can tell you which ones you qualify for.`
  );
}
