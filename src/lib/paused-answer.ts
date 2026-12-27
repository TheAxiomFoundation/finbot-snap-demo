/**
 * What the server does with the text of an answer, beside the tools' own
 * refusals.
 *
 * - A refusal is the server's to state: the paused State's reply, or the
 *   tools' question, stands in the answer whatever the model writes.
 * - Under every SNAP result it prints what the calculation took as given
 *   (snap-given.ts).
 * - The sentence for a result that stopped-results.ts takes out stands in the
 *   answer: alone where the tools refused the call and nothing else was
 *   calculated, and under the program's other results where they gave these.
 * - Where a call asked for one of the paused credits (paused-credits.ts), the
 *   app writes the whole answer: the amounts that were calculated, and what it
 *   says on the credits. No word decides that. Where no call did, but a credit
 *   is in play, the model's text stands only if every amount in it is one that
 *   the calculations of this answer gave or were given; otherwise the app
 *   writes the whole answer there too. It never takes single lines out.
 * - In an answer in which a tool refused a paused State's SNAP, a line with a
 *   SNAP word and a dollar amount is taken out. Where it refused another
 *   paused program and nothing was calculated, every line with a dollar amount
 *   is. No other answer's text is changed.
 * - Earlier results for a paused program, and those stopped-results.ts takes
 *   out, leave the history of an open chat before the model reads it
 *   (withoutPausedResults).
 *
 * It reads words, not meaning: a SNAP amount the model writes from memory,
 * without a tool, still goes out, and so does an amount of a credit where
 * nothing in the answer or the question names it.
 *
 * An answer goes out in one piece, once it's complete.
 */
import type { StreamTextTransform, TextStreamPart, ToolSet } from "ai";

import { getCatalog, getProgram } from "./catalog";
import { isPaused, pausedReply, pausedSnapOf } from "./paused-programs";
import { formatValue } from "./money";
import { amountsIn, CREDITS_LEFT_OUT, creditsNamed, PAUSED_CREDITS, withLinks } from "./paused-credits";
import { givenLines, type Given } from "./snap-given";
import { SNAP_TABLE_VALUES, type ChatTurn } from "./snap-household";
import { STATE_NAMES } from "./state-names";
import { activeStops } from "./stopped-results";

const SNAP = /\b(snap|food[- ]?stamps?|food (assistance|benefits?)|nutrition assistance|calfresh|ebt)\b/i;
const DOLLARS = /\$\s?\d|\b\d[\d,.]*\s?(dollars|usd|bucks)\b/i;

/** One tool call with its result, from the history or the running answer. */
export interface ToolOutcome {
  toolName: string;
  args: unknown;
  result: unknown;
}
const fields = (value: unknown) => (value && typeof value === "object" ? value : {}) as Record<string, unknown>;

/** The paused programs a tool refused in this call. */
function refusedIn({ result }: ToolOutcome): string[] {
  const { kind, program, extra_outputs_errors } = fields(result);
  const skipped = Array.isArray(extra_outputs_errors) ? extra_outputs_errors.map(fields) : [];
  return [{ kind, program }, ...skipped].flatMap((r) =>
    r.kind === "program_paused" && typeof r.program === "string" && isPaused(r.program) ? [r.program] : []
  );
}

/** The program a call calculated a result for, or null. */
const calculatedFor = ({ toolName, args, result }: ToolOutcome) =>
  (toolName === "compute" || toolName === "lookup_value") && !("error" in fields(result))
    ? getProgram(String(fields(args).program)) ?? null
    : null;

/** The SNAP program a call calculated a household's result for, or null. A
 *  table value isn't one. */
function snapResultFor(outcome: ToolOutcome): string | null {
  const program = calculatedFor(outcome);
  if (program?.program_id !== "snap") return null;
  return outcome.toolName === "lookup_value" && SNAP_TABLE_VALUES.has(String(fields(outcome.result).name)) ? null : program.slug;
}

// -- The chat's history ------------------------------------------------------

/** A chat message as the page sends it (content, parts, toolInvocations) or
 *  as the AI SDK's core message (content parts, `tool` messages). */
interface ChatMessage {
  role: string;
  content?: unknown;
  parts?: unknown;
  toolInvocations?: unknown;
}

const list = (value: unknown) => (Array.isArray(value) ? value.map(fields) : []);
const partsOf = (m: ChatMessage) => [...list(m.parts), ...list(m.content)];

function messageText(m: ChatMessage): string {
  if (typeof m.content === "string" && m.content) return m.content;
  return partsOf(m).flatMap((part) => (typeof part.text === "string" ? [part.text] : [])).join(" ");
}

