/**
 * What the server does with the text of an answer, beside the tools' own
 * refusals.
 *
 * The lock is in the tools: they calculate no SNAP for a paused State, and for
 * the other States none before the visitor answered (snap-household.ts). This
 * is a second net, simple on purpose:
 * - a refusal is the server's to state. After one it writes the paused State's
 *   reply, or the tools' question, itself;
 * - while a paused State is in force, a line that speaks of SNAP and states an
 *   amount or a verdict is taken out, and the State's reply stands once
 *   (withoutPausedLines). Every other line passes;
 * - earlier results that rest on what the tools now refuse leave the history
 *   of an open chat before the model reads it (withoutStaleAnswers).
 *
 * It reads words, not meaning: an amount the model writes from memory in a form
 * the line rule doesn't see still goes out.
 */
import type { StreamTextTransform, TextStreamPart, ToolSet } from "ai";

import { getProgram } from "./catalog";
import { numbersInResults, withDerivedCombinations } from "./grounding";
import { isPaused, pausedReply, pausedSnapOf } from "./paused-programs";
import { householdQuestion, SNAP_TABLE_VALUES, type ChatTurn, type Household } from "./snap-household";
import { statesMeant } from "./state-names";

const SNAP = /\b(snap|food[- ]?stamps?|food (assistance|benefits?)|nutrition assistance|calfresh|ebt)\b/i;
const AMOUNT = /\$\s?\d|\b\d[\d,.]*\s?(dollars|usd|bucks)\b|\b\d[\d,.]*\s?(\/|per |a |each )\s?month\b/i;
const VERDICT = /\b(qualif(y|ies|ied)|(in)?eligible|entitled|(get|receive) (snap|food stamps?|calfresh))\b/i;
const TO_THE_VISITOR = /\b(you|your|we|our)\b|^\W*(yes|no|not|likely|probably)\b/i;

/** The paused programs in force at the end of a chat: those of the last State
 *  the visitor named. Another program's word doesn't end it; another State
 *  does. A State only the app named (it knew the city) counts as well. */
export function pausedInForce(chat: readonly ChatTurn[]): string[] {
  let inForce: string[] = [];
  for (const { role, text } of chat) {
    const slugs = statesMeant(text).map((code) => `us-${code}-snap`);
    if (role === "user") inForce = slugs.length > 0 ? slugs.filter(isPaused) : inForce;
    else if (inForce.length === 0) inForce = slugs.filter((slug) => isPaused(slug) && text.includes(pausedReply(slug)));
  }
  return inForce;
}

/** The reply for each program, one paragraph per State. */
export const pausedAnswer = (slugs: string[]) => [...new Set(slugs)].map(pausedReply).join("\n\n");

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

/** An answer without its lines on SNAP for the paused States in force: those
 *  that speak of SNAP and state an amount or tell the visitor they do or don't
 *  qualify; and, right after a message that speaks of SNAP, an amount that
 *  names no program ("You'd get $485/month"). Figures another program's result
 *  holds pass. The State's reply takes their place, once. */
