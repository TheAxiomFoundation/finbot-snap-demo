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
import { memberFacts, SNAP_TABLE_VALUES, type Household } from "./snap-household";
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
  return SNAP_TABLE_VALUES.has(name) || (!THE_BENEFIT.test(name) && !isAllotment(program, name) && refused.some((other) => saysNoMore(one, other) && saysNoMore(other, one)));
}

/** The app's own line for each such figure that a text doesn't hold. */
export function figureLines(figures: readonly ToolOutcome[], text: string): string[] {
  const there = amountsIn(text);
  return [...new Set(figures.flatMap((one) => {
    const { name, value } = fields(one.result) as { name: string; value: number };
    if (there.includes(value)) return [];
    const { facts, members } = callOf(one);
    const size = Number(facts?.household_size ?? members?.length ?? 0);
    const label = labelFor(name).replace(/\bsnap\b/gi, "SNAP");
    return [`${label}${size >= 1 && !/person|household/.test(label) ? ` for ${size} ${size === 1 ? "person" : "people"}` : ""}: $${value.toLocaleString("en-US")} a month.`];
  }))];
}

const amountsIn = (text: string) =>
  [...text.matchAll(/\$\s?(\d[\d,]*(?:\.\d+)?)|\b(\d[\d,]*(?:\.\d+)?)\s?(?:dollars|usd|bucks)\b/gi)].map((found) => Number((found[1] ?? found[2]).replaceAll(",", "")));
const ON_SNAP = /\b(snap|calfresh|food stamps?|benefits?|allotments?)\b|\b(you|they|we|he|she|it|household|family)('d| would|'ll| will| can| could| may| might)? (get|gets|receive|receives|qualify|be)\b/i;

/** The text without the sentences that hold an amount which no standing result and nobody's word gives. A sentence about
 *  SNAP needs it from a standing result or the visitor, and not from a table. Beside another program's result only the
 *  sentences about SNAP are looked at. */
export function withoutRefusedAmounts(text: string, { standing, figures, words }: { standing: readonly ToolOutcome[]; figures: readonly ToolOutcome[]; words: string }): string {
  const given = numbersInResults([...standing.flatMap(({ result }) => [result, amountsIn(String(fields(fields(result).taken_as_given).result ?? ""))]), ...[...words.matchAll(/\d[\d,]*(?:\.\d+)?/g)].map(([found]) => Number(found.replaceAll(",", "")))]);
  const tables = numbersInResults(figures.map(({ result }) => result));
  const another = standing.some((one) => getProgram(String(callOf(one).program))?.program_id !== "snap");
  const goes = (sentence: string) => {
    const onSnap = ON_SNAP.test(sentence.replaceAll("\u2019", "'"));
    return (onSnap || !another) && amountsIn(sentence).some((amount) => !given.has(Math.round(amount)) && (onSnap || !tables.has(Math.round(amount))));
  };
  return text.split("\n").flatMap((line) => {
    const sentences = line.split(/(?<=[.!?]["*)]*)\s+/);
    const kept = sentences.filter((sentence) => !goes(sentence));
    return kept.length === sentences.length ? [line] : kept.length > 0 ? [kept.join(" ")] : [];
  }).join("\n");
}