/** What the visitor and the app wrote, as they stood on the page. */
export const chatTurns = (messages: readonly ChatMessage[]): ChatTurn[] =>
  messages.flatMap((m) => (m.role === "user" || m.role === "assistant" ? [{ role: m.role, text: messageText(m) }] : []));

/** The paused SNAP program an earlier call gave a result for, or null. */
function pausedResult(outcome: ToolOutcome): string | null {
  const program = calculatedFor(outcome);
  if (!program) return null;
  // A food stamp rule in a cash program is SNAP, also where that one is stopped.
  const ref = fields(outcome.args).output;
  const output = program.outputs.find((o) => o.name === ref || (o.id !== null && o.id === ref));
  return (output && pausedSnapOf(program, output)) || (isPaused(program.slug) ? program.slug : null);
}

/** What stands in place of an earlier call's result: the reply for a paused
 *  program, or the sentence for each result it shows that is now taken out. A
 *  result the tools already gave without them shows none. */
function withheldFrom(outcome: ToolOutcome): string[] {
  const paused = pausedResult(outcome);
  if (paused) return [pausedReply(paused)];
  const program = calculatedFor(outcome);
  if (!program) return [];
  const { facts, members } = fields(outcome.args);
  const { name, outputs } = fields(outcome.result);
  const shown = [name, ...list(outputs).map((output) => output.name)];
  return activeStops(program.slug, fields(facts), list(members).map((member) => ({ facts: fields(member.facts) })))
    .filter((stop) => stop.outputs?.some((output) => shown.includes(output)))
    .map((stop) => stop.sentence);
}

/** The history without the results that are no longer given, and the tool calls
 *  that remain in it. A turn that carries one is replaced whole by the
 *  reply, tool results included: "what was my amount again?" needs no tool,
 *  so the refusal there wouldn't stop it. Later turns that state an amount
 *  without a calculation of their own repeat it, and go too. */
export function withoutPausedResults<M extends ChatMessage>(messages: readonly M[]): { messages: M[]; outcomes: ToolOutcome[] } {
  const results = new Map(
    messages.filter((m) => m.role === "tool").flatMap(partsOf).map((part) => [part.toolCallId, part.result] as const)
  );
  const dropped = new Set<unknown>();
  const outcomes: ToolOutcome[] = [];
  let reply: string | null = null;
  const cleaned = messages.map((message): M => {
    if (message.role !== "assistant") return message;
    const calls = [
      ...list(message.toolInvocations),
      ...partsOf(message).flatMap((part) => {
        if (part.type === "tool-invocation") return [fields(part.toolInvocation)];
        return part.type === "tool-call" ? [{ ...part, result: results.get(part.toolCallId) }] : [];
      }),
    ].map((call) => ({ toolCallId: call.toolCallId, toolName: String(call.toolName), args: call.args, result: call.result }));
    const calculated = calls.some(calculatedFor);
    if (calculated) reply = [...new Set(calls.flatMap(withheldFrom))].join("\n\n") || null;
    if (reply === null || !(calculated || DOLLARS.test(messageText(message)))) {
      outcomes.push(...calls);
      return message;
    }
    for (const call of calls) dropped.add(call.toolCallId);
    const replaced: ChatMessage = { ...message, content: reply };
    delete replaced.toolInvocations;
    if (message.parts) replaced.parts = [{ type: "text", text: reply }];
    return replaced as M;
  });
  return {
    messages: cleaned.flatMap((message) => {
      if (message.role !== "tool" || dropped.size === 0) return [message];
      const kept = partsOf(message).filter((part) => !dropped.has(part.toolCallId));
      return kept.length > 0 ? [{ ...message, content: kept }] : [];
    }),
    outcomes,
  };
}

// -- The running answer ------------------------------------------------------

/** What the tools return in place of a SNAP result for the other States
 *  (snap-household.ts, snap-members.ts, snap-undetermined.ts), and the question
 *  in place of a $0 (stopped-results.ts). */
const REFUSALS = new Set([
  "family_facts_missing",
  "household_facts_missing", "age_contradicts_answer", "student_facts_missing", "members_missing", "snap_not_determined",
]);
const MEMBER_REFUSAL = "member_cannot_get_snap";
const STOPPED = "result_stopped";

const NEEDS_INCOME = "To calculate your regular tax, Axiom needs your taxable income: your income less your deductions.";

/** An amount among a call's facts, or null. */
const amountIn = (value: unknown): number | null =>
  (typeof value === "number" || (typeof value === "string" && value.trim() !== "")) && Number.isFinite(Number(value)) ? Number(value) : null;

