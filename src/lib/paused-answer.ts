/**
 * The server streams ordinary answers with their program disclosures.
 * Beside a SNAP refusal it shows only the app's reasons and standing results.
 * Earlier unavailable results are removed before the model reads the chat.
 * After all of this come the replies on the other results that no tool gives
 * (SHORT_REPLIES), once each. They change nothing that stands before them.
 * Once under the SNAP amounts of an answer it says that they're for a full month.
 */
import type { StreamTextTransform, TextStreamPart, ToolSet } from "ai";

import { callOf, keyOf, monthOf, refusedProgram, resultLines } from "./beside-refusal";
import { getProgram } from "./catalog";
import { readyQuestion } from "./copy";
import { withYearSentence, yearSentence } from "./last-year";
import { benefitsIn, FIRST_MONTH_OFFICE, FIRST_MONTH_REASON, restsOnTaxableIncome, TAXABLE_INCOME_MISSING } from "./missing-number";
import { isPaused, isSnapSlug, pausedReply, pausedSnapOf, pausedStatesIn } from "./paused-programs";
import { THE_BENEFIT } from "./snap-cases";
import { givenLines, type Given } from "./snap-given";
import { isOtherResult } from "./snap-member-facts";
import { isTableValue, type ChatTurn } from "./snap-household";
import { homeLabel, sameHome } from "./snap-members";
import { ASK_AGES, readyHistory, WITHOUT_AGES } from "./snap-questions";
import { STATE_NAMES } from "./state-names";
import { creditsLine, gaveCredit, incomeLine, REASONS, SHORT_REPLIES, withoutWithheldResult } from "./withheld-results";

const SNAP = /\b(snap|food[- ]?stamps?|food (assistance|benefits?)|nutrition assistance|calfresh|ebt)\b/i;
/** Cash assistance in an earlier answer, by the names of the States' programs. */
const CASH_NAMES = /\b(tanf|calworks|cash (assistance|aid)|temporary family assistance|colorado works|tca|atap|tfa|fep)\b/i;
/** A result for a first month: by its name, or by the facts it took as given. */
const FIRST_MONTH_RESULT = /(initial_month|first_month|prorated).*(allotment|benefit_level)/;
const FIRST_MONTH_FACT = /initial (application )?month: yes/;
const DOLLARS = /\$\s?\d|\b\d[\d,.]*\s?(dollars|usd|bucks)\b/i;

