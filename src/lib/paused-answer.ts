/**
 * What the server does with the text of an answer, beside the tools' own
 * refusals.
 *
 * - A refusal is the server's to state: the paused State's reply, or the
 *   tools' question, stands in the answer whatever the model writes.
 * - Under every SNAP result it prints what the calculation took as given
 *   (snap-given.ts). When a tool withheld the first month, it says before that
 *   that the part can't be calculated yet, and whom to ask.
 * - After an answer with a figure behind California's SNAP benefit, but not the
 *   benefit, it writes the sentence on the State's smaller allowance, unless
 *   heating or cooling was stated.
 * - Under every federal tax result it prints that no credit is in it
 *   (withheld-results.ts). Above a result for the last year that an income tax's
 *   rules have, it says which year that is (last-year.ts).
 * - An answer in which a tool refused a credit or the alternative minimum tax
 *   ends with its reply. Where nothing was calculated beside it, a line that
 *   names one and holds a dollar amount is taken out.
 * - An answer in which a tool refused one of the other results (SHORT_REPLIES)
 *   waits from there on until it's complete, and ends with their replies
 *   (withShortReplies).
 * - In an answer in which a tool refused a paused State's SNAP, a line with a
 *   SNAP word and a dollar amount is taken out. No other answer's text is
 *   changed.
 * - Earlier SNAP results for a paused State, earlier cash amounts and earlier
 *   credits leave the history of an open chat before the model reads it
 *   (withoutPausedResults).
 *
 * It reads words, not meaning: a SNAP amount the model writes from memory,
 * without a tool, still goes out.
 */
import type { StreamTextTransform, TextStreamPart, ToolSet } from "ai";

import { getProgram } from "./catalog";
import { periodFor, withYearSentence } from "./last-year";
import { FIRST_MONTH_OFFICE, FIRST_MONTH_REASON, FULL_MONTH_ONLY, restsOnTaxableIncome, TAXABLE_INCOME_MISSING } from "./missing-number";
import { isPaused, isSnapSlug, PAUSED_PROGRAMS, pausedReply, pausedSnapOf, pausedStatesIn } from "./paused-programs";
import { THE_BENEFIT } from "./snap-cases";
import { givenLines, type Given } from "./snap-given";
import { isOtherResult } from "./snap-member-facts";
import { SNAP_TABLE_VALUES, type ChatTurn } from "./snap-household";
import { STATE_NAMES } from "./state-names";
import { creditsLine, gaveCredit, incomeLine, REASONS, SHORT_REPLIES, withoutWithheldResult } from "./withheld-results";

const SNAP = /\b(snap|food[- ]?stamps?|food (assistance|benefits?)|nutrition assistance|calfresh|ebt)\b/i;
/** Cash assistance in an earlier answer, by the names of the States' programs. */
const CASH_NAMES = /\b(tanf|calworks|cash (assistance|aid)|temporary family assistance|colorado works|tca|atap|tfa|fep)\b/i;
/** A result for a first month: by its name, or by the facts it took as given. */
const FIRST_MONTH_RESULT = /(initial_month|first_month|prorated).*(allotment|benefit_level)/;
const FIRST_MONTH_FACT = /initial (application )?month: yes/;
const DOLLARS = /\$\s?\d|\b\d[\d,.]*\s?(dollars|usd|bucks)\b/i;

/** What California's rules here leave out: the limited and the telephone utility
 *  allowance (MPP 63-502.363(d) and (e)). */
const SMALLER_ALLOWANCE =
  "This doesn't count California's smaller allowance for some households that pay for other utilities, such as water, sewer, trash or a phone, but not for heating or cooling. If you pay for any of these, ask your county CalFresh office whether it changes your result.";
/** The looked-up results it belongs to: those that heating costs change, and the allowances.
 *  The benefit itself has sentences of its own (snap-cases.ts). */