/** The regular tax in the app's words, with the taxable income that the call
 *  gave: without one, its $0 isn't a result. */
function regularTax({ args, result }: ToolOutcome, amount: string): string {
  const { taxable_income, adjusted_gross_income } = fields(fields(args).facts);
  const [taxable, income] = [amountIn(taxable_income), amountIn(adjusted_gross_income)];
  if (taxable === null) return NEEDS_INCOME;
  const dollars = (value: number) => formatValue(value, "USD");
  const deductions = income !== null && income > taxable ? ` (${dollars(income)} less ${dollars(income - taxable)} of deductions)` : "";
  return `**Your regular tax for ${String(fields(fields(result).applied).period).slice(0, 4)}, before credits, is ${amount}**, on a taxable income of ${dollars(taxable)}${deductions}.`;
}

/** The amounts that the calculations of an answer give, in the app's own words:
 *  a program's main result, or every one that the call gave where it has none,
 *  and each value that was looked up. The last call for a result counts. */
export function resultLines(outcomes: readonly ToolOutcome[]): string[] {
  const lines = new Map<string, string>();
  for (const outcome of outcomes) {
    const program = calculatedFor(outcome);
    if (!program) continue;
    const { outputs, primary_output, applied } = fields(outcome.result);
    const { notes } = fields(applied);
    const found = Array.isArray(outputs) ? list(outputs) : [fields(outcome.result)];
    for (const { name, label, value, unit } of primary_output ? found.filter((output) => output.name === primary_output) : found) {
      const amount = typeof value === "number" ? formatValue(value, unit as string | null) : value === "holds" ? "yes" : value === "not_holds" ? "no" : null;
      if (amount === null) continue;
      const key = `${program.slug} ${name}`;
      if (name === "regular_tax_before_credits") {
        const line = regularTax(outcome, amount);
        if (line !== NEEDS_INCOME || !lines.has(key)) lines.set(key, line);
        continue;
      }
      // Nor is another $0 for want of an income: the model was told so.
      if (value === 0 && Array.isArray(notes) && notes.some((note) => String(note).startsWith(`WARNING: ${name} is $0`))) continue;
      lines.set(key, name === "snap_benefit" ? `**${program.display_name}: ${amount} a month.**` : `**${program.display_name}: ${amount}** (${label}).`);
    }
  }
  const all = [...lines.values()];
  return all.some((line) => line !== NEEDS_INCOME) ? [...all, "The cards of this answer show how it was calculated."] : all;
}

const wholeDollars = (amounts: readonly number[]) => amounts.flatMap((amount) => [Math.floor(amount), Math.round(amount)]);
/** Every number in these values but those of a credit, which a call can only
 *  have brought along, and those in the tools' own sentences. */
const numbersIn = (values: unknown): number[] =>
  (JSON.stringify(values, (key, value) => (/credit|ctc|eitc|^(error|not_calculated|extra_outputs_errors)$/.test(key) ? undefined : value))
    .match(/\d{1,3}(,\d{3})+(\.\d+)?|\d+(\.\d+)?/g) ?? []).map((digits) => Number(digits.replace(/,/g, "")));

/** The amounts that these calculations gave, by the month or the year, and
 *  those that they were given. */
function calculatedAmounts(outcomes: readonly ToolOutcome[]): number[] {
  const results = outcomes.filter(calculatedFor);
  const values = results.flatMap(({ result }) => [fields(result).value, ...list(fields(result).outputs).map((output) => output.value)])
    .filter((value): value is number => typeof value === "number");
  return [...numbersIn(results.map(({ args, result }) => [args, result])), ...values.flatMap((value) => [value * 12, value / 12])];
}

/** The brackets by the program's codes for the filing status. */
const BRACKET_TABLES: Record<number, string> = { 0: "single", 2: "separate", 3: "head_of_household" };
/** The steps of the regular tax on a taxable income: where each bracket starts,
 *  the income in it, the tax on that, and the tax up to there. */
function bracketSteps(status: unknown, taxable: number): number[] {
  const { tax_numbers: numbers } = getCatalog();
  const table = BRACKET_TABLES[Number(status ?? 0)] ?? "joint";
  const starts = [0, ...numbers[`income_tax_bracket_thresholds_${table}`].values];
  let total = 0;
  return starts.flatMap((start, i) => {
    const income = Math.max(0, Math.min(taxable, starts[i + 1] ?? Infinity) - start);
    const tax = income * numbers.income_tax_bracket_rates.values[i];
    total += tax;
    return [start, income, tax, total];
  });
}

