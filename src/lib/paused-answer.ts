/**
 * What the server does with the text of an answer, beside the tools' own
 * refusals.
 *
 * - A refusal is the server's to state: the paused State's reply, or the
 *   tools' question, stands in the answer whatever the model writes.
 * - Under every SNAP result it prints what the calculation took as given
 *   (snap-given.ts).
 * - In an answer in which a tool refused a paused State's SNAP, a line with a
 *   SNAP word and a dollar amount is taken out. No other answer's text is
 *   changed.
 * - Where a call left results out (stopped-results.ts), the reason stands as a
 *   block of its own under the answer, and so does the question that stands in
 *   place of a $0. That hangs on what the calls returned, never on words.
 * - Earlier SNAP results for a paused State leave the history of an open chat
 *   before the model reads it, and earlier calculations lose the results that
 *   are left out today (withoutPausedResults).
 *
 * It reads words, not meaning: a SNAP amount the model writes from memory,
 * without a tool, still goes out, and so does an amount of a result that is
 * left out. The notice on the paused credits says so (paused-credits.ts).
 */
import type { StreamTextTransform, TextStreamPart, ToolSet } from "ai";

import { getProgram } from "./catalog";
import { forModel, forVisitor } from "./paused-credits";
import { isPaused, pausedReply, pausedSnapOf, pausedStatesIn } from "./paused-programs";
import { givenLines, type Given } from "./snap-given";
import { SNAP_TABLE_VALUES, type ChatTurn } from "./snap-household";
import { STATE_NAMES } from "./state-names";
import { cleanedResult, FAMILIES } from "./stopped-results";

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
  if (program.program_id === "snap") return isPaused(program.slug) ? program.slug : null;
  const ref = fields(outcome.args).output;
  const output = program.outputs.find((o) => o.name === ref || (o.id !== null && o.id === ref));
  return output ? pausedSnapOf(program, output) : null;
}

/** An earlier call's result without what is left out today: a refusal for a
 *  program that is stopped as a whole, the others for one with some results
 *  stopped. */
function resultToday(outcome: ToolOutcome): unknown {
  const program = calculatedFor(outcome);
  if (!program) return outcome.result;
  if (isPaused(program.slug)) return { error: pausedReply(program.slug), kind: "program_paused", program: program.slug };
  const { facts, members } = fields(outcome.args);
  return cleanedResult(program, { facts: fields(facts), members: list(members).map((member) => ({ facts: fields(member.facts) })) }, fields(outcome.result));
}

/** The history without SNAP results for a paused State, and the tool calls
 *  that remain in it. A turn that carries one is replaced whole by the State's
 *  reply, its tool results included: "what was my amount again?" needs no tool,
 *  so the refusal there wouldn't stop it. Later turns that state an amount
 *  without a calculation of their own repeat it, and go too. Other turns keep
 *  their text; their calculations lose what is left out today. */
