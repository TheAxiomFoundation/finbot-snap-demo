/**
 * Results inside a program that the chatbot doesn't give: the child tax credit
 * and the earned income credit, what they are made of, and every result that
 * holds one of them.
 *
 * withheld-results.json has their names, read from the compiled rules by
 * scripts/withheld-results.ts. The calculation stays as it is. The tools take
 * these results out of what it returns, and refuse them when one is asked for;
 * the program list, the program pages, the pre-fetch and the system prompt show
 * the program without them.
 *
 * To bring them back, delete the program's entry in the list and its label in
 * request-builder.ts, and name its headline in catalog-overlay.ts.
 */
import type { CatalogProgram } from "./catalog";
import type { ShapedOutput, ShapedResult } from "./request-builder";
import lists from "./withheld-results.json";

interface Entry { headline: string; sections: string[]; carried_by: string[]; outputs: string[]; inputs: string[]; headline_inputs: string[] }
export const WITHHELD_RESULTS: Record<string, Entry> = lists;

/** The reply wherever one of the credits is asked for. */
export const CREDITS_REPLY =
  "Axiom can't calculate the child tax credit or the earned income credit yet: its rules for them aren't complete, so an amount could be wrong. The IRS can tell you whether you qualify and for how much.";
const CHILD_CREDIT_PAGE = "https://www.irs.gov/credits-deductions/individuals/child-tax-credit-and-credit-for-other-dependents";
const EARNED_INCOME_CREDIT_PAGE = "https://www.irs.gov/credits-deductions/individuals/earned-income-tax-credit-eitc";
/** The same in an answer, with the IRS's own pages. */
export const CREDITS_ANSWER = `${CREDITS_REPLY} See its pages on the [child tax credit](${CHILD_CREDIT_PAGE}) and the [earned income credit](${EARNED_INCOME_CREDIT_PAGE}).`;

/** A question or a line that names one of the credits. */
export const CREDITS = /\b(eitc|ctc|earned[- ]income (tax )?credits?|child(ren)?('s)? (tax )?credits?|credits? for (my |the )?(children|kids|(other )?dependents))\b/i;

export const hasWithheldResults = (slug: string): boolean => Object.hasOwn(WITHHELD_RESULTS, slug);
export const isWithheld = (slug: string, name: string): boolean => WITHHELD_RESULTS[slug]?.outputs.includes(name) ?? false;

/** What a tool returns in place of a withheld result. */
export const withheldReply = (program: string) => ({
  error: CREDITS_REPLY,
  kind: "result_withheld" as const,
  program,
  hint: "The app puts the sentences in `error` into the answer. Give no amount, limit or eligibility opinion for either credit from memory or a legal text, and don't try another tool to get one.",
});

/** The program without its withheld results and the inputs that only they read. */
export function shownProgram(program: CatalogProgram): CatalogProgram {
  const entry = WITHHELD_RESULTS[program.slug];
  if (!entry) return program;
  const outputs = without(entry.outputs);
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

/** The rules on the alternative minimum tax give $0 until the questions behind
 *  them are answered. Such a $0 says nothing about the tax. */
const MINIMUM_TAX_GATE = "section_55_verified_domain_is_satisfied";
export const MINIMUM_TAX_REASON = "Axiom can't calculate the alternative minimum tax yet.";
const unanswered = (o: ShapedOutput) => o.value === 0 && o.zero_because?.some((gate) => gate.name === MINIMUM_TAX_GATE) === true;

/** A calculation without the withheld results, and without a $0 that only says
 *  that nobody was asked. `unanswered` names the latter. */
export function withoutWithheld(program: CatalogProgram, result: ShapedResult): { result: ShapedResult; unanswered: string[] } {
  const entry = WITHHELD_RESULTS[program.slug];
  if (!entry) return { result, unanswered: [] };
  const missing = result.outputs.filter(unanswered).map((o) => o.name);
  const kept = without([...entry.outputs, ...missing]);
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
    unanswered: missing,
    result: {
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
    },
  };
}

const zeroWarning = (headline: string) => `WARNING: ${headline} is $0, but income-like slot(s) `;

/** The note, or none when it's about a withheld result. The warning on a $0
 *  headline stays only for income that the headline reads and nobody stated. */
function shownNote(note: string, income: string[], { headline, outputs, inputs, headline_inputs }: Entry): string[] {
  const start = zeroWarning(headline);
  if (note.startsWith(start)) {
    const unstated = income.filter((name) => headline_inputs.includes(name));
    if (unstated.length === 0) return [];
    return [`${start}${unstated.join(", ")}${note.slice(note.indexOf(" stayed at their 0 defaults")).replace(" (e.g. credits computed from earned income or AGI)", "")}`];
  }
  return [...outputs, ...inputs].some((name) => new RegExp(`\\b${name}\\b`).test(note)) ? [] : [note];
}

/** The line under every federal tax result, or null. Not under a $0 that only
 *  says that the income is missing. */
export function creditsLine(outcome: { toolName: string; args: unknown; result: unknown }): string | null {
  const { program } = (outcome.args ?? {}) as { program?: string };
  const result = (outcome.result ?? {}) as Partial<ShapedResult> & { name?: string; error?: string };
  const entry = program === undefined ? undefined : WITHHELD_RESULTS[program];
  if (!entry || result.error) return null;
  if (outcome.toolName !== "compute" && !(outcome.toolName === "lookup_value" && result.name === entry.headline)) return null;
  if (result.applied?.notes?.some((note) => note.startsWith(zeroWarning(entry.headline)))) return null;
  const stated = result.applied?.facts_applied ?? {};
  const gains = ["long_term_capital_gains", "qualified_dividend_income"].some((name) => Number(stated[name]) > 0);
  return (
    `This is the tax before credits, and without ${gains ? "the tax on long-term capital gains and qualified dividends or " : ""}the alternative minimum tax. ` +
    `Credits for [children](${CHILD_CREDIT_PAGE}) and for people with [lower wages](${EARNED_INCOME_CREDIT_PAGE}) can reduce it or be paid out to you; Axiom can't calculate them yet. The IRS can tell you which ones you qualify for.`
  );
}