const WITH_UTILITIES = new Set([
  "snap_allotment_before_minimum", "snap_calculated_monthly_allotment_before_minimums",
  "snap_standard_income_eligible", "snap_standard_net_income_eligible", "calfresh_income_and_resource_eligible", "calfresh_categorical_zero_benefit_denial_applies",
  "snap_household_food_contribution", "snap_net_income", "snap_net_income_for_allotment", "snap_net_monthly_income",
  "shelter_costs", "snap_total_allowable_shelter_expenses", "snap_excess_shelter_cost", "snap_excess_shelter_deduction", "snap_excess_shelter_deduction_for_net_income",
  "snap_standard_utility_allowance", "snap_standard_utility_allowance_eligible", "snap_utility_allowance_for_shelter_costs",
  "snap_standard_utility_allowance_state_option", "snap_limited_utility_allowance_state_option", "snap_individual_utility_allowance_state_option",
]);
const HEATING = "household_has_heating_and_cooling_costs_separate_from_rent_or_mortgage";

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
  const { kind, reason, extra_outputs_errors } = fields(result);
  return [{ kind, reason }, ...list(extra_outputs_errors)].flatMap((refused) => (refused.kind === "result_withheld" ? [String(refused.reason)] : []));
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

/** The paused program an earlier call gave a result for, or null. */
function pausedResult(outcome: ToolOutcome): string | null {
  const program = calculatedFor(outcome);
  if (!program) return null;
  const ref = fields(outcome.args).output;
  const output = program.outputs.find((o) => o.name === ref || (o.id !== null && o.id === ref));
  return (output && pausedSnapOf(program, output)) ?? (isPaused(program.slug) ? program.slug : null);
}

/** An open chat's messages without its cash amounts: each such result reads as
 *  the tools would give it now, and the assistant's lines with a cash program's
 *  name and an amount are gone. The rest stays, another program's result too. */
function withoutCash<M extends ChatMessage>(messages: readonly M[]): readonly M[] {
  const named = new Map(messages.flatMap(partsOf).filter((part) => part.type === "tool-call").map((part) => [part.toolCallId, part] as const));
  const cash = new Set<string>();
  const call = (one: Record<string, unknown>) => {
    const { toolName, args } = named.get(one.toolCallId) ?? one;
    const slug = one.result === undefined ? null : pausedResult({ toolName: String(toolName), args, result: one.result });
    if (!slug || isSnapSlug(slug)) return one;
    cash.add(slug);
    return { ...one, result: { error: pausedReply(slug), kind: "program_paused", program: slug } };
  };
  const refused = messages.map((message) => withParts(message, (part) =>
    part.type === "tool-invocation" ? { ...part, toolInvocation: call(fields(part.toolInvocation)) } : part.type === "tool-result" ? call(part) : part, call));
  if (cash.size === 0) return messages;
  const text = (words: string) => {
    const kept = words.split("\n").filter((line) => !(CASH_NAMES.test(line) && DOLLARS.test(line))).join("\n");
    return kept.trim() || !words.trim() ? kept : [...cash].map(pausedReply).join("\n\n");
  };
  return refused.map((message) => {
    if (message.role !== "assistant") return message;
    const cut = withParts(message, (part) => (part.type === "text" && typeof part.text === "string" ? { ...part, text: text(part.text) } : part));
    return typeof cut.content === "string" ? { ...cut, content: text(cut.content) } : cut;
  });
}

/** An open chat's messages without the results that no tool gives any more. In a
 *  turn that had a credit or the alternative minimum tax, the assistant's lines
 *  that name a credit are gone; in the chat's other turns, those that also hold an
 *  amount. The rest stays, and so does every line in a chat that had neither. */
