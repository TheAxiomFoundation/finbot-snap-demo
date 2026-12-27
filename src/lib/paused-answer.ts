/**
 * What the server does with the text of an answer, beside the tools' own
 * refusals.
 *
 * - A refusal is the server's to state: the paused State's reply, or the
 *   tools' question, stands in the answer whatever the model writes.
 * - Under every SNAP result it prints what the calculation took as given
 *   (snap-given.ts). Before that it says that the part of the first month
 *   can't be calculated yet, and whom to ask: when a tool withheld it, and once
 *   in a chat that speaks of an application.
 * - Under every federal tax result it prints that no credit is in it
 *   (withheld-results.ts).
 * - An answer about a result that no tool gives (a credit, the alternative
 *   minimum tax) holds its reply. Where nothing was
 *   calculated, a line with a credit's name and a dollar amount is taken out.
 * - In an answer in which a tool refused a paused State's SNAP, a line with a
 *   SNAP word and a dollar amount is taken out. No other answer's text is
 *   changed.
 * - Earlier results of a paused program, and federal tax results with a
 *   credit, leave the history of an open chat before the model reads it
 *   (withoutPausedResults).
 *
 * It reads words, not meaning: a SNAP amount the model writes from memory,
 * without a tool, still goes out.
 */
import type { StreamTextTransform, TextStreamPart, ToolSet } from "ai";

import { getProgram } from "./catalog";
import { FIRST_MONTH_OFFICE, FIRST_MONTH_REASON, firstMonthOpen, FULL_MONTH_ONLY } from "./missing-number";
import { isPaused, isSnapSlug, PAUSED_PROGRAMS, pausedReply, pausedSnapOf } from "./paused-programs";
import { givenLines, type Given } from "./snap-given";
import { SNAP_TABLE_VALUES, type ChatTurn } from "./snap-household";
import { STATE_NAMES } from "./state-names";
import { creditsLine, REASONS, withheldFor } from "./withheld-results";

const SNAP = /\b(snap|food[- ]?stamps?|food (assistance|benefits?)|nutrition assistance|calfresh|ebt)\b/i;
/** Cash assistance, also by the names of the States' programs. */
const CASH = /\b(tanf|tca|atap|tfa|fep|calworks|cash (assistance|aid)|temporary family assistance|welfare)\b/i;
/** Colorado's program, and not how something in Colorado works. */
const COLORADO_WORKS = /\b[Cc]olorado Works\b/;
/** The visitor speaks of an application, or of its first month. Too many are
 *  better than too few: what the app then says is true for everybody. */
const APPLIED = new RegExp([
  "\\bappl(y|ies|ying) for\\b",
  "\\b(I|we|he|she|they)\\b[^.?!]{0,20}\\bappl(y|ying)\\b(?! to\\b)",
  // Not a deduction that is applied, or one applied to wages.
  "(?<!\\b(is|are|was|were|be|been|being)\\b[^.?!]{0,40})\\bapplied\\b(?! to\\b)",
  "\\bappli(cation|cant)s?\\b",
  "\\bfirst[- ]month\\b(?!.s rent)",
].join("|"), "i");
/** A result for a first month: by its name, or by the facts it took as given. */
const FIRST_MONTH_RESULT = /(initial|first)_month|prorat/;
const FIRST_MONTH_FACT = /initial (application )?month: yes/;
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

