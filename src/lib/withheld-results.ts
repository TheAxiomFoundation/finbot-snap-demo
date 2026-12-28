/**
 * Results inside a program that the chatbot doesn't give: the child tax credit
 * and the earned income credit, what they are made of, and every result that
 * holds one of them; and every result that takes the regular tax from an input
 * that nobody fills, the alternative minimum tax first.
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
import type { ShapedResult } from "./request-builder";
import lists from "./withheld-results.json";

interface Entry { headline: string; reasons: Record<string, { sections: string[]; carried_by: string[]; outputs: string[] }>; inputs: string[]; headline_inputs: string[] }
export const WITHHELD_RESULTS: Record<string, Entry> = lists;

/** The reply wherever one of the credits is asked for. */
export const CREDITS_REPLY =
  "Axiom can't calculate the child tax credit or the earned income credit yet: its rules for them aren't complete, so an amount could be wrong. The IRS can tell you whether you qualify and for how much.";
const CHILD_CREDIT_PAGE = "https://www.irs.gov/credits-deductions/individuals/child-tax-credit-and-credit-for-other-dependents";
const EARNED_INCOME_CREDIT_PAGE = "https://www.irs.gov/credits-deductions/individuals/earned-income-tax-credit-eitc";
/** The same in an answer, with the IRS's own pages. */
export const CREDITS_ANSWER = `${CREDITS_REPLY} See its pages on the [child tax credit](${CHILD_CREDIT_PAGE}) and the [earned income credit](${EARNED_INCOME_CREDIT_PAGE}).`;

export const MINIMUM_TAX_REPLY = "Axiom can't calculate the alternative minimum tax yet. The IRS can tell you whether you owe it.";

/** The names of the credits, in a line of an answer. Other words for them ("tax
 *  credit for my kids") can mean another credit. */
const CREDITS = /\b((additional )?child tax credits?|a?ctc|earned[- ]income (tax )?credits?|eitc|eic)\b/i;

/** For each reason in the list: what the tools say, what the app writes into an
 *  answer, and the words that name it. */