function withoutWithheld<M extends ChatMessage>(messages: readonly M[]): readonly M[] {
  const named = new Map(messages.flatMap(partsOf).filter((part) => part.type === "tool-call").map((part) => [part.toolCallId, part] as const));
  // A turn runs to the visitor's next message, over all messages in between.
  let turn = 0;
  const turns = messages.map((message) => (message.role === "user" ? ++turn : turn));
  const held = new Set<number>();
  let changed = false;
  const cut = messages.map((message, i) => {
    const call = (one: Record<string, unknown>) => {
      const { toolName, args } = named.get(one.toolCallId) ?? one;
      const program = one.result === undefined ? null : calculatedFor({ toolName: String(toolName), args, result: one.result });
      const result = program ? withoutWithheldResult(program, one.result) : one.result;
      if (result === one.result) return one;
      changed = true;
      if (program && gaveCredit(program.slug, one.result)) held.add(turns[i]);
      return { ...one, result };
    };
    return withParts(message, (part) =>
      part.type === "tool-invocation" ? { ...part, toolInvocation: call(fields(part.toolInvocation)) } : part.type === "tool-result" ? call(part) : part, call);
  });
  if (held.size === 0) return changed ? cut : messages;
  return cut.map((message, i) => {
    if (message.role !== "assistant") return message;
    const text = (words: string) => {
      const kept = words.split("\n").filter((line) => !(REASONS.credits.words.test(line) && (held.has(turns[i]) || DOLLARS.test(line)))).join("\n");
      return kept.trim() || !words.trim() ? kept : REASONS.credits.answer;
    };
    const rest = withParts(message, (part) => (part.type === "text" && typeof part.text === "string" ? { ...part, text: text(part.text) } : part));
    return typeof rest.content === "string" ? { ...rest, content: text(rest.content) } : rest;
  });
}

/** The message with each of its parts, and of the calls beside them, changed. */
function withParts<M extends ChatMessage>(message: M, part: (one: Record<string, unknown>) => object, call = (one: Record<string, unknown>): object => one): M {
  const { content, parts, toolInvocations } = message;
  return {
    ...message,
    ...(Array.isArray(content) && { content: list(content).map(part) }),
    ...(Array.isArray(parts) && { parts: list(parts).map(part) }),
    ...(Array.isArray(toolInvocations) && { toolInvocations: list(toolInvocations).map(call) }),
  };
}

/** The history without results of a paused program, and the tool calls that
 *  remain in it. A turn with a paused State's SNAP is replaced whole by the
 *  reply, its tool results included: "what was my amount again?" needs no tool,
 *  so the refusal there wouldn't stop it. Later turns that state an amount
 *  without a calculation of their own repeat it, and go too. */
