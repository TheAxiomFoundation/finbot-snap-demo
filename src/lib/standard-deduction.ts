/**
 * The federal standard deduction, when somebody asks for it.
 *
 * No program gives it as a result. It depends on the filing status, and on who
 * is 65 or older or blind; with one of these left open, a single amount would
 * be a guess. So the app writes the amounts for every filing status together
 * with what comes on top of them, and shows none that the model states.
 *
 * The amounts are the IRS's, read from the rules into the catalogue. A question
 * about a later year gets the sentence of amount-years.ts instead.
 */
import type { ChatTurn } from "./snap-household";

const SOURCE = "us:policies/irs/rev-proc-2025-32/standard-deduction#";
/** The basic amounts by the filing status's code. */
export const DEDUCTIONS: Readonly<Record<string, string>> = {
  0: `${SOURCE}unmarried_individual_standard_deduction_amount`,
  1: `${SOURCE}joint_or_surviving_spouse_standard_deduction_amount`,
  2: `${SOURCE}married_filing_separately_standard_deduction_amount`,
  3: `${SOURCE}head_of_household_standard_deduction_amount`,
  4: `${SOURCE}joint_or_surviving_spouse_standard_deduction_amount`,
};
/** What somebody who is 65 or older, or blind, gets on top. */
const ADDED = `${SOURCE}additional_standard_deduction_amount`;
const ADDED_UNMARRIED = `${SOURCE}additional_standard_deduction_amount_unmarried_not_surviving_spouse`;
/** The legal ids that the generator reads. */
export const DEDUCTION_AMOUNTS: readonly string[] = [...Object.values(DEDUCTIONS), ADDED, ADDED_UNMARRIED];

type Amounts = Readonly<Record<string, { value: number; from: string }>>;

/** The whole answer. */
export function deductionAnswer(amounts: Amounts): string {
  const of = (id: string) => `$${amounts[id].value.toLocaleString("en-US")}`;
  return [
    `**The federal standard deduction for ${amounts[DEDUCTIONS[0]].from.slice(0, 4)}:**`,
    [
      `- Single: ${of(DEDUCTIONS[0])}`,
      `- Married filing separately: ${of(DEDUCTIONS[2])}`,
      `- Head of household: ${of(DEDUCTIONS[3])}`,
      `- Married filing jointly, or a qualifying surviving spouse: ${of(DEDUCTIONS[1])}`,
    ].join("\n"),
    "These amounts are without the additions for age and blindness. " +
      `Somebody who is 65 or older gets ${of(ADDED_UNMARRIED)} more, and somebody who is blind gets ${of(ADDED_UNMARRIED)} more as well. ` +
      `For somebody who is married or a surviving spouse, each addition is ${of(ADDED)}, and on a joint return both spouses can have them.`,
    "Somebody who can be claimed as a dependent, or who files separately while the spouse itemizes, may get less. " +
      "A State's income tax can have its own amounts. Source: IRS, Rev. Proc. 2025-32.",
  ].join("\n\n");
}

const NAMED = "(standard|std) deductions?|deduccion(es)? estandar(es)?";
const NAMES = new RegExp(`\\b(${NAMED})\\b`);
/** A question for it, within one sentence: "how much is the standard deduction
 *  for a couple?". Not one for the tax or the income after it. */
const ASKS = new RegExp(
  "\\b(how (much|high|big|large)|whats?|which|cuanto|cuanta|cual)\\b" +
  "((?!\\b(after|minus|less|with|without|take|taking|claim|claiming|tax|taxes|taxable|owe|refund|income|despues|menos|con|sin|impuestos?|ingresos?|reembolso)\\b)[^.?!]){0,60}" +
  `\\b(${NAMED})\\b`
);
/** The deduction itself as the question: "Standard deduction 2026?". */
const STARTS = new RegExp(`(^|[.?!] )\\W*((and|y|the|la|my|mi|federal|20\\d\\d) )*(${NAMED})\\b(?!\\W*(is|was|es|of \\$|de \\$))`);
/** Words that say that the income tax is meant, in a chat about SNAP. SNAP has
 *  a standard deduction of its own. */
const TAX = /\b(tax(es)?|irs|federal|filing|single|married|head of household|impuestos?|soltero|soltera|casad[oa]s?)\b/;
const TITLE = /The federal standard deduction for \d{4}:|La deducción estándar federal de \d{4}:/;

const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/['’]/g, "").replace(/\s+/g, " ");

/** Whether a text names the deduction. */
export const namesDeduction = (text: string): boolean => /\bdeduc(tions?|cion(es)?)\b/.test(plain(text));

/** What the visitor's last message has to do with it: "asks" for the amount,
 *  "names" the deduction or follows the app's answer on it, or null. */
export function deductionIn(turns: readonly ChatTurn[], aboutSnap = false): "asks" | "names" | null {
  const at = turns.findLastIndex((turn) => turn.role === "user");
  if (at < 0) return null;
  const last = plain(turns[at].text);
  if (aboutSnap && !TAX.test(last)) return null;
  if (ASKS.test(last) || STARTS.test(last)) return "asks";
  const before = turns.slice(0, at).findLast((turn) => turn.role === "assistant")?.text ?? "";
  return NAMES.test(last) || TITLE.test(before) ? "names" : null;
}