/** The amounts that also have a source where nobody speaks of a credit: what
 *  the visitor wrote, what another tool read, the deductions between an income
 *  and the taxable income of a call, and the steps of the tax on that. */
function otherAmounts(outcomes: readonly ToolOutcome[], chat: readonly ChatTurn[]): number[] {
  const written = chat.flatMap((turn) => (turn.role === "user" ? amountsIn(turn.text) : []));
  const read = outcomes.filter((outcome) => !calculatedFor(outcome) && creditsNamed(JSON.stringify(outcome.result ?? "")).length === 0);
  const steps = outcomes.filter(calculatedFor).flatMap(({ args }) => {
    const { taxable_income, adjusted_gross_income, filing_status } = fields(fields(args).facts);
    const taxable = amountIn(taxable_income);
    if (taxable === null) return [];
    return [...[...written, amountIn(adjusted_gross_income) ?? 0].map((income) => income - taxable), ...bracketSteps(filing_status, taxable)];
  });
  return [0, ...written, ...numbersIn(read.map(({ result }) => result)), ...steps];
}

/** For streamText's experimental_transform. The text is held until the answer
 *  is complete: only then is it clear what the tools refused, and whether an
 *  amount in it is one they gave. */
export function answerStream<TOOLS extends ToolSet>(chat: readonly ChatTurn[], history: ToolOutcome[] = []): StreamTextTransform<TOOLS> {
  const lastOf = (role: ChatTurn["role"]) => chat.findLast((turn) => turn.role === role)?.text ?? "";
  // The credits that the question names, and those that the answer before it was
  // about: "just a rough figure" asks for the same amount again.
  const inQuestion = creditsNamed(lastOf("user"));
  const before = PAUSED_CREDITS.filter(({ sentence }) => lastOf("assistant").includes(withLinks(sentence)));
  return () => {
    const outcomes: ToolOutcome[] = [];
    const paused = new Set<string>();
    /** The last refusal for each program, and those for a member who can't get
     *  SNAP. */
    const refusals = new Map<string, string>();
    const barred = new Set<string>();
    /** The sentences for the results that were taken out: of a whole call, and
     *  of one that gave others. */
    const stopped = new Set<string>();
    const leftOut = new Set<string>();
    /** Programs with a SNAP result in this chat, or any result in this
     *  answer. */
    const calculated = new Set(history.flatMap((outcome) => snapResultFor(outcome) ?? []));
    const given: Given[] = [];
    let held = "";
    let done = false;
    const note = (outcome: ToolOutcome) => {
      outcomes.push(outcome);
      for (const slug of refusedIn(outcome)) paused.add(slug);
      const { kind, program, error, taken_as_given, not_calculated } = fields(outcome.result);
      if (kind === STOPPED) stopped.add(String(error));
      // Only a calculation leaves something out: a description names every gap
      // that a program can have.
      if (calculatedFor(outcome)) for (const { reason } of list(not_calculated)) leftOut.add(String(reason));
      if (kind === MEMBER_REFUSAL) barred.add(String(error));
      if (REFUSALS.has(String(kind))) refusals.set(String(program), String(error));
      // The tools wait for this question, so it's shown after a result too.
      if (kind === "household_facts_missing") calculated.delete(String(program));
      const other = calculatedFor(outcome);
      const slug = other && other.program_id !== "snap" ? other.slug : snapResultFor(outcome);
      if (slug) calculated.add(slug);
      if (taken_as_given) given.push(taken_as_given as Given);
    };
    /** The refusals to show. Once the chat has a result for a program, only a
     *  paused State's, a member's and the question are; the model reads the
     *  others. */
    const shown = () => [
      ...[...paused].map(pausedReply),
      ...barred,
      ...stopped,
      ...[...refusals].flatMap(([program, text]) => (calculated.has(program) ? [] : [text])),
    ];
    /** The app's own answer where one of the paused credits is in play, or null
     *  where the model's text stands. */
    const ownAnswer = (): string | null => {
      const refused = PAUSED_CREDITS.filter(({ sentence }) => stopped.has(sentence) || leftOut.has(sentence));
      // A turn that calculated something has moved on from the one before.
      const named = [...inQuestion, ...(outcomes.some(calculatedFor) ? [] : before), ...creditsNamed(held)];
      if (refused.length === 0) {
        if (named.length === 0 && !leftOut.has(CREDITS_LEFT_OUT)) return null;
        const known = new Set(wholeDollars(calculatedAmounts(outcomes)));
        // "Your credit is $0" isn't a tax of $0.
        if (named.length > 0) known.delete(0);
        else for (const amount of wholeDollars(otherAmounts(outcomes, chat))) known.add(amount);
        if (amountsIn(held).every((amount) => known.has(amount)) && (held.trim() || named.length === 0)) return null;
      }
      const speaksOf = refused.length > 0 ? [...refused, ...inQuestion] : named;
      const about = PAUSED_CREDITS.filter((credit) => speaksOf.includes(credit)).map(({ sentence }) => sentence);
      const others = (texts: Iterable<string>) => [...texts].filter((text) => text !== CREDITS_LEFT_OUT && !PAUSED_CREDITS.some(({ sentence }) => sentence === text));
      return [
        ...others(shown()), ...resultLines(outcomes), ...others(leftOut), ...(given.length > 0 ? [givenLines(given)] : []),
        ...(about.length > 0 ? about : [CREDITS_LEFT_OUT]),
      ].join("\n\n");
    };
    /** The model's text, with what the tools refused and left out. */
    const modelAnswer = (): string => {
      let text = held.trimEnd();
      const replies = shown();
      const without = (pattern: RegExp) => {
        text = text.split("\n").filter((line) => !(pattern.test(line) && DOLLARS.test(line))).join("\n");
      };
      const snapPaused = [...paused].some((slug) => getProgram(slug)?.program_id === "snap");
      if (snapPaused && given.length === 0) without(SNAP);
      // No other tool gave an amount, so none in the text has a source.
      if ([...paused].some((slug) => getProgram(slug)?.program_id !== "snap") && !outcomes.some(calculatedFor)) without(DOLLARS);
      // The question is the whole reply, unless the answer calculated something.
      if (replies.length > paused.size && !outcomes.some(calculatedFor)) text = "";
      for (const reply of new Set(replies)) {
        if (!text.includes(reply)) text = [reply, text].filter((t) => t.trim()).join("\n\n");
      }
      if (text.trim() === "") return "";
      for (const reason of leftOut) if (!text.includes(reason)) text = `${text.trimEnd()}\n\n${reason}`;
      return given.length > 0 ? `${text.trimEnd()}\n\n${givenLines(given)}` : text;
    };
    let calledTool = false;
    const finish = (controller: TransformStreamDefaultController<TextStreamPart<TOOLS>>) => {
      if (done) return;
      done = true;
      const text = withLinks(ownAnswer() ?? modelAnswer());
      if (text) controller.enqueue({ type: "text-delta", textDelta: text });
    };
    return new TransformStream<TextStreamPart<TOOLS>, TextStreamPart<TOOLS>>({
      transform(part, controller) {
        if (part.type === "text-delta") {
          held += part.textDelta;
          return;
        }
        if (part.type === "tool-result") {
          note(part as unknown as ToolOutcome);
          calledTool = true;
        }
        // After a step with a tool call the model goes on.
        if (part.type === "step-finish" && calledTool) {
          calledTool = false;
          if (held.trim()) held = `${held.trimEnd()}\n\n`;
        } else if (part.type === "step-finish" || part.type === "finish" || part.type === "error") finish(controller);
        controller.enqueue(part);
      },
      flush: finish,
    });
  };
}