export function withoutPausedResults<M extends ChatMessage>(open: readonly M[]): { messages: M[]; outcomes: ToolOutcome[] } {
  const messages = withoutWithheld(withoutCash(open));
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
    if (calculated) reply = [...new Set(calls.flatMap((call) => pausedResult(call) ?? []))].map(pausedReply).join("\n\n") || null;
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

/** Whether a text holds these words already, with or without their links. */
function holds(text: string, words: string): boolean {
  const [all, one] = [text, words].map((value) => value.replaceAll("\u2019", "'").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1"));
  return all.includes(one) || Object.values(REASONS).some(({ answer, reply }) => answer === words && all.includes(reply));
}

/** The same for a sentence under a SNAP result, in bold or over two lines too. */
function holdsNote(text: string, words: string): boolean {
  const [all, one] = [text, words].map((value) => value.replaceAll("\u2019", "'").replaceAll("**", "").replace(/\s+/g, " "));
  return all.includes(one);
}

/** What the tools return in place of a SNAP result for the other States
 *  (snap-household.ts, snap-members.ts, snap-undetermined.ts). */
const SNAP_REFUSALS = new Set([
  "household_facts_missing", "age_contradicts_answer", "care_costs_contradict_answer", "energy_aid_missing", "fact_missing", "student_facts_missing", "members_missing", "snap_not_determined",
]);
const MEMBER_REFUSAL = "member_cannot_get_snap";
/** The question on an age or a disability, for the assistant to correct or for the visitor to answer. */
const AGE = "age_contradicts_answer";
/** The questions for a fact that a stated one needs: no amount of that program stands beside one in its answer. */
const WAITS = new Set(["care_costs_contradict_answer", "energy_aid_missing", "fact_missing"]);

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
    const barred = new Map<string, string>();
    /** Programs whose question (WAITS) stands for the rest of the answer. */
    const asked = new Set<string>();
    /** Refusals that a later call of the answer can correct, until it gives a result. */
    const uncorrected = new Map<string, string>();
    /** Programs with a SNAP result in this chat, and in this answer. */
    const calculated = new Set(history.flatMap((outcome) => snapResultFor(outcome) ?? []));
    const given: Array<Given & { program: string }> = [];
    const refused = new Set<string>();
    /** On SNAP's first month: a tool withheld it in this answer, a result for it
     *  was calculated, and so was one for a full month. */
    const month = { withheld: false, first: false, full: false };
    let [wrote, smallerAllowance, benefit] = [false, false, false];
    let closing: TextStreamPart<TOOLS> | undefined;
    let held = "";
    let sent = "";
    const note = (outcome: ToolOutcome) => {
      outcomes.push(outcome);
      for (const slug of refusedIn(outcome)) paused.add(slug);
      for (const reason of withheldIn(outcome)) refused.add(reason);
      const { kind, program, error, taken_as_given, not_calculated, name, value, outputs, until_corrected, after_refusal } = fields(outcome.result);
      if (kind === MEMBER_REFUSAL && until_corrected) uncorrected.set(String(program), String(error));
      else if (kind === MEMBER_REFUSAL) barred.set(String(program), String(error));
      if (SNAP_REFUSALS.has(String(kind))) refusals.set(String(program), String(error));
      // An income tax waits for the taxable income, beside another result of the
      // same call too. Once a call of the answer gave a result that rests on it,
      // there's nothing to ask.
      const question = kind === TAXABLE_INCOME_MISSING ? error : fields(not_calculated).question;
      const tax = String(fields(outcome.args).program);
      if (question) refusals.set(tax, String(question));
      else if ([{ name }, ...list(outputs)].some((one) => restsOnTaxableIncome(tax, String(one.name)))) calculated.add(tax);
      // The tools wait for this question, so it's shown after a result too.
      if (kind === "household_facts_missing" || kind === AGE || WAITS.has(String(kind))) calculated.delete(String(program));
      if (WAITS.has(String(kind))) {
        asked.add(String(program));
        given.splice(0, given.length, ...given.filter((one) => one.program !== program));
      }
      const slug = snapResultFor(outcome);
      if (slug && asked.has(slug)) return;
      if (slug) calculated.add(slug);
      if (slug && !(typeof name === "string" && isOtherResult(getProgram(slug)!, name))) {
        uncorrected.delete(slug);
        // A fuller call was looked at by itself, and gave a result.
        if (after_refusal) barred.delete(slug);
      }
      if (taken_as_given) given.push({ ...(taken_as_given as Given), program: slug ?? "" });
      const { facts_applied } = fields(fields(outcome.result).applied);
      if (facts_applied && calculatedFor(outcome)?.slug === "us-ca-snap") {
        if (name === undefined || THE_BENEFIT.test(String(name))) benefit = true;
        else if (fields(facts_applied)[HEATING] !== true && WITH_UTILITIES.has(String(name))) smallerAllowance = true;
      }
      if (slug) {
        if (not_calculated) month.withheld = true;
        if ([{ name, value }, ...list(outputs)].some((o) => FIRST_MONTH_RESULT.test(String(o.name)) && typeof o.value === "number")) month.first = true;
        const { result = "", facts = "" } = (taken_as_given ?? {}) as Partial<Given>;
        if (result.startsWith("$") && FIRST_MONTH_FACT.test(facts)) month.first = true;
        else if (result.startsWith("$") && result !== "$0") month.full = true;
      }
    };
    /** The results whose reply ends the answer: a tool refused one in it. The line
     *  under a federal tax says it for all of them. */
    const withheld = () => (creditsLine(outcomes) ? [] : Object.keys(REASONS).filter((reason) => refused.has(reason)));
    /** The refusals to show. Once the chat has a result for a program, only a
     *  paused State's, a member's and the question are; the model reads the
     *  others. */
    const shown = () => [
      ...[...paused].map(pausedReply),
      ...new Set([...barred.values(), ...uncorrected.values()]),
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
      // Only the reply on cash assistance stays beside it, also without a tool call.
      const stands = (one: ToolOutcome) => (calculatedFor(one) !== null && !asked.has(snapResultFor(one) ?? "")) || list(fields(one.result).other_results).length > 0;
      if (replies.length > paused.size && !outcomes.some(stands)) {
        const written = Object.keys(PAUSED_PROGRAMS).filter((slug) => !isSnapSlug(slug)).map(pausedReply).filter((reply) => text.includes(reply) && !sent.includes(reply));
        text = written.join("\n\n");
      }
      if (withheld().length > 0 && !outcomes.some(calculatedFor)) {
        text = text.split("\n").filter((line) => !(DOLLARS.test(line) && Object.values(REASONS).some(({ words }) => words.test(line)))).join("\n");
      }
      for (const reply of new Set(replies)) {
        if (sent.includes(reply)) text = text.replace(reply, "");
        else if (atEnd && !text.includes(reply)) text = [reply, text].filter((t) => t.trim()).join("\n\n");
      }
      if (atEnd && month.withheld && !month.first && (sent + text).trim()) {
        const whole = (sent + text).replaceAll("\u2019", "'");
        const sentences = [FIRST_MONTH_REASON, FIRST_MONTH_OFFICE, ...(month.full ? [FULL_MONTH_ONLY] : [])].filter((sentence) => !whole.includes(sentence));
        if (sentences.length > 0) text = `${text.trimEnd()}\n\n${sentences.join(" ")}`;
      }
      // With several lines each keeps its sentence: the assistant's may be about another.
      if (atEnd && new Set(given.map((one) => one.facts)).size === 1) {
        given.forEach((one, i) => { given[i] = { ...one, printed_notes: one.printed_notes?.filter((words) => !holdsNote(sent + text, words)) }; });
      }
      if (atEnd && given.length > 0 && (sent + text).trim()) text = `${text.trimEnd()}\n\n${givenLines(given, (words) => holdsNote(sent + text, words))}`;
      const ends = atEnd ? [...((sent + text).trim() ? [incomeLine(outcomes), creditsLine(outcomes)] : []), ...withheld().map((reason) => REASONS[reason].answer)] : [];
      for (const words of ends) if (words && !holds(sent + text, words)) text = `${text.trimEnd()}\n\n${words}`.trimStart();
      if (text.trim() === "") return "";
      if (sent && !/\s$/.test(sent) && !/^\s/.test(text)) text = `\n\n${text}`;
      sent += text;
      return text;
    };
    return withShortReplies<TOOLS>(withYearSentence<TextStreamPart<TOOLS>, TOOLS>(new TransformStream<TextStreamPart<TOOLS>, TextStreamPart<TOOLS>>({
      transform(part, controller) {
        if (part.type === "text-delta") {
          wrote ||= part.textDelta.trim() !== "";
          if ((aboutSnap && given.length === 0) || paused.size > 0 || refusals.size > 0 || barred.size > 0 || uncorrected.size > 0 || withheld().length > 0) held += part.textDelta;
          else {
            sent += part.textDelta;
            controller.enqueue(part);
          }
          return;
        }
        if (part.type === "tool-result") note(part as unknown as ToolOutcome);
        if (part.type === "step-finish" || part.type === "finish" || part.type === "error") {
          const last = part.type === "finish" || (part.type === "step-finish" && part.finishReason !== "tool-calls");
          // What names a withheld result waits for the end, so that no reply and no
          // break comes between two pieces of it.
          const between = part.type === "step-finish" && !last;
          const text = between && withheld().length > 0 ? "" : release(last);
          if (text) controller.enqueue({ type: "text-delta", textDelta: text });
          if (last) given.length = 0;
        }
        // With the sentence to come, the closing event waits for the last text.
        if (part.type === "finish" && wrote && smallerAllowance && !benefit) closing = part;
        else controller.enqueue(part);
      },
      flush(controller) {
        const text = release(true);
        if (text) controller.enqueue({ type: "text-delta", textDelta: text });
        if (!closing) return;
        // Text of its own: what stands before it isn't touched.
        if (sent.trim()) controller.enqueue({ type: "text-delta", textDelta: `\n\n${SMALLER_ALLOWANCE}` });
        controller.enqueue(closing);
      },
    })));
  };
}

