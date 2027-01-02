/**
 * What stays of an answer beside a SNAP amount that a tool refused in it
 * (paused-answer.ts).
 *
 * The refusal holds for that household's benefit in the whole answer. So a
 * result that another call gave for the same household, with less said about
 * it, goes with it. A table value that was asked for stays, and so does a figure
 * that the tools gave for the very same facts; they don't bring the benefit
 * back, so the app writes them itself. Results for another household, another
 * State or another program stand, and of the text beside them the sentences go
 * that hold an amount from nowhere.
 */
import { getProgram } from "./catalog";
import { numbersInResults } from "./grounding";
import type { ToolOutcome } from "./paused-answer";
import { labelFor } from "./request-builder";
import { THE_BENEFIT } from "./snap-cases";
import { isTableValue, memberFacts, type Household } from "./snap-household";
import { isAllotment } from "./snap-members";

type Call = Household & { program?: string; period?: string };
const fields = (value: unknown) => (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
const callOf = ({ args }: ToolOutcome) => fields(args) as Call;

/** A zero, a "no" and an empty text say no more of a household than nothing does. */
const said = (value: unknown) => value !== undefined && value !== null && value !== false && String(value).trim() !== "" && Number(value) !== 0;

/** Whether a call says of its household only what another one says too: the same household, as far as the calls go. */
export function saysNoMore(one: ToolOutcome, than: ToolOutcome): boolean {
  const [call, other] = [callOf(one), callOf(than)];
  if (call.program !== other.program || (call.period && other.period && call.period !== other.period) || !(other.facts || other.members)) return false;
  const [own, all] = [memberFacts(call), memberFacts(other)];
  if (call.members?.length && own.length !== all.length) return false;
  return own.every((facts, i) => Object.entries(facts).every(([name, value]) => !said(value) || (call.members?.length ? [all[i]] : all).some((theirs) => String(theirs[name]) === String(value))));
}

/** Whether a call looked up a figure that stays beside a refusal for its program: a table value, or for the very facts of a
 *  refused call a figure that isn't the benefit. */
export function isFigure(one: ToolOutcome, refused: readonly ToolOutcome[]): boolean {
  const { name, value } = fields(one.result);
  const program = getProgram(String(callOf(one).program));
  if (one.toolName !== "lookup_value" || typeof name !== "string" || typeof value !== "number" || !program) return false;
  return isTableValue(program, name) || (!THE_BENEFIT.test(name) && !isAllotment(program, name) && refused.some((other) => saysNoMore(one, other) && saysNoMore(other, one)));
}

/** What the household has, which no month brings again. */
const STOCK = /asset|resource|equity|value|funds|lump_sum/;

/** The app's own line for each such figure, unless the text holds it or its amount already. Dollars and the month or
 *  the year come from the result's own unit and period: a count stays a count. */
export function figureLines(figures: readonly ToolOutcome[], text: string): string[] {
  const there = amountsIn(text);
  return [...new Set(figures.flatMap((one) => {
    const { name, value } = fields(one.result) as { name: string; value: number };
    const { program, facts, members } = callOf(one);
    const { unit, period } = getProgram(String(program))?.outputs.find((output) => output.name === name) ?? {};
    const money = unit === "USD";
    if (money && there.includes(value)) return [];
    const size = Number(facts?.household_size ?? members?.length ?? 0);
    const label = labelFor(name).replace(/\bsnap\b/gi, "SNAP");
    const every = !money || STOCK.test(name) ? "" : period === "Month" ? " a month" : period === "Year" ? " a year" : "";
    const line = `${label}${size >= 1 && !/person|household/.test(label) ? ` for ${size} ${size === 1 ? "person" : "people"}` : ""}: ${money ? "$" : ""}${value.toLocaleString("en-US")}${every}.`;
    return text.includes(line) ? [] : [line];
  }))];
}

const AMOUNT = /\$\s?(\d[\d,]*(?:\.\d+)?)|\b(\d[\d,]*(?:\.\d+)?)\s?(?:dollars|usd|bucks)\b/gi;
const number = (found: string) => Number(found.replaceAll(",", ""));
/** Each amount of a text, with the words since the one before it and up to the next. */
const placedAmounts = (text: string) => {
  const found = [...text.matchAll(AMOUNT)];
  const end = (i: number) => found[i].index! + found[i][0].length;
  return found.map((one, i) => ({ amount: number(one[1] ?? one[2]), before: text.slice(i > 0 ? end(i - 1) : 0, one.index), after: text.slice(end(i), found[i + 1]?.index) }));
};
const amountsIn = (text: string) => placedAmounts(text).map(({ amount }) => amount);
/** The amounts of money that the visitor and the app's replies have named. A small number without a sign of money can be an age. */
const moneyIn = (text: string) => [
  ...amountsIn(text),
  ...[...text.matchAll(/\b(\d[\d,]*(?:\.\d+)?)\b( ?(?:a|per|each|every) (?:month|week|year))?/g)].filter(([, digits, often]) => often || number(digits) > 120).map(([, digits]) => number(digits)),
];

const SNAP_WORDS = /\b(snap|calfresh|food stamps?|allotments?)\b/i;
const ON_BENEFIT = /\b(benefits?|gets?|receives?|qualify|qualifies)\b|('d|'ll|\b(would|will|can|could|may|might)) be\b/i;
/** Words that make an amount an income, a cost or a deduction: "with $600 of income you'd get $180". */
const INTRODUCED = /\b(with|if|on|at|after|from|earn\w*|mak(e|es|ing)|income|wages?|rent|pays?|paying|costs?|bills?|expenses|savings|deductions?|allowances?)\b[^.,;]{0,20}$/i;
const NAMED_AFTER = /^[^.,;]{0,12}\b(income|rent|earnings|wages?|pay|costs?|bills?|expenses|savings)\b/i;

/** The text without the sentences that hold an amount from nowhere. An amount stays that is the benefit of a result that
 *  stands, another program's result or a table value, and so does one of a standing result or of the chat that the
 *  sentence calls an income, a cost or a deduction. A sentence on the benefit needs the benefit of a result that stands:
 *  an age or another number of the chat is none. Beside another program's result only the sentences about SNAP are
 *  looked at. */
export function withoutRefusedAmounts(text: string, { standing, figures, words }: { standing: readonly ToolOutcome[]; figures: readonly ToolOutcome[]; words: string }): string {
  const given = numbersInResults([...standing.map(({ result }) => result), ...moneyIn(words)]);
  const tables = numbersInResults(figures.map(({ result }) => result));
  const isSnap = (one: ToolOutcome) => getProgram(String(callOf(one).program))?.program_id === "snap";
  const another = standing.some((one) => !isSnap(one));
  const benefits = numbersInResults(standing.filter(isSnap).flatMap((one) => {
    const { name, value, outputs, taken_as_given } = fields(one.result);
    const program = getProgram(String(callOf(one).program))!;
    const own = [{ name, value }, ...(Array.isArray(outputs) ? outputs.map(fields) : [])].filter((output) => THE_BENEFIT.test(String(output.name)) || isAllotment(program, String(output.name)));
    // The line under a benefit calls it by its amount alone, and another figure by its name.
    const { result } = fields(taken_as_given);
    return [...own.map((output) => output.value), ...(String(result).startsWith("$") ? amountsIn(String(result)) : [])];
  }));
  const others = numbersInResults(standing.filter((one) => !isSnap(one)).map(({ result }) => result));
  const goes = (sentence: string) => {
    const words = sentence.replaceAll("\u2019", "'");
    const amounts = placedAmounts(words).map((one) => ({ ...one, amount: Math.round(one.amount) }));
    const onSnap = SNAP_WORDS.test(words);
    const onBenefit = onSnap || ON_BENEFIT.test(words);
    if (amounts.length === 0 || (another && !onBenefit)) return false;
    const stands = (amount: number) => benefits.has(amount) || (!onSnap && others.has(amount));
    const named = ({ amount, before, after }: (typeof amounts)[number]) => others.has(amount) || (!onBenefit && tables.has(amount)) || (given.has(amount) && (INTRODUCED.test(before) || NAMED_AFTER.test(after)));
    return (onBenefit && !amounts.some(({ amount }) => stands(amount))) || amounts.some((one) => !stands(one.amount) && !named(one));
  };
  return text.split("\n").flatMap((line) => {
    const sentences = line.split(/(?<=[.!?]["*)]*)\s+/);
    const kept = sentences.filter((sentence) => !goes(sentence));
    return kept.length === sentences.length ? [line] : kept.length > 0 ? [kept.join(" ")] : [];
  }).join("\n");
}