// -- The compare column ------------------------------------------------------

/** The words that ask for a kind of program. */
const ASKED: Array<{ kinds: string[]; words: RegExp }> = [
  { kinds: ["snap"], words: SNAP },
  { kinds: ["tanf", "tca"], words: /\b(tanf|tca|tfa|calworks|welfare|cash (assistance|aid|benefits?)|temporary (cash|family) assistance)\b/i },
  { kinds: ["scretd"], words: /\b(property|real[- ]estate) tax(es)? deferral\b|\bdefer\b.*\b(property|real[- ]estate) tax(es)?\b/i },
];

/** The reply for the column without tools, when the visitor's last message
 *  names one State, in full, and asks for a program that is paused there, or
 *  names a paused credit; null otherwise. */
export function pausedComparison(chat: readonly ChatTurn[]): string | null {
  const last = chat.findLast((turn) => turn.role === "user")?.text ?? "";
  const named = Object.keys(STATE_NAMES).filter((code) => STATE_NAMES[code].some((name) => new RegExp(`\\b${name}\\b`, "i").test(last)));
  const kinds = named.length === 1 ? ASKED.filter(({ words }) => words.test(last)).flatMap((asked) => asked.kinds) : [];
  const programs = getCatalog().programs.filter((p) => p.jurisdiction === `us-${named[0]}` && kinds.includes(p.program_id) && isPaused(p.slug));
  return [...programs.map((p) => pausedReply(p.slug)), ...creditsNamed(last).map(({ sentence }) => withLinks(sentence))].join("\n\n") || null;
}