/** Any number, or an amount in words. */
const NUMBER = /\d|\b(?:dollars?|bucks)\b/i;
/** An amount of money, also in Spanish. */
const MONEY = /\$\s?\d|\b(?:dollars?|bucks|usd|d[oó]lares)\b|\d\s*(?:(?:a|per) month|\/\s*mo(?:nth)?\b|monthly|al mes|por mes)\b/i;
/** A text as it's checked: with plain hyphens and spaces, and without dashes, bold type and web addresses. */
const plain = (text: string) => text.replace(/[\u2010-\u2013]/g, "-").replace(/[^\S\n]|[\u2014\u2015]/g, " ").replace(/[*_`]/g, "")
  .replace(/(?:https?:\/\/|\bwww\.)\S+|\b[\w-]+(?:\.[\w-]+)*\.(?:com|edu|gov|net|org|us)\b\S*/gi, " ");
/** A number to call or text for help: a telephone number, also with letters in it, the short number of "Text HOME to 741741", and 988, 911 or 2-1-1. */
const HELP_NUMBER = new RegExp([
  String.raw`(?<![$\d.,-]|\$ )(?:\+?1[-. ]?)?\(?\d{3}\)?[-. ]?\d{3}[-. ]?\d{4}(?!\d)`,
  String.raw`(?<![$\d.,-]|\$ )(?:1[-. ]\(?8\d\d\)?[-. ]|\(8\d\d\) ?|8\d\d-)(?=[a-z\d-]*[a-z])[a-z\d-]{4,12}(?: ?\(\d{4}\))?`,
  String.raw`(?<=\b(?:text|env[ií]|sms)[^.!?\n]{0,40})(?<![$\d.,-])(?:\d{5,6}|\d{3}-\d{3})(?![\d%]|[.,-]\d)`,
  String.raw`(?<![$\d.,-]|\$ |\b(?:gets?|receives?)(?: about| around| roughly)? )(?:988|[9723]11|9-8-8|[9723]-1-1)(?![\d%]|[.,-]\d|\s*(?:in|of) (?:snap|calfresh|food|benefits?))`,
].join("|"), "gi");
/** What often stands beside one, and is no amount either. */
const BESIDE_HELP = /\b24\/7\b|\b24[- ]hours?\b|\b7 days a week\b|\b365 days a year\b|\b(?:press(?:ing)?|option) \d\b/gi;
const hasNumber = (text: string) => MONEY.test(plain(text)) || NUMBER.test(plain(text).replace(HELP_NUMBER, " ").replace(BESIDE_HELP, " "));
/** The sentences of a text with such a number that name no money: they always go out. A sentence ends before a capital letter or 988, 911 or 2-1-1, not after "7 a.m.". */
const helpIn = (text: string) => text.split(/\n+|(?<=[.!?]["')*_]*)\s+(?=["'(*_¿¡]*(?:\p{Lu}|(?:988|[9723]11|9\W8\W8|[9723]\W1\W1)\b))/u).map((sentence) => sentence.trim())
  .filter((sentence) => plain(sentence).search(HELP_NUMBER) >= 0 && !MONEY.test(plain(sentence)) && !readyQuestion(sentence)).join("\n\n");
/** Somebody can be in danger. */
const urgent = (text: string) => /(?<![\d-])(?:988|911|9-8-8|9-1-1)(?!-?\d)/.test(plain(text));
/** In place of a text with a number in it, where nothing was calculated with the newest answer yet. */
export const NOT_YET = "I haven't calculated the amount of SNAP yet. Please ask me for it again.";
/** In place of a third time the same question. */
export const UNANSWERED = "I can't give an amount of SNAP for this household yet. The question above still needs one of its answers.";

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
  return outcome.toolName === "lookup_value" && isTableValue(program, String(fields(outcome.result).name)) ? null : program.slug;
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

/** The tool calls of an assistant's message. A core message has their results in another one. */
const callsIn = (message: ChatMessage, results: ReadonlyMap<unknown, unknown>) =>
  [
    ...list(message.toolInvocations),
    ...partsOf(message).flatMap((part) => {
      if (part.type === "tool-invocation") return [fields(part.toolInvocation)];
      return part.type === "tool-call" ? [{ ...part, result: results.get(part.toolCallId) }] : [];
    }),
  ].map((call) => ({ toolCallId: call.toolCallId, toolName: String(call.toolName), args: call.args, result: call.result }));
const resultsIn = (messages: readonly ChatMessage[]) =>
  new Map(messages.filter((m) => m.role === "tool").flatMap(partsOf).map((part) => [part.toolCallId, part.result] as const));

/** What the visitor and the app wrote, as they stood on the page, and the SNAP calls behind it. */
export function chatTurns(messages: readonly ChatMessage[]): ChatTurn[] {
  const results = resultsIn(messages);
  return messages.flatMap((m): ChatTurn[] => {
    if (m.role !== "user" && m.role !== "assistant") return [];
    // The page sends each call twice, among the parts and beside them.
    const own = m.role === "user" ? [] : callsIn(m, results).filter(({ toolCallId }, i, all) => toolCallId === undefined || all.findIndex((one) => one.toolCallId === toolCallId) === i);
    const calls = own.filter(({ args }) => getProgram(String(fields(args).program))?.program_id === "snap").map(({ args, result }) => ({ args, result }));
    return [{ role: m.role, text: messageText(m), ...(calls.length > 0 && { calls }) }];
  });
}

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
  const results = resultsIn(messages);
  const dropped = new Set<unknown>();
  const outcomes: ToolOutcome[] = [];
  let reply: string | null = null;
  const cleaned = messages.map((message): M => {
    if (message.role !== "assistant") return message;
    const calls = callsIn(message, results);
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
/** The tools wait for an answer to these, whatever a later call says. */
const WAITS = new Set(["care_costs_contradict_answer", "energy_aid_missing", "fact_missing"]);

/** Disclosures use the order in REASONS, independent of tool completion order.
 * The line under a federal tax covers both withheld results. */
function disclosures(outcomes: ToolOutcome[]) {
  const paused = new Set(outcomes.flatMap(refusedIn));
  const withheld = new Set(outcomes.flatMap(withheldIn));
  const taxes = new Map<string, string>();
  const calculated = new Set<string>();
  for (const one of outcomes) {
    const { kind, error, not_calculated, name, outputs } = fields(one.result);
    const tax = String(fields(one.args).program);
    const question = kind === TAXABLE_INCOME_MISSING ? error : fields(not_calculated).question;
    if (question) taxes.set(tax, String(question));
    else if ([{ name }, ...list(outputs)].some((o) => restsOnTaxableIncome(tax, String(o.name)))) calculated.add(tax);
  }
  const credits = creditsLine(outcomes);
  const reasons = credits ? [] : Object.keys(REASONS).filter((reason) => withheld.has(reason)).map((reason) => REASONS[reason].answer);
  return {
    hold: paused.size > 0 || taxes.size > 0 || reasons.length > 0,
    replies: [...paused].map(pausedReply),
    taxQuestions: [...taxes].flatMap(([slug, words]) => calculated.has(slug) ? [] : [words]),
    reasons,
    credits,
    income: incomeLine(outcomes, [...withheld].some((reason) => SHORT_REPLIES[reason])),
  };
}

/** Format the ordinary stream in order, so the year follows any preamble and
 * a reader stopping at an error has already received the preceding words. */
function ordinaryAnswer<TOOLS extends ToolSet>() {
  type Part = TextStreamPart<TOOLS>;
  type Out = TransformStreamDefaultController<Part>;
  const outcomes: ToolOutcome[] = [];
  let notices = disclosures(outcomes);
  const given: Given[] = [];
  let smallerAllowance = false;
  let benefit = false;
  let wrote = false;
  let held = "";
  let sent = "";
  const note = (one: ToolOutcome) => {
    outcomes.push(one);
    notices = disclosures(outcomes);
    const result = fields(one.result);
    const { taken_as_given, name } = result;
    if (taken_as_given) given.push({ ...taken_as_given as Given });
    const { facts_applied } = fields(result.applied);
    if (facts_applied && calculatedFor(one)?.slug === "us-ca-snap") {
      if (name === undefined || THE_BENEFIT.test(String(name))) benefit = true;
      else if (fields(facts_applied)[HEATING] !== true && WITH_UTILITIES.has(String(name))) smallerAllowance = true;
    }
  };
  const release = (out: Out, last: boolean) => {
    const { replies, taxQuestions, reasons, credits, income } = notices;
    let text = held;
    held = "";
    if (taxQuestions.length && !outcomes.some(calculatedFor)) text = "";
    if (reasons.length && !outcomes.some(calculatedFor)) {
      text = text.split("\n").filter((line) => !(DOLLARS.test(line) && Object.values(REASONS).some(({ words }) => words.test(line)))).join("\n");
    }
    for (const words of new Set([...replies, ...taxQuestions])) {
      if (sent.includes(words)) text = text.replace(words, "");
      else if (last && !text.includes(words)) text = [words, text].filter((t) => t.trim()).join("\n\n");
    }
    if (last && given.length && (sent + text).trim()) {
      const said = (words: string) => holdsNote(sent + text, words);
      if (new Set(given.map((one) => one.facts)).size === 1) {
        for (const one of given) one.printed_notes = one.printed_notes?.filter((words) => !said(words));
      }
      text = `${text.trimEnd()}\n\n${givenLines(given, said)}`;
      // The longer one, of a call that named the month of the application, has the other in it.
      for (const words of given.flatMap(({ full_month }) => full_month ?? []).sort((a, b) => b.length - a.length)) if (!said(words)) text += `\n\n${words}`;
    }
    if (last) {
      const ends = [...((sent + text).trim() ? [income, credits] : []), ...reasons];
      for (const words of ends) if (words && !holds(sent + text, words)) text = `${text.trimEnd()}\n\n${words}`.trimStart();
    }
    if (!text.trim()) return;
    if (sent && !/\s$/.test(sent) && !/^\s/.test(text)) text = `\n\n${text}`;
    sent += text;
    out.enqueue({ type: "text-delta", textDelta: text });
  };
  let done = false;
  const finish = (out: Out) => {
    if (done) return;
    done = true;
    release(out, true);
    if (wrote && smallerAllowance && !benefit && sent.trim()) out.enqueue({ type: "text-delta", textDelta: `\n\n${SMALLER_ALLOWANCE}` });
  };
  return withYearSentence<Part, TOOLS>(new TransformStream<Part, Part>({
    transform(part, out) {
      if (part.type === "text-delta") {
        wrote ||= part.textDelta.trim() !== "";
        if (notices.hold) held += part.textDelta;
        else {
          sent += part.textDelta;
          out.enqueue(part);
        }
        return;
      }
      if (part.type === "tool-result") note(part as unknown as ToolOutcome);
      if (part.type === "finish" || (part.type === "step-finish" && part.finishReason !== "tool-calls")) finish(out);
      else if (part.type === "error" || (part.type === "step-finish" && !notices.reasons.length)) release(out, false);
      out.enqueue(part);
    },
    flush: finish,
  }));
}

/** Holds the text of a chat on SNAP until the answer ends: a later step can refuse
 * even after a successful calculation for another household. */
export function answerStream<TOOLS extends ToolSet>(chat: readonly ChatTurn[]): StreamTextTransform<TOOLS> {
  const aboutSnap = !chat.some((turn) => turn.role === "user") || chat.some((turn) => !!turn.calls?.length || (turn.role === "user" && SNAP.test(turn.text)));
  const { pending: open, answers } = readyHistory(chat);
  const unused = answers.some(({ waits, figure }) => waits && !figure);
  const pending = open?.figure ? undefined : open;
  return () => {
    type Part = TextStreamPart<TOOLS>;
    type Out = TransformStreamDefaultController<Part>;
    const outcomes: ToolOutcome[] = [];
    /** What was refused in this answer, or asked, the newest of a household first. Each stands until a later result settles it. What was calculated before counts for nothing. */
    const questions: ToolOutcome[] = [];
    /** Whether a call is for the household and the month of an earlier one, which can have left out an age or the size. */
    const sameCase = (one: ToolOutcome, was: ToolOutcome) => monthOf(one) === monthOf(was) && sameHome(callOf(one), callOf(was));
    const barred = new Map<string, ToolOutcome>();
    const figures = new Map<string, ToolOutcome>();
    const months = new Map<string, { withheld: boolean; first: boolean }>();
    let year = "";
    let paused = false;
    let snapResult = false;
    const note = (one: ToolOutcome) => {
      outcomes.push(one);
      const result = fields(one.result);
      if (!year && result.calculated_year) year = yearSentence(Number(result.calculated_year));
      paused ||= refusedIn(one).some(isSnapSlug);
      if (getProgram(String(fields(one.args).program))?.program_id !== "snap") return;
      snapResult ||= calculatedFor(one) !== null;
      const { kind, taken_as_given, not_calculated, name, value, outputs, after_refusal } = result;
      const key = keyOf(one);
      // Another refusal or question for the household comes after the ages were sent, so they aren't missing any more.
      if (kind === MEMBER_REFUSAL || SNAP_REFUSALS.has(String(kind))) questions.splice(0, questions.length, ...questions.filter((was) => ![ASK_AGES, WITHOUT_AGES].includes(String(fields(was.result).error)) || !sameCase(one, was)));
      if (kind === MEMBER_REFUSAL) {
        barred.set(JSON.stringify([refusedProgram(one) ?? key, result.error, !!result.until_corrected]), one);
      }
      if (SNAP_REFUSALS.has(String(kind))) {
        const at = questions.findIndex((was) => sameCase(one, was) || sameCase(was, one));
        questions.splice(at < 0 ? questions.length : at, 0, one);
      }
      for (const skipped of [result, ...list(result.extra_outputs_errors)]) {
        if (skipped.figure_only) figures.set(key + String(skipped.error), { ...one, result: skipped });
      }
      const slug = snapResultFor(one);
      if (slug && !isOtherResult(getProgram(slug)!, String(name))) {
        // Where nobody could tell who gets SNAP, only an amount settles it.
        const settles = (was: string) => !WAITS.has(was) && (was !== "snap_not_determined" || benefitsIn(one.result).length > 0);
        questions.splice(0, questions.length, ...questions.filter((was) => !settles(String(fields(was.result).kind)) || !sameCase(one, was)));
        for (const [scope, was] of barred) if (refusedProgram(was) === slug && (after_refusal || fields(was.result).until_corrected)) barred.delete(scope);
      }
      if (!slug) return;
      const month = months.get(key) ?? { withheld: false, first: false };
      months.set(key, month);
      if (not_calculated) month.withheld = true;
      if ([{ name, value }, ...list(outputs)].some((o) => FIRST_MONTH_RESULT.test(String(o.name)) && typeof o.value === "number")) month.first = true;
      const { result: amount = "", facts = "", full_month } = (taken_as_given ?? {}) as Partial<Given>;
      if (!full_month && amount.startsWith("$") && FIRST_MONTH_FACT.test(facts)) month.first = true;
    };
    /** What the assistant wrote itself. Where that has a number in it or the question, a part of it could mislead, and only its sentences with a number for help stay. */
    const words = () => (hasNumber(own) || readyQuestion(own) ? helpIn(own) : own.trim());
    const fixedAnswer = () => {
      const refused = [...questions, ...barred.values()];
      const missing = [...months.values()].filter((month) => month.withheld && !month.first);
      const { replies, reasons, taxQuestions, credits, income } = disclosures(outcomes);
      const results = () => [...resultLines(outcomes, refused), income, credits, ...reasons];
      /** The assistant's words and the app's, which it doesn't say twice. */
      const together = (text: string, parts: ReadonlyArray<string | null>) => [...new Set([text, ...parts.filter((one) => one && !(text && holds(text, one)))])].filter(Boolean).join("\n\n");
      if (refused.length || figures.size || missing.length || paused) {
        // The assistant calculated again while the question is open. What it says on something else stays.
        const again = pending && !figures.size && !missing.length && !paused && refused.every((one) => readyQuestion(String(fields(one.result).error)) === pending.form);
        const text = again ? words() : helpIn(own);
        const fixed: string[] = [];
        // No question stands under a number for an emergency. The next calculation asks again.
        let asked = urgent(text);
        for (const one of [...refused, ...figures.values()]) {
          const words = String(fields(one.result).error);
          if (words.includes("?")) {
            if (asked) continue;
            asked = true;
          }
          fixed.push(readyQuestion(words) ? `${homeLabel(callOf(one))} — ${words}` : words);
        }
        if (missing.length) fixed.push(`${FIRST_MONTH_REASON} ${FIRST_MONTH_OFFICE}`);
        return together(text, [year, ...fixed, ...replies, ...(!asked ? taxQuestions : []), ...results()]);
      }
      // An open question, or an answer to it that nothing was calculated with, holds back the amount, never the conversation.
      // The question stands under two other answers at most. The next calculation asks again.
      if ((pending || unused) && !outcomes.some(({ result }) => benefitsIn(result).length > 0)) {
        const text = words();
        const question = !pending || urgent(text) ? "" : pending.shown < 2 ? pending.text : text ? "" : UNANSWERED;
        return together(text, [year, ...replies, ...taxQuestions, ...results(), question]) || NOT_YET;
      }
      return null;
    };
    /** The assistant's own words, and the same with what the app adds to an ordinary answer. */
    let own = "";
    const draft: string[] = [];
    const inFlight = new Set<string>();
    const holding = () => aboutSnap || inFlight.size > 0 || paused || snapResult || questions.length > 0 || barred.size > 0 || figures.size > 0;
    const release = (out: Out) => {
      for (const textDelta of draft) out.enqueue({ type: "text-delta", textDelta });
      draft.length = 0;
    };
    let done = false;
    const finish = (out: Out, interrupted = false) => {
      if (done) return;
      const fixed = fixedAnswer();
      // An error can be followed by more parts, including the normal ending.
      done = !interrupted || !!fixed;
      if (fixed) out.enqueue({ type: "text-delta", textDelta: fixed });
      else if (!interrupted && !outcomes.length && draft.length) out.enqueue({ type: "text-delta", textDelta: draft.join("") });
      else release(out);
    };
    const written = new TransformStream<Part, Part>({
      transform(part, out) {
        if (part.type === "text-delta") own += part.textDelta;
        else if (part.type === "step-finish" && own) own += "\n\n";
        out.enqueue(part);
      },
    });
    const readable = written.readable.pipeThrough(ordinaryAnswer<TOOLS>()).pipeThrough(new TransformStream<Part, Part>({
      transform(part, out) {
        if (part.type === "text-delta" && holding()) {
          draft.push(part.textDelta);
          return;
        }
        if (part.type === "tool-call" || part.type === "tool-result") {
          const call = part as unknown as ToolOutcome;
          const snap = (call.toolName === "compute" || call.toolName === "lookup_value") && isSnapSlug(String(fields(call.args).program));
          if (part.type === "tool-call" && snap) inFlight.add(part.toolCallId);
          if (part.type === "tool-result") {
            inFlight.delete(part.toolCallId);
            note(call);
          }
          if (!holding()) release(out);
        }
        if (part.type === "finish" || (part.type === "step-finish" && part.finishReason !== "tool-calls")) finish(out);
        else if (part.type === "error") finish(out, true);
        out.enqueue(part);
      },
      flush: finish,
    }));
    return withShortReplies<Part, TOOLS>({ readable, writable: written.writable });
  };
}

/** The answer as it is, and then the reply for each other result that a tool withheld
 *  in it (SHORT_REPLIES), once, unless the answer has it already. The closing event
 *  waits for them. */
function withShortReplies<IN, TOOLS extends ToolSet>(answer: TransformStream<IN, TextStreamPart<TOOLS>>): TransformStream<IN, TextStreamPart<TOOLS>> {
  const reasons = new Set<string>();
  let sent = "";
  let closing: TextStreamPart<TOOLS> | undefined;
  const readable = answer.readable.pipeThrough(new TransformStream<TextStreamPart<TOOLS>, TextStreamPart<TOOLS>>({
    transform(part, controller) {
      if (part.type === "text-delta") sent += part.textDelta;
      if (part.type === "tool-result") for (const reason of withheldIn(part as unknown as ToolOutcome)) reasons.add(reason);
      if (part.type === "finish") closing = part;
      else controller.enqueue(part);
    },
    flush(controller) {
      for (const [reason, reply] of Object.entries(SHORT_REPLIES)) {
        if (!reasons.has(reason) || holds(sent, reply)) continue;
        const textDelta = sent ? `\n\n${reply}` : reply;
        sent += textDelta;
        controller.enqueue({ type: "text-delta", textDelta });
      }
      if (closing) controller.enqueue(closing);
    },
  }));
  return { readable, writable: answer.writable };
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