export function withoutPausedLines(text: string, slugs: string[], lastMessage = "", outcomes: ToolOutcome[] = []): string {
  if (slugs.length === 0) return text;
  const others = outcomes.flatMap((o) => {
    const program = calculatedFor(o);
    return program && program.program_id !== "snap" ? [o.result] : [];
  });
  const figures = withDerivedCombinations(numbersInResults(others));
  const calculated = (line: string) =>
    others.length > 0 && [...line.matchAll(/\$\s?(\d[\d,]*)/g)].every(([, n]) => {
      const amount = Number(n.replace(/,/g, ""));
      return figures.has(amount) || figures.has(amount * 12);
    });
  const answersSnap = SNAP.test(lastMessage) && others.length === 0;
  let rest = text;
  for (const slug of slugs) rest = rest.replaceAll(pausedReply(slug), "");
  const lines = rest.split("\n");
  const kept = lines.filter((line) => {
    if (/\?\W*$/.test(line)) return true;
    const speaksOfSnap = SNAP.test(line);
    if (AMOUNT.test(line) && (speaksOfSnap || answersSnap) && !calculated(line)) return false;
    return !(speaksOfSnap && VERDICT.test(line) && TO_THE_VISITOR.test(line));
  });
  if (kept.length === lines.length) return text;
  return `${pausedAnswer(slugs)}\n\n${kept.join("\n")}`.replace(/\n{3,}/g, "\n\n").trim();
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

/** What must stand in place of an earlier result the tools would refuse now:
 *  the paused State's reply, or the question that was never put. Null for any
 *  other call. */
function staleReply(outcome: ToolOutcome): string | null {
  const program = calculatedFor(outcome);
  if (!program) return null;
  if (isPaused(program.slug)) return pausedReply(program.slug);
  const { output: ref, ...household } = fields(outcome.args);
  const output = program.outputs.find((o) => o.name === ref || (o.id !== null && o.id === ref));
  const paused = output && pausedSnapOf(program, output);
  if (paused) return pausedReply(paused);
  if (output && SNAP_TABLE_VALUES.has(output.name)) return null;
  return householdQuestion(program, household as unknown as Household)?.error ?? null;
}

/** The history without earlier figures the tools would refuse now, and the
 *  tool calls that remain in it. A turn that carries one is replaced whole, its
 *  tool results included: "what was my amount again?" needs no tool, so the
 *  refusal there wouldn't stop it. Later turns that state an amount without a
 *  calculation of their own repeat it, and go too. */
export function withoutStaleAnswers<M extends ChatMessage>(messages: readonly M[]): { messages: M[]; outcomes: ToolOutcome[] } {
  const results = new Map(
    messages.filter((m) => m.role === "tool").flatMap(partsOf).map((part) => [part.toolCallId, part.result] as const)
  );
  const dropped = new Set<unknown>();
  const outcomes: ToolOutcome[] = [];
  const chat: ChatTurn[] = [];
  let stale: string | null = null;
  const cleaned = messages.map((message): M => {
    const text = messageText(message);
    if (message.role === "user") chat.push({ role: "user", text });
    if (message.role !== "assistant") return message;
    const calls = [
      ...list(message.toolInvocations),
      ...partsOf(message).flatMap((part) => {
        if (part.type === "tool-invocation") return [fields(part.toolInvocation)];
        return part.type === "tool-call" ? [{ ...part, result: results.get(part.toolCallId) }] : [];
      }),
    ].map((call) => ({ toolCallId: call.toolCallId, toolName: String(call.toolName), args: call.args, result: call.result }));
    const calculated = calls.some(calculatedFor);
    if (calculated) stale = [...new Set(calls.flatMap((call) => staleReply(call) ?? []))].join("\n\n") || null;
    const reply =
      stale !== null && (calculated || AMOUNT.test(text))
        ? stale
        : withoutPausedLines(text, pausedInForce(chat), chat.at(-1)?.text, [...outcomes, ...calls]);
    if (reply === text) {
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
  "household_facts_missing", "age_contradicts_answer", "student_facts_missing", "members_missing", "member_cannot_get_snap",
  "snap_not_determined",
]);

/** For streamText's experimental_transform. Text is held until its step is
 *  complete in a chat that speaks of SNAP or of a paused State, and after a
 *  refusal; any other chat streams as before. */
export function answerStream<TOOLS extends ToolSet>(chat: readonly ChatTurn[], history: ToolOutcome[] = []): StreamTextTransform<TOOLS> {
  const inForce = pausedInForce(chat);
  const lastMessage = chat.findLast((turn) => turn.role === "user")?.text ?? "";
  const watched = inForce.length > 0 || chat.some((turn) => turn.role === "user" && SNAP.test(turn.text));
  return () => {
    const outcomes: ToolOutcome[] = [];
    const paused = new Set<string>();
    /** The tools' last word on each program: a result for it later in the
     *  answer lifts a refusal, a table value doesn't. */
    const refusals = new Map<string, string>();
    let held = "";
    let sent = "";
    const note = (outcome: ToolOutcome) => {
      outcomes.push(outcome);
      for (const slug of refusedIn(outcome)) paused.add(slug);
      const { kind, program, error } = fields(outcome.result);
      if (SNAP_REFUSALS.has(String(kind))) refusals.set(String(program), String(error));
      const calculated = calculatedFor(outcome);
      if (calculated && !SNAP_TABLE_VALUES.has(String(fields(outcome.args).output))) refusals.delete(calculated.slug);
    };
    const release = (atEnd: boolean): string => {
      let text = held;
      held = "";
      text = withoutPausedLines(text, [...new Set([...inForce, ...paused])], lastMessage, [...history, ...outcomes]);
      const unsaid = atEnd ? [...[...paused].map(pausedReply), ...refusals.values()] : [];
      // The question is the whole reply, unless the answer calculated something.
      if (atEnd && refusals.size > 0 && !outcomes.some(calculatedFor)) text = "";
      for (const reply of new Set([...unsaid, ...[...inForce, ...paused].map(pausedReply)])) {
        if (sent.includes(reply)) text = text.replace(reply, "");
        else if (unsaid.includes(reply) && !text.includes(reply)) text = [reply, text].filter((t) => t.trim()).join("\n\n");
      }
      text = text.trim() === "" ? "" : sent ? `\n\n${text.trim()}` : text;
      sent += text;
      return text;
    };
    return new TransformStream<TextStreamPart<TOOLS>, TextStreamPart<TOOLS>>({
      transform(part, controller) {
        if (part.type === "text-delta" && (watched || paused.size > 0 || refusals.size > 0)) {
          held += part.textDelta;
          return;
        }
        const text = release(part.type === "finish" || (part.type === "step-finish" && part.finishReason !== "tool-calls"));
        if (text) controller.enqueue({ type: "text-delta", textDelta: text });
        if (part.type === "tool-result") note(part as unknown as ToolOutcome);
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

/** The reply for the column without tools when the visitor's last question
 *  about a program is about SNAP in a paused State, or null. */
export function pausedComparison(chat: readonly ChatTurn[]): string | null {
  const inForce = pausedInForce(chat);
  const topic = chat.findLast(({ role, text }) => role === "user" && (SNAP.test(text) || /\b(tanf|tca|cash assistance|welfare|tax(es)?|eitc|ctc|medicaid)\b/i.test(text)));
  return inForce.length > 0 && topic && SNAP.test(topic.text) ? pausedAnswer(inForce) : null;
}