/** The reasons (REASONS) for which a tool withheld a result in this call. */
function withheldIn({ result }: ToolOutcome): string[] {
  const { kind, extra_outputs_errors } = fields(result);
  return [{ kind, reason: fields(result).reason }, ...list(extra_outputs_errors)].flatMap((refused) => (refused.kind === "result_withheld" ? [String(refused.reason)] : []));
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

/** The reply in place of an earlier call's result, or null: the result was a
 *  paused program's, or one that no tool gives any more was in it. */
function pausedResult(outcome: ToolOutcome): string | null {
  const program = calculatedFor(outcome);
  if (!program) return null;
  const ref = fields(outcome.args).output;
  const output = program.outputs.find((o) => o.name === ref || (o.id !== null && o.id === ref));
  const paused = (output && pausedSnapOf(program, output)) ?? (isPaused(program.slug) ? program.slug : null);
  if (paused) return pausedReply(paused);
  const { name, outputs } = fields(outcome.result);
  const reasons = [name, ...list(outputs).map((o) => o.name)].map((held) => withheldFor(program.slug, String(held)));
  const reason = Object.keys(REASONS).find((one) => reasons.includes(one));
  return reason ? REASONS[reason].answer : null;
}

/** The history without results of a paused program, and the tool calls that
 *  remain in it. A turn that carries one is replaced whole by the program's
 *  reply, its tool results included: "what was my amount again?" needs no tool,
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
    if (calculated) reply = [...new Set(calls.flatMap((call) => pausedResult(call) ?? []))].join("\n\n") || null;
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
 *  (snap-household.ts, snap-members.ts, snap-undetermined.ts). */
const SNAP_REFUSALS = new Set([
  "household_facts_missing", "age_contradicts_answer", "student_facts_missing", "members_missing", "snap_not_determined",
]);
const MEMBER_REFUSAL = "member_cannot_get_snap";

/** For streamText's experimental_transform. In a chat that speaks of SNAP the
 *  text of a step is held until the step is complete, as long as the tools may
 *  still refuse; any other chat streams as before. */
export function answerStream<TOOLS extends ToolSet>(chat: readonly ChatTurn[], history: ToolOutcome[] = []): StreamTextTransform<TOOLS> {
  const aboutSnap = chat.some((turn) => turn.role === "user" && SNAP.test(turn.text));
  const askedFor = Object.keys(REASONS).filter((reason) => REASONS[reason].words.test(lastQuestion(chat)));
  return () => {
    const outcomes: ToolOutcome[] = [];
    const paused = new Set<string>();
    /** The last refusal for each program, and those for a member who can't get
     *  SNAP. */
    const refusals = new Map<string, string>();
    const barred = new Set<string>();
    /** Programs with a SNAP result in this chat, and in this answer. */
    const calculated = new Set(history.flatMap((outcome) => snapResultFor(outcome) ?? []));
    const given: Given[] = [];
    const refused = new Set<string>();
    /** The line under a federal tax result, once one is in this answer. */
    let taxLine: string | null = null;
    /** On SNAP's first month: a tool withheld it in this answer, a result for it
     *  was calculated, and so was one for a full month. */
    const month = { withheld: false, first: false, full: false };
    const spokenOf = chat.some((turn) => turn.role === "user" && APPLIED.test(turn.text));
    const said = chat.some((turn) => turn.role === "assistant" && turn.text.includes(FIRST_MONTH_REASON));
    let held = "";
    let sent = "";
    const note = (outcome: ToolOutcome) => {
      outcomes.push(outcome);
      for (const slug of refusedIn(outcome)) paused.add(slug);
      const { kind, program, error, taken_as_given, not_calculated, name, value, outputs } = fields(outcome.result);
      if (kind === MEMBER_REFUSAL) barred.add(String(error));
      if (SNAP_REFUSALS.has(String(kind))) refusals.set(String(program), String(error));
      // The tools wait for this question, so it's shown after a result too.
      if (kind === "household_facts_missing") calculated.delete(String(program));
      const slug = snapResultFor(outcome);
      if (slug) calculated.add(slug);
      if (taken_as_given) given.push(taken_as_given as Given);
      if (slug && firstMonthOpen(slug)) {
        if (not_calculated) month.withheld = true;
        if ([{ name, value }, ...list(outputs)].some((o) => FIRST_MONTH_RESULT.test(String(o.name)) && typeof o.value === "number")) month.first = true;
        const { result = "", facts = "" } = (taken_as_given ?? {}) as Partial<Given>;
        if (result.startsWith("$") && FIRST_MONTH_FACT.test(facts)) month.first = true;
        else if (result.startsWith("$") && result !== "$0") month.full = true;
      }
      for (const reason of withheldIn(outcome)) refused.add(reason);
      taxLine = creditsLine(outcome) ?? taxLine;
    };
    /** The results whose reply belongs in the answer: a tool refused one, or the
     *  visitor asks for one and no tool did anything. The line under a federal
     *  tax says it for the credits. Beside that tax, the other reply comes only
     *  when the visitor asked. */
    const withheld = () =>
      Object.keys(REASONS).filter((reason) =>
        taxLine
          ? reason !== "credits" && askedFor.includes(reason)
          : refused.has(reason) || (askedFor.includes(reason) && refusals.size === 0 && barred.size === 0 && !outcomes.some(calculatedFor))
      );
    /** The refusals to show. Once the chat has a result for a program, only a
     *  paused State's, a member's and the question are; the model reads the
     *  others. */
    const shown = () => [
      ...[...paused].map(pausedReply),
      ...barred,
      ...[...refusals].flatMap(([program, text]) => (calculated.has(program) ? [] : [text])),
    ];
    const release = (atEnd: boolean): string => {
      let text = held;
      held = "";
      const replies = shown();
      if ([...paused].some(isSnapSlug) && given.length === 0) {
        text = text.split("\n").filter((line) => !(SNAP.test(line) && DOLLARS.test(line))).join("\n");
      }
      // The question is the whole reply, unless the answer calculated something.
      // Only a paused program's reply stays beside it, also without a tool call.
      if (replies.length > paused.size && !outcomes.some(calculatedFor)) {
        const written = Object.keys(PAUSED_PROGRAMS).map(pausedReply).filter((reply) => text.includes(reply) && !sent.includes(reply));
        text = written.join("\n\n");
      }
      for (const reason of withheld()) {
        const { answer, reply, words } = REASONS[reason];
        text = text.replace(answer, "").replace(reply, "");
        if (!taxLine) text = text.split("\n").filter((line) => !(words.test(line) && DOLLARS.test(line))).join("\n");
        replies.unshift(answer);
      }
      for (const reply of new Set(replies)) {
        if (sent.includes(reply)) text = text.replace(reply, "");
        else if (atEnd && !text.includes(reply)) text = [reply, text].filter((t) => t.trim()).join("\n\n");
      }
      // Beside a refusal or a result for the first month it comes only when a tool
      // withheld one. The tools' own question often stands between the visitor's
      // word and the result, so every message counts, until the chat has it.
      if (atEnd && (month.withheld || (spokenOf && !said && month.full && !month.first && replies.length === 0)) && (sent + text).trim()) {
        const whole = (sent + text).replaceAll("\u2019", "'");
        const sentences = [FIRST_MONTH_REASON, FIRST_MONTH_OFFICE, ...(month.full && replies.length === 0 ? [FULL_MONTH_ONLY] : [])].filter((sentence) => !whole.includes(sentence));
        if (sentences.length > 0) text = `${text.trimEnd()}\n\n${sentences.join(" ")}`;
      }
      if (atEnd && given.length > 0 && (sent + text).trim()) text = `${text.trimEnd()}\n\n${givenLines(given)}`;
      if (atEnd && taxLine && (sent + text).trim() && !sent.includes(taxLine)) text = `${text.trimEnd()}\n\n${taxLine}`;
      if (text.trim() === "") return "";
      if (sent && !/\s$/.test(sent) && !/^\s/.test(text)) text = `\n\n${text}`;
      sent += text;
      return text;
    };
    return new TransformStream<TextStreamPart<TOOLS>, TextStreamPart<TOOLS>>({
      transform(part, controller) {
        if (part.type === "text-delta") {
          if ((aboutSnap && given.length === 0) || paused.size > 0 || refusals.size > 0 || barred.size > 0 || withheld().length > 0) held += part.textDelta;
          else {
            sent += part.textDelta;
            controller.enqueue(part);
          }
          return;
        }
        if (part.type === "tool-result") note(part as unknown as ToolOutcome);
        if (part.type === "step-finish" || part.type === "finish" || part.type === "error") {
          const last = part.type === "finish" || (part.type === "step-finish" && part.finishReason !== "tool-calls");
          const text = release(last);
          if (text) controller.enqueue({ type: "text-delta", textDelta: text });
          if (last) given.length = 0;
        }
        controller.enqueue(part);
      },
      flush(controller) {
        const text = release(true);
        if (text) controller.enqueue({ type: "text-delta", textDelta: text });
      },
    });
  };
}

const lastQuestion = (chat: readonly ChatTurn[]) => chat.findLast((turn) => turn.role === "user")?.text ?? "";

// -- The compare column ------------------------------------------------------

/** The reply for the column without tools, when the visitor's last message
 *  names a federal credit or the alternative minimum tax, or one State, in full,
 *  and a program that is paused there: SNAP, cash assistance or both. Null
 *  otherwise. */
export function pausedComparison(chat: readonly ChatTurn[]): string | null {
  const last = lastQuestion(chat);
  const named = Object.keys(STATE_NAMES).filter((state) => STATE_NAMES[state].some((name) => new RegExp(`\\b${name}\\b`, "i").test(last)));
  // Only California's program has this name.
  if (named.length === 0 && /\bcalworks\b/i.test(last)) named.push("ca");
  const paused = named.length !== 1 ? [] : Object.keys(PAUSED_PROGRAMS).filter((slug) => slug.startsWith(`us-${named[0]}-`) && (isSnapSlug(slug) ? SNAP.test(last) : CASH.test(last) || COLORADO_WORKS.test(last)));
  return [...paused.map(pausedReply), ...Object.values(REASONS).filter(({ words }) => words.test(last)).map(({ answer }) => answer)].join("\n\n") || null;
}
