/**
 * Results inside a program that the chatbot doesn't give: the child tax credit
 * and the earned income credit, what they are made of, and every result that
 * holds one of them; every result that takes the regular tax from an input that
 * nobody fills, the alternative minimum tax first, and the other parts of that
 * tax; the income that is left out of the federal tax; the deduction for
 * seniors; the property tax that seniors in Illinois can defer; and single rules
 * of Colorado's SNAP that no benefit rests on.
 *
 * withheld-results.json has their names, read from the compiled rules by
 * scripts/withheld-results.ts. The calculation stays as it is. The tools take
 * these results out of what it returns, and refuse them when one is asked for;
 * the program list, the program pages, the pre-fetch and the system prompt show
 * the program without them.
 *
 * To bring one group back, delete its reason in the list; for all of them,
 * delete the program's entry and its label in
 * request-builder.ts, and name its headline in catalog-overlay.ts. A program
 * whose own main result is withheld has no headline here: the tools refuse that
 * one, and give its other results. With Illinois's amount, bring back the note
 * on the income limit in catalog-overlay.ts.
 */
import type { CatalogProgram } from "./catalog";
import type { ShapedResult } from "./request-builder";
import lists from "./withheld-results.json";

interface Entry { headline?: string; reasons: Record<string, { sections: string[]; results?: string[]; carried_by: string[]; outputs: string[] }>; inputs: string[]; headline_inputs: string[] }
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
const DEFERRAL =
  "Axiom can't calculate yet how much property tax you can defer in Illinois: that also depends on the money in a State fund. Your county collector can tell you how much you can defer.";

/** The names of the credits, in a line of an answer. Other words for them ("tax
 *  credit for my kids") can mean another credit. */
const CREDITS = /\b((additional )?child tax credits?|a?ctc|earned[- ]income (tax )?credits?|eitc|eic)\b/i;

/** For each of the first two reasons in the list: what the tools say, what the
 *  app writes into an answer, and the words that name it. */
export const REASONS: Record<string, { reply: string; answer: string; words: RegExp }> = {
  credits: { reply: CREDITS_REPLY, answer: CREDITS_ANSWER, words: CREDITS },
  minimum_tax: { reply: MINIMUM_TAX_REPLY, answer: MINIMUM_TAX_REPLY, words: /\balternative minimum tax\b/i },
};

const inColorado = (what: string) => `Axiom can't say yet ${what}: its rule for it isn't complete. The county's human services office can tell you.`;
/** Single rules of a program, which somebody has to ask for by name. Their replies come
 *  only then, and not with the program in the list or on its page. */
export const SINGLE_RULES: Record<string, string> = {
  foster_children_and_boarders: inColorado("how a foster child or a boarder's payment counts for SNAP in Colorado"),
  notice_to_uscis: inColorado("when a Colorado SNAP office has to inform USCIS"),
  strike_income: inColorado("which income counts for SNAP in Colorado when a member is on strike"),
  gave_up_work: inColorado("whether somebody in Colorado can't get SNAP after quitting a job or cutting hours"),
  day_treatment: inColorado("whether a member in day treatment counts in a SNAP household in Colorado"),
  treatment_center: inColorado("what follows in Colorado when a treatment center misuses SNAP benefits"),
  shelter_residents: inColorado("who can get SNAP while living in a shelter for battered women in Colorado"),
};

/** For each of the others: the reply, in the tools and at the end of an answer.
 *  No line of an answer is taken out for them. */
export const SHORT_REPLIES: Record<string, string> = {
  minimum_tax_parts: MINIMUM_TAX_REPLY,
  senior: SENIOR,
  abroad: ABROAD,
  military: MILITARY,
  property_tax_deferral: DEFERRAL,
  ...SINGLE_RULES,
};
const replyFor = (reason: string): string => REASONS[reason]?.reply ?? SHORT_REPLIES[reason];

/** The replies that stand with the program in the list and on its page. */
export const withheldReplies = (slug: string): string[] => [...new Set(Object.keys(WITHHELD_RESULTS[slug]?.reasons ?? {}).filter((reason) => !SINGLE_RULES[reason]).map(replyFor))];