/** A part that the visitor sees at once, while the text of the answer waits. */
const PASSED = "passed";

/** An answer in which a tool refused one of the other results (SHORT_REPLIES).
 *
 * From the first such refusal on, all text waits until the answer is complete; the
 * calls still show at once. Then it's decided once, for the whole answer:
 * - If another call gave a result, the answer is written as if the tool had given the
 *   refused result too.
 * - If none did, it's written as if nobody had asked for the refused result. Two
 *   sentences between which only such a call stood are paragraphs of their own, so
 *   that a line taken out for a credit doesn't take the other one with it.
 * The replies come after that, once each. What was written before the refusal stays,
 * and an answer without one goes through as it comes. */
function withShortReplies<TOOLS extends ToolSet>(answer: TransformStream<TextStreamPart<TOOLS>, TextStreamPart<TOOLS>>): TransformStream<TextStreamPart<TOOLS>, TextStreamPart<TOOLS>> {
  type Part = TextStreamPart<TOOLS>;
  const outcomes: ToolOutcome[] = [];
  const reasons = new Set<string>();
  /** What came since the first refusal. `shown`: it went out at once. `refusedAlone`: the
   *  end of a step in which every call was refused. */
  let waiting: Array<{ part: Part; shown: boolean; refusedAlone: boolean }> = [];
  let complete = false;
  /** Copies of parts that went out at once: the code above reads them, and they stop after it. */
  const copies = new WeakSet<object>();
  /** The running step: its text, whether a call gave something else than such a refusal, and whether one was refused. */
  let [words, other, refused] = ["", false, false];
  const write = (out: TransformStreamDefaultController<Part>) => {
    complete = true;
    let between = false;
    const beside = outcomes.some((one) => calculatedFor(one) || list(fields(one.result).other_results).length > 0);
    const year = outcomes.some((one) => fields(one.result).calculated_year !== undefined);
    const again = (copy: object) => {
      copies.add(copy);
      out.enqueue(copy as Part);
    };
    for (const { part, shown, refusedAlone } of waiting) {
      if (!beside && refusedAlone) between = true;
      else if (part.type === "tool-result") {
        const outcome = part as unknown as ToolOutcome;
        const result = beside ? asGiven(outcome, year) : withoutRefused(fields(outcome.result));
        if (result) again({ ...part, result });
      } else if (shown) {
        if (part.type === "step-finish") words = "";
        again({ ...part });
      } else if (part.type === "text-delta" && part.textDelta) {
        const apart = between && /[.!?:][^\s\w]*$/.test(words) && /^\S/.test(part.textDelta);
        between = false;
        words += part.textDelta;
        out.enqueue(apart ? { ...part, textDelta: `\n\n${part.textDelta}` } : part);
      } else out.enqueue(part);
    }
    waiting = [];
  };
  const before = new TransformStream<Part, Part>({
    transform(part, out) {
      if (part.type === "tool-result") {
        const outcome = part as unknown as ToolOutcome;
        outcomes.push(outcome);
        for (const reason of withheldIn(outcome)) if (SHORT_REPLIES[reason]) reasons.add(reason);
        if (withoutRefused(fields(outcome.result)) === null) refused = true;
        else other = true;
      }
      const refusedAlone = part.type === "step-finish" && part.finishReason === "tool-calls" && refused && !other;
      if (part.type === "step-finish") [other, refused] = [false, false];
      if (reasons.size === 0 || complete) {
        if (part.type === "text-delta") words += part.textDelta;
        else if (part.type === "step-finish") words = "";
        out.enqueue(part);
        return;
      }
      const last = part.type === "finish" || part.type === "error" || (part.type === "step-finish" && part.finishReason !== "tool-calls");
      const shown = !last && part.type !== "text-delta";
      waiting.push({ part, shown, refusedAlone });
      if (last) write(out);
      else if (shown) out.enqueue({ type: PASSED, part } as unknown as Part);
    },
    flush(out) {
      if (!complete) write(out);
    },
  });
  let sent = "";
  let closing: Part | undefined;
  const after = new TransformStream<Part, Part>({
    transform(part, out) {
      const { type, part: passed } = part as unknown as { type: string; part: Part };
      if (type === PASSED) out.enqueue(passed);
      else if (copies.has(part)) return;
      else if (part.type === "finish" && reasons.size > 0) closing = part;
      else {
        if (part.type === "text-delta") sent += part.textDelta;
        out.enqueue(part);
      }
    },
    flush(out) {
      for (const [reason, reply] of Object.entries(SHORT_REPLIES)) {
        if (!reasons.has(reason) || holds(sent, reply)) continue;
        const textDelta = sent ? `\n\n${reply}` : reply;
        sent += textDelta;
        out.enqueue({ type: "text-delta", textDelta });
      }
      if (closing) out.enqueue(closing);
    },
  });
  return { writable: before.writable, readable: before.readable.pipeThrough(answer).pipeThrough(after) };
}