export const REASONS: Record<string, { reply: string; answer: string; words: RegExp }> = {
  credits: { reply: CREDITS_REPLY, answer: CREDITS_ANSWER, words: CREDITS },
  minimum_tax: { reply: MINIMUM_TAX_REPLY, answer: MINIMUM_TAX_REPLY, words: /\balternative minimum tax\b/i },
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

/** An earlier call's result as the tools would give it now. */
export function withoutWithheldResult(program: CatalogProgram, result: unknown): unknown {
  const held = (result ?? {}) as Partial<ShapedResult> & { name?: string };
  const outputs = Array.isArray(held.outputs) ? held.outputs : null;
  const reason = [held.name, ...(outputs ?? []).map((o) => o?.name)].flatMap((name) => (name ? [withheldFor(program.slug, name) ?? []].flat() : []))[0];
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
/** Every figure that is a tax, the whole one first. */
const TAXES = [...TAX_FIGURES, "capital_gains_tax", "main_capital_gains_tax", "unrecaptured_section_1250_gain_tax", "capital_gains_28_percent_rate_gain_tax"];
/** The filing statuses by the number that the rules read. Any other number has
 *  the rates for a single person there, and so does a status that nobody stated. */
const FILING = ["as single", "jointly", "separately", "as head of household", "as a surviving spouse"];
/** An answer's words for a tax of $0. */
const NO_TAX = /\$0(?![\d,]*[1-9]|\.\d*[1-9])|\b(?:0 dollars|zero)\b|\bnothing\b[^.?!]*\b(?:owed?|tax(?:es)?)\b|\b(?:owe|pay|tax(?:es)?)\b[^.?!]*\bnothing\b|\bno (?:[\w-]+ ){0,4}tax(?:es)?\b|(?:n['\u2019]t|\bnot) owe\b/i;

/** A call for the federal tax: what it gave, and what it stated. */
function federal({ toolName, args, result: value }: Outcome): { outputs: Array<{ name?: string; value?: unknown }>; stated: Record<string, unknown> } | null {
  const { program } = (args ?? {}) as { program?: string };
  const result = (value ?? {}) as Partial<ShapedResult> & { name?: string; value?: unknown; error?: string };
  if (program === undefined || result.error || !WITHHELD_RESULTS[program] || !["compute", "lookup_value"].includes(toolName)) return null;
  return { outputs: result.outputs ?? [result], stated: result.applied?.facts_applied ?? {} };
}

const dollars = (value: number) => `${value < 0 ? "-" : ""}$${Math.abs(Math.round(value)).toLocaleString("en-US")}`;

/** The tax that a call gave, and the taxable income and filing status that it's
 *  for, as the calculation read them; null without a tax. */
export function federalTax(outcome: Outcome): { tax: number; basis: string; alone: boolean } | null {
  const { outputs, stated } = federal(outcome) ?? { outputs: [], stated: {} };
  const tax = TAXES.map((name) => outputs.find((o) => o.name === name)?.value).find((value) => typeof value === "number");
  if (tax === undefined || !Object.hasOwn(stated, "taxable_income")) return null;
  return {
    tax,
    basis: `for a taxable income of ${dollars(Number(stated.taxable_income))}, filing ${FILING[Math.round(Number(stated.filing_status ?? 0))] ?? FILING[0]}.`,
    alone: outputs.every((o) => TAXES.includes(o.name ?? "")),
  };
}

/** Whether an answer names this tax, to the dollar or to the cent. */
function isNamed(answer: string, tax: number): boolean {
  if (Math.round(tax) === 0) return NO_TAX.test(answer);
  const text = answer.replace(/(\d),(?=\d{3}(?!\d))/g, "$1");
  return [Math.round(tax), Math.floor(tax)].some((whole) => new RegExp(`(?<![\\d.,])${whole}(?!\\d)`).test(text));
}

/** The sentence that says what each federal tax of an answer is for, or null.
 *  It stands for the taxes that the answer names. Where it names none, it may
 *  have put one in other words: a tax that was calculated by itself has it then. */
export function incomeLine(outcomes: readonly Outcome[], answer: string): string | null {
  const taxes = outcomes.flatMap((outcome) => federalTax(outcome) ?? []);
  const named = taxes.filter(({ tax }) => isNamed(answer, tax));
  const shown = named.length > 0 ? named : taxes.filter(({ alone }) => alone);
  const bases = [...new Set(shown.map(({ basis }) => basis))];
  if (bases.length < 2) return bases.length === 0 ? null : `This is ${bases[0]}`;
  return bases.map((basis) => {
    const amounts = [...new Set(shown.flatMap((one) => (one.basis === basis ? [dollars(one.tax)] : [])))];
    return `${amounts.join(" and ")} ${amounts.length > 1 ? "are" : "is"} ${basis}`;
  }).join(" ");
}

/** The line under an answer that has a federal tax, or null. It's the same
 *  whatever the call stated, unless the answer's calculations also gave the tax
 *  on the stated gains: then nothing is said of gains. */
export function creditsLine(outcomes: readonly Outcome[]): string | null {
  const taxes = outcomes.flatMap((outcome) => federal(outcome) ?? []);
  if (!taxes.some(({ outputs }) => outputs.some((o) => TAX_FIGURES.includes(o.name ?? "") && typeof o.value === "number"))) return null;
  const gainsTaxed = taxes.some(({ outputs, stated }) => outputs.some((o) => o.name === "capital_gains_tax" && typeof o.value === "number") && GAINS.some((name) => Number(stated[name]) > 0));
  const figure = gainsTaxed
    ? "This is the tax before credits, and the alternative minimum tax isn't in it. "
    : "This is the tax at the ordinary rates, before credits. The tax at the lower rates on long-term capital gains and qualified dividends isn't in it, and neither is the alternative minimum tax. " +
      "If your income includes such gains or dividends, your tax can be different. ";
  return (
    figure +
    `Credits for [children](${CHILD_CREDIT_PAGE}) and for people with [lower wages](${EARNED_INCOME_CREDIT_PAGE}) can reduce it or be paid out to you; Axiom can't calculate them yet. The IRS can tell you which ones you qualify for.`
  );
}