/** The reason why a result is withheld, or null. */
export const withheldFor = (slug: string, name: string): string | null =>
  Object.entries(WITHHELD_RESULTS[slug]?.reasons ?? {}).find(([, { outputs }]) => outputs.includes(name))?.[0] ?? null;

/** What a tool returns in place of a withheld result. */
export const withheldReply = (program: string, reason: string) => ({
  error: replyFor(reason),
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
    description: certified_outputs.length > 0
      ? program.description.replace(/Outputs: [^.]*\./, `Outputs: ${certified_outputs.join(", ")}.`)
      : program.description.replace(/Outputs: [^.]*\. /, ""),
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

/** What stands in an earlier result in place of a value that is withheld for one
 *  of the SHORT_REPLIES: the chat still says it, and the assistant is told so. */
export const NO_LONGER_GIVEN = "No longer given. Don't repeat this amount or verdict.";

/** A calculation with these results only, and with their sources. `marked` are those that leave a line in their place. */
function keepResults(result: ShapedResult, kept: (name: string) => boolean, marked: (name: string) => boolean = () => false): ShapedResult {
  const shown = <T extends { name: string }>(all: T[]): T[] => all.flatMap((one) => (kept(one.name) ? [one] : marked(one.name) ? [{ name: one.name, value: NO_LONGER_GIVEN } as unknown as T] : []));
  const outputs = shown(result.outputs);
  const checks = (result.member_checks ?? []).map((m) => (m.checks ? { ...m, checks: shown(m.checks) } : m));
  const member_checks = checks.filter((m) => ((m.same_as ? checks[m.same_as - 1] : m)?.checks ?? []).length > 0);
  const { unstated_ages, ...applied } = result.applied;
  const ages = unstated_ages
    ?.map((age) => ({ ...age, results: age.results.map((r) => ({ ...r, outputs: Object.fromEntries(Object.entries(r.outputs).filter(([name]) => kept(name))) })) }))
    .filter(({ results }) => new Set(results.map((r) => JSON.stringify(r.outputs))).size > 1);
  const incomplete = outputs.filter((o) => o.acknowledged_incomplete).map((o) => o.name);
  const base = (id: string | null | undefined) => id?.split("#")[0];
  const sources = new Set(outputs.map((o) => base(o.legal_id)));
  const gone = new Set(result.outputs.filter((o) => !kept(o.name)).map((o) => base(o.legal_id)));
  return {
    ...result,
    outputs,
    member_checks: member_checks.length > 0 ? member_checks : undefined,
    applied: { ...applied, ...(ages?.length && { unstated_ages: ages }) },
    citations: result.citations.filter(({ id }) => sources.has(id) || !gone.has(id)),
    incomplete_note: incomplete.length > 0 ? `Flagged in the program spec as not fully encoded: ${incomplete.join(", ")}.` : null,
    provenance: Object.fromEntries(Object.entries(result.provenance).filter(([name]) => kept(name))),
  };
}

/** A calculation without the figures that an answer leaves out (snap-needs.ts), and without an allowance among them that the
 *  rules added to a cost. */
export function withoutFigures(result: ShapedResult, left_out: ReadonlySet<string>): ShapedResult {
  const { applied, ...rest } = keepResults(result, (name) => !left_out.has(name));
  const { added_allowances, notes, ...others } = applied;
  const added = added_allowances?.filter((slot) => !slot.added.some(({ rule }) => left_out.has(rule)));
  return {
    ...rest,
    applied: {
      ...others,
      ...(added?.length && { added_allowances: added }),
      notes: notes.filter((note) => !note.startsWith("WARNING: the rules added ") || ![...left_out].some((name) => note.includes(` ${name}=`))),
    },
  };
}

/** A calculation without the withheld results. In an earlier one that line stands
 *  in place of those with a short reply. */
export function withoutWithheld(program: CatalogProgram, result: ShapedResult, earlier = false): ShapedResult {
  const entry = WITHHELD_RESULTS[program.slug];
  if (!entry) return result;
  const input = without(entry.inputs);
  const rest = keepResults(result, shownIn(entry), (name) => earlier && !inReasons(program.slug, name));
  const { assumed_facts, defaulted_income_slots, overlay_defaults_in_effect, ...applied } = rest.applied;
  const assumed = assumed_facts?.filter((fact) => input(fact.slot));
  const income = defaulted_income_slots?.filter(input);
  return {
    ...rest,
    applied: {
      ...applied,
      ...(assumed?.length && { assumed_facts: assumed }),
      ...(income?.length && { defaulted_income_slots: income }),
      ...(overlay_defaults_in_effect && { overlay_defaults_in_effect: Object.fromEntries(Object.entries(overlay_defaults_in_effect).filter(([name]) => input(name))) }),
      notes: applied.notes.flatMap((note) => shownNote(note, income ?? [], entry)),
    },
  };
}

/** Whether a result is a credit or the alternative minimum tax (REASONS). */
const inReasons = (slug: string, name: string | undefined) => Boolean(name && REASONS[withheldFor(slug, name) ?? ""]);

/** Whether an earlier call gave a credit or the alternative minimum tax. */
export function gaveCredit(slug: string, result: unknown): boolean {
  const { name, outputs } = (result ?? {}) as Partial<ShapedResult> & { name?: string };
  return [name, ...(Array.isArray(outputs) ? outputs.map((o) => o?.name) : [])].some((one) => inReasons(slug, one));
}

/** An earlier call's result without the values that the tools no longer give:
 *  its results, and what the call found about each person, whether or not a
 *  withheld result was asked for. What it says besides stays. */
export function withoutWithheldResult(program: CatalogProgram, result: unknown): unknown {
  const entry = WITHHELD_RESULTS[program.slug];
  if (!entry || result === null || typeof result !== "object") return result;
  const held = result as Partial<ShapedResult> & { name?: string };
  const reason = held.name ? withheldFor(program.slug, held.name) : null;
  // With the line it's still a result, so that the words beside it stay (withoutPausedResults).
  if (reason) return REASONS[reason] ? withheldReply(program.slug, reason) : { program: program.slug, name: held.name, value: NO_LONGER_GIVEN };
  const outputs = Array.isArray(held.outputs) ? held.outputs.filter(Boolean) : [];
  const now = withoutWithheld(program, { citations: [], provenance: {}, ...held, outputs, applied: { notes: [], ...held.applied } } as unknown as ShapedResult, true);
  // A value that was looked up has no list of results: only what comes with it changes.
  const cleaned = Array.isArray(held.outputs) ? { ...now, primary_output: entry.headline ?? held.primary_output } : { applied: now.applied, member_checks: now.member_checks };
  return { ...held, ...Object.fromEntries(Object.entries(cleaned).filter(([key]) => key in held)) };
}

const zeroWarning = (headline: string) => `WARNING: ${headline} is $0, but income-like slot(s) `;

/** The note, or none when it's about a withheld result. The warning on a $0
 *  headline stays only for income that the headline reads and nobody stated. */
function shownNote(note: string, income: string[], entry: Entry): string[] {
  const { headline, inputs, headline_inputs } = entry;
  const start = headline && zeroWarning(headline);
  if (start && note.startsWith(start)) {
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
const GAINS_TAXES = ["capital_gains_tax", "main_capital_gains_tax", "unrecaptured_section_1250_gain_tax", "capital_gains_28_percent_rate_gain_tax"];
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
  if (program !== "us-fiit" || !gave(outcome)) return null;
  return { outputs: result.outputs ?? [result], stated: result.applied?.facts_applied ?? {} };
}

const dollars = (value: number) => `${value < 0 ? "-" : ""}$${Math.abs(Math.round(value)).toLocaleString("en-US")}`;

/** The sentence that says what each federal tax of an answer is for, with the
 *  taxable income and the filing status as the calculation read them, or null.
 *  It gives the amount, unless one tax is all that the answer calculated and no
 *  tool was asked for another result (`another`). */
export function incomeLine(outcomes: readonly Outcome[], another = false): string | null {
  let onlyOne = !another;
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