export function withoutPausedResults<M extends ChatMessage>(messages: readonly M[]): { messages: M[]; outcomes: ToolOutcome[] } {
  const results = new Map(
    messages.filter((m) => m.role === "tool").flatMap(partsOf).map((part) => [part.toolCallId, part.result] as const)
  );
  const dropped = new Set<unknown>();
  /** The results that lose something, by their call. */
  const changed = new Map<unknown, unknown>();
  const swap = (call: Record<string, unknown>) => (changed.has(call.toolCallId) ? { ...call, result: changed.get(call.toolCallId) } : call);
  const edit = (part: Record<string, unknown>) => ({
    ...part,
    ...(typeof part.text === "string" && { text: forModel(part.text) }),
    ...(part.toolInvocation !== undefined && { toolInvocation: swap(fields(part.toolInvocation)) }),
  });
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
    if (calculated) reply = [...new Set(calls.flatMap((call) => pausedResult(call) ?? []))].map(pausedReply).join("\n\n") || null;
    if (reply === null || !(calculated || DOLLARS.test(messageText(message)))) {
      const today = calls.map((call) => ({ ...call, result: resultToday(call) }));
      outcomes.push(...today);
      today.forEach(({ toolCallId, result }, i) => {
        if (result !== calls[i].result) changed.set(toolCallId, result);
      });
      return {
        ...message,
        ...(typeof message.content === "string" && { content: forModel(message.content) }),
        ...(Array.isArray(message.content) && { content: list(message.content).map(edit) }),
        ...(Array.isArray(message.parts) && { parts: list(message.parts).map(edit) }),
        ...(Array.isArray(message.toolInvocations) && { toolInvocations: list(message.toolInvocations).map(swap) }),
      };
    }
    for (const call of calls) dropped.add(call.toolCallId);
    const replaced: ChatMessage = { ...message, content: reply };
    delete replaced.toolInvocations;
    if (message.parts) replaced.parts = [{ type: "text", text: reply }];
    return replaced as M;
  });
  return {
    messages: cleaned.flatMap((message) => {
      if (message.role !== "tool" || (dropped.size === 0 && changed.size === 0)) return [message];
      const kept = partsOf(message).filter((part) => !dropped.has(part.toolCallId)).map(swap);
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
    /** Why results were left out, and the question in place of a $0 for each
     *  program: the blocks under the answer. */
    const reasons = new Set<string>();
    const questions = new Map<string, string>();
    let held = "";
    let sent = "";
    const note = (outcome: ToolOutcome) => {
      outcomes.push(outcome);
      for (const slug of refusedIn(outcome)) paused.add(slug);
      const { kind, program, error, taken_as_given, not_calculated, name, outputs } = fields(outcome.result);
      // A description names every gap that a program can have: only a call for
      // a result leaves something out.
      if (/^(compute|lookup_value)$/.test(outcome.toolName)) for (const { reason } of list(not_calculated)) reasons.add(String(reason));
      // The question falls once a call gives the amount, or says that there is
      // none with the family's income.
      const amounts = FAMILIES.find((family) => family.program === program)?.amounts ?? [];
      const answered = [name, ...list(outputs).map((output) => output.name), ...(kind === "result_stopped" ? list(not_calculated).flatMap((entry) => entry.outputs) : [])];
      if (kind === "family_facts_missing") questions.set(String(program), String(error));
      else if (answered.some((result) => amounts.includes(String(result)))) questions.delete(String(program));
      if (kind === MEMBER_REFUSAL) barred.add(String(error));
      if (SNAP_REFUSALS.has(String(kind))) refusals.set(String(program), String(error));
      // The tools wait for this question, so it's shown after a result too.
      if (kind === "household_facts_missing") calculated.delete(String(program));
      const slug = snapResultFor(outcome);
      if (slug) calculated.add(slug);
      if (taken_as_given) given.push(taken_as_given as Given);
    };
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
      if ([...paused].some((slug) => getProgram(slug)?.program_id === "snap") && given.length === 0) {
        text = text.split("\n").filter((line) => !(SNAP.test(line) && DOLLARS.test(line))).join("\n");
      }
      // The question is the whole reply, unless the answer calculated something.
      if (replies.length > paused.size && !outcomes.some(calculatedFor)) text = "";
      for (const reply of new Set(replies)) {
        if (sent.includes(reply)) text = text.replace(reply, "");
        else if (atEnd && !text.includes(reply)) text = [reply, text].filter((t) => t.trim()).join("\n\n");
      }
      if (atEnd && given.length > 0 && (sent + text).trim()) text = `${text.trimEnd()}\n\n${givenLines(given)}`;
      for (const block of atEnd ? forVisitor([...questions.values(), ...reasons]) : []) {
        if (!(sent + text).includes(block)) text = (sent + text).trim() ? `${text.trimEnd()}\n\n${block}` : block;
      }
      if (text.trim() === "") return "";
      if (sent && !/\s$/.test(sent) && !/^\s/.test(text)) text = `\n\n${text}`;
      sent += text;
      return text;
    };
    return new TransformStream<TextStreamPart<TOOLS>, TextStreamPart<TOOLS>>({
      transform(part, controller) {
        if (part.type === "text-delta") {
          if ((aboutSnap && given.length === 0) || paused.size > 0 || refusals.size > 0 || barred.size > 0) held += part.textDelta;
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

// -- The compare column ------------------------------------------------------

/** The paused State's reply for the column without tools, when the visitor's
 *  last message asks for SNAP and names that State, in full, and no other;
 *  null otherwise. */
export function pausedComparison(chat: readonly ChatTurn[]): string | null {
  const last = chat.findLast((turn) => turn.role === "user")?.text ?? "";
  const paused = pausedStatesIn(last);
  const named = Object.values(STATE_NAMES).filter((names) => names.some((name) => new RegExp(`\\b${name}\\b`, "i").test(last)));
  return SNAP.test(last) && paused.length === 1 && named.length === 1 ? pausedReply(paused[0]) : null;
}
