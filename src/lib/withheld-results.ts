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
/** An answer's words for a tax of $0. */
const NO_TAX = /\$0(?![\d,]*[1-9]|\.\d*[1-9])|\b(?:0 dollars|zero)\b|\bnothing\b[^.?!]*\b(?:owed?|tax(?:es)?)\b|\b(?:owe|pay|tax(?:es)?)\b[^.?!]*\bnothing\b|\bno (?:[\w-]+ ){0,4}tax(?:es)?\b|(?:n['\u2019]t|\bnot) owe\b/i;

/** The line under an answer that shows a federal tax, or null. It's the same
 *  whatever the call stated, unless the answer's calculations also gave the tax
 *  on the stated gains: then nothing is said of gains. A $0 that misses the
 *  taxable income counts as shown when the answer names it. */
export function creditsLine(outcomes: readonly Outcome[], answer = ""): string | null {
  const taxes = outcomes.flatMap(({ toolName, args, result: value }) => {
    const { program } = (args ?? {}) as { program?: string };
    const result = (value ?? {}) as Partial<ShapedResult> & { name?: string; value?: unknown; error?: string };
    if (program === undefined || result.error || !WITHHELD_RESULTS[program] || !["compute", "lookup_value"].includes(toolName)) return [];
    const outputs: Array<{ name?: string; value?: unknown }> = result.outputs ?? [result];
    const stated = result.applied?.facts_applied ?? {};
    const tax = outputs.find((o) => TAX_FIGURES.includes(o.name ?? ""));
    return [{
      shown: tax !== undefined && (Object.hasOwn(stated, "taxable_income") || Number(tax.value) !== 0 || NO_TAX.test(answer)),
      gainsTaxed: outputs.some((o) => o.name === "capital_gains_tax" && typeof o.value === "number") && GAINS.some((name) => Number(stated[name]) > 0),
    }];
  });
  if (!taxes.some((tax) => tax.shown)) return null;
  const figure = taxes.some((tax) => tax.gainsTaxed)
    ? "This is the tax before credits, and the alternative minimum tax isn't in it. "
    : "This is the tax at the ordinary rates, before credits. The tax at the lower rates on long-term capital gains and qualified dividends isn't in it, and neither is the alternative minimum tax. " +
      "If your income includes such gains or dividends, your tax can be different. ";
  return (
    figure +
    `Credits for [children](${CHILD_CREDIT_PAGE}) and for people with [lower wages](${EARNED_INCOME_CREDIT_PAGE}) can reduce it or be paid out to you; Axiom can't calculate them yet. The IRS can tell you which ones you qualify for.`
  );
}