const isShort = (one: Record<string, unknown>) => one.kind === "result_withheld" && Boolean(SHORT_REPLIES[String(one.reason)]);

/** A call's result without the refusals of those results, or null if nothing else is in it. */
function withoutRefused(result: Record<string, unknown>): Record<string, unknown> | null {
  const { extra_outputs_errors, ...rest } = result;
  const errors = list(extra_outputs_errors).filter((one) => !isShort(one));
  if (isShort(result)) return errors.length > 0 ? { error: result.error, extra_outputs_errors: errors } : null;
  return errors.length === list(extra_outputs_errors).length ? result : { ...rest, ...(errors.length > 0 && { extra_outputs_errors: errors }) };
}

/** A call's result as if the tool had given those results: without their values, which
 *  nothing above reads. `year`: whether another result of the answer is an
 *  income tax for the last year that the rules have; the sentence on that year then
 *  stands where it would with these results. */
function asGiven({ args, result: from }: ToolOutcome, year: boolean): Record<string, unknown> {
  const result = fields(from);
  const refused = list(result.extra_outputs_errors).filter(isShort);
  const rest = withoutRefused(result);
  if (rest === result) return result;
  const { program: slug, output: ref, period } = fields(args) as { program?: string; output?: string; period?: string };
  const program = getProgram(String(slug));
  const output = program?.outputs.find((o) => o.name === ref || (o.id !== null && o.id === ref));
  const given = refused.map(({ name }) => ({ name }));
  const ofYear = year && program ? periodFor(program, period, output).year : undefined;
  const errors = rest?.extra_outputs_errors === undefined ? {} : { extra_outputs_errors: rest.extra_outputs_errors };
  if (isShort(result)) return { program: slug, ...(ref === undefined ? { outputs: given } : { name: output?.name }), ...errors, ...ofYear };
  // The question for the taxable income stood beside them.
  if (result.kind === TAXABLE_INCOME_MISSING) return { program: slug, outputs: given, not_calculated: { question: result.error }, ...errors, ...ofYear };
  return "error" in result ? rest! : { ...rest, outputs: [...list(result.outputs), ...given] };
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
