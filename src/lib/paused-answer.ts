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
 * - In an answer in which a tool refused a paused State's SNAP, a line with a
 *   SNAP word and a dollar amount is taken out. Where it refused another
 *   paused program and nothing was calculated, every line with a dollar amount
 *   is. No other answer's text is changed.
 * - Where the child tax credit is held (child-tax-credit.ts), the server
 *   writes the whole answer. So no text goes out before the answer is
 *   complete: what is sent can't be taken back, and the last call may be the
 *   one that stops the credit.
 * - Earlier results for a paused program, and those stopped-results.ts takes
 *   out, leave the history of an open chat before the model reads it
 *   (withoutPausedResults). So does a child tax credit that today's check
 *   hasn't passed.
 *
 * It reads words, not meaning: a SNAP amount the model writes from memory,
 * without a tool, still goes out. After a held child tax credit it reads the
 * digits of the next answers, and not amounts in words.
 */
import type { StreamTextTransform, TextStreamPart, ToolSet } from "ai";

import { LAST_YEAR, laterYear, noAmountsFor, numbersIn, YEARLY } from "./amount-years";
import { periodStartDate } from "./annual-updates";
import { getCatalog, getProgram } from "./catalog";
import {
  askForAll, asksForEitc, CREDIT, CREDIT_CHECK, creditAfter, creditIn, deniedIn, heldAnswer, holdsCredit, IN_WORDS, isHeld, namesAmount, NAMES_CREDIT, saysDenied, SENTENCES, TAX, type CheckedCredit,
} from "./child-tax-credit";
import { isPaused, pausedReply, pausedSnapOf } from "./paused-programs";
import { givenLines, type Given } from "./snap-given";
import { SNAP_TABLE_VALUES, type ChatTurn } from "./snap-household";
import { forVisitor } from "./spanish";
import { deductionAnswer, deductionIn, namesDeduction } from "./standard-deduction";
import { STATE_NAMES } from "./state-names";
import { activeStops, DENIED, withoutOneByOne } from "./stopped-results";

const SNAP = /\b(snap|food[- ]?stamps?|food (assistance|benefits?)|nutrition assistance|calfresh|ebt|cupones|estampillas|(asistencia|ayuda|beneficios?) (alimentari[ao]s?|nutricional|de alimentos))\b/i;
/** The ways to write an amount of money: "$303", "USD 303", "$1.2k", "303
 *  dollars", "303 a month", "303/mes". */
const FORMS = String.raw`(?:\$|\busd)\s?(\d[\d,]*(?:\.\d+)?)(k\b)?|\b(\d[\d,]*(?:\.\d+)?)\s?(?:dollars\b|d[oó]lares\b|usd\b|bucks\b|(?:(?:a|per|each|al|por|cada)\s|/\s?)(?:month|mo|year|yr|week|mes|año|semana)\b)`;
const DOLLARS = new RegExp(FORMS, "iu");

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
  const { name, outputs, applied } = fields(outcome.result);
  const { period } = fields(applied);
  const shown = [name, ...list(outputs).map((output) => output.name)];
  const start = typeof period === "string" ? periodStartDate(period) : undefined;
  const year = Number(start?.slice(0, 4) ?? 0);
  if (YEARLY.has(program.slug) && year > LAST_YEAR) return [noAmountsFor(year)];
  return activeStops(program.slug, fields(facts), list(members).map((member) => ({ facts: fields(member.facts) })), [], start)
    .filter((stop) => stop.outputs?.some((output) => shown.includes(output)))
    .map((stop) => stop.sentence);
}

/** Whether a call gave a child tax credit that today's check hasn't passed. */
function unchecked(outcome: ToolOutcome): boolean {
  const credit = creditIn(outcome.result);
  return holdsCredit(outcome) && !(credit?.check === CREDIT_CHECK && credit.state === "shown");
}

/** Words that make a chat one about the income tax. */
const TAXES = /\b(tax(es)?|eitc|eic|ctc|credits?|refunds?|irs|impuestos?|cr[eé]ditos?|reembolsos?)\b/i;

/** The history without the results that are no longer given, and the tool calls
 *  that remain in it; `calls` are all of them. `openCredit` is the sentence in
 *  place of the child tax credit, where the chat's last word on it is that it
 *  can't be given. A turn that carries one is replaced whole by the
 *  reply, tool results included: "what was my amount again?" needs no tool,
 *  so the refusal there wouldn't stop it. Later turns that state an amount
 *  without a calculation of their own repeat it, and go too. */
export function withoutPausedResults<M extends ChatMessage>(
  messages: readonly M[]
): { messages: M[]; outcomes: ToolOutcome[]; calls: ToolOutcome[]; openCredit: string | null } {
  const results = new Map(
    messages.filter((m) => m.role === "tool").flatMap(partsOf).map((part) => [part.toolCallId, part.result] as const)
  );
  const dropped = new Set<unknown>();
  const outcomes: ToolOutcome[] = [];
  const all: ToolOutcome[] = [];
  let reply: string | null = null;
  let openCredit: string | null = null;
  /** After an unchecked credit every answer without a calculation goes: it may
   *  repeat the amount in any words. */
  let strict = false;
  const said = chatTurns(messages);
  const denied = deniedIn(said) && said.some((turn) => turn.role === "user" && TAXES.test(turn.text));
  const cleaned = messages.map((message): M => {
    if (message.role !== "assistant") return message;
    const calls = [
      ...list(message.toolInvocations),
      ...partsOf(message).flatMap((part) => {
        if (part.type === "tool-invocation") return [fields(part.toolInvocation)];
        return part.type === "tool-call" ? [{ ...part, result: results.get(part.toolCallId) }] : [];
      }),
    ].map((call) => ({ toolCallId: call.toolCallId, toolName: String(call.toolName), args: call.args, result: call.result }));
    all.push(...calls);
    const credit = creditAfter(calls);
    const calculated = calls.some(calculatedFor) || credit !== null;
    // Whenever the visitor said it, an amount for either credit is gone.
    const gone = (denied || all.some(saysDenied)) && calls.some((call) => holdsCredit(call, true)) ? DENIED.sentence
      : calls.some(unchecked) && !isHeld(credit) ? SENTENCES.unchecked : null;
    if (calculated) {
      strict = gone !== null;
      reply = [...new Set([...calls.flatMap(withheldFrom), ...(gone ? [gone] : [])])].join("\n\n") || null;
    }
    if (gone) openCredit = gone;
    else if (credit) openCredit = isHeld(credit) ? credit.sentence : null;
    const without = (content: string): M => {
      for (const call of calls) dropped.add(call.toolCallId);
      const replaced: ChatMessage = { ...message, content };
      delete replaced.toolInvocations;
      if (message.parts) replaced.parts = [{ type: "text", text: content }];
      return replaced as M;
    };
    if (reply !== null && (calculated || strict || DOLLARS.test(messageText(message)))) return without(reply);
    // One call gave the credit and another one stopped it: the app wrote this
    // answer, and only the results still hold the amount.
    if (isHeld(credit) && calls.some((call) => holdsCredit(call))) return without(messageText(message));
    outcomes.push(...calls);
    return message;
  });
  return {
    messages: cleaned.flatMap((message) => {
      if (message.role !== "tool" || dropped.size === 0) return [message];
      const kept = partsOf(message).filter((part) => !dropped.has(part.toolCallId));
      return kept.length > 0 ? [{ ...message, content: kept }] : [];
    }),
    outcomes,
    calls: all,
    openCredit: denied || all.some(saysDenied) ? DENIED.sentence : openCredit,
  };
}

// -- The running answer ------------------------------------------------------

/** What the visitor reads once where a line was taken out. */
export const AMOUNT_LEFT_OUT = "I left out an amount that Axiom didn't calculate.";

const toNumber = (digits: string) => Number(digits.replace(/,/g, ""));
const figuresIn = (text: string) => [...text.matchAll(/\d[\d,]*(?:\.\d+)?/g)].map(([n]) => toNumber(n));
/** The amounts of money in a text. */
const amountsIn = (text: string) =>
  [...text.matchAll(new RegExp(FORMS, "giu"))].map(([, before, thousands, after]) => toNumber(before ?? after) * (thousands ? 1000 : 1));
/** The values in a tool's result, and the amounts in its texts. A number in a
 *  legal id isn't one. */
function valuesIn(value: unknown): number[] {
  if (typeof value === "number") return [Math.abs(value)];
  if (typeof value === "string") return /^-?\d[\d,]*(\.\d+)?$/.test(value) ? [toNumber(value.replace("-", ""))] : amountsIn(value);
  return value && typeof value === "object" ? Object.values(value).flatMap(valuesIn) : [];
}

/** The main result of a calculation, under the name of its program and rule. */
function mainResult({ args, result }: ToolOutcome): Array<[string, number]> {
  const { name, value, outputs, primary_output } = fields(result);
  const rule = String(name ?? primary_output);
  const found = name === undefined ? list(outputs).find((output) => output.name === rule)?.value : value;
  const amount = typeof found === "number" || typeof found === "string" ? Number(found) : NaN;
  return amount > 0 ? [[`${fields(args).program} ${rule}`, amount]] : [];
}

/** The amounts that a line may name beside a paused program: calculated ones, by
 *  the month and by the year, the sum of two main results, and what the visitor
 *  wrote. A difference isn't among them: tax less credits would be the final
 *  amount, which isn't given. */
function sourcedAmounts(chat: readonly ChatTurn[], calls: readonly ToolOutcome[]): ReadonlySet<number> {
  const results = calls.filter(calculatedFor);
  const main = results.flatMap(mainResult);
  const sums = main.flatMap(([rule, a], i) => main.slice(i + 1).flatMap(([other, b]) => (rule === other ? [] : [a + b])));
  const calculated = [...results.flatMap(({ result }) => valuesIn(result)), ...sums].flatMap((n) => [n, n / 12, n * 12]);
  const written = chat.filter((turn) => turn.role === "user").flatMap((turn) => figuresIn(turn.text));
  return new Set([...calculated, ...written].flatMap((n) => [Math.floor(n), Math.round(n)]));
}

/** The amounts in the legal texts of an answer. The rules of a paused program
 *  and the law of its State aren't among them. */
function legalAmounts(calls: readonly ToolOutcome[], paused: Iterable<string>): ReadonlySet<number> {
  const programs = [...paused].flatMap((slug) => getProgram(slug) ?? []);
  const holds = (id: string) => programs.some(({ jurisdiction, outputs }) =>
    id.split(":")[0] === jurisdiction || outputs.some((output) => {
      const rule = output.id?.split("#")[0];
      return rule !== undefined && (rule === id || rule.startsWith(`${id}/`) || id.startsWith(`${rule}/`));
    }));
  return new Set(calls.flatMap(({ toolName, args, result }) =>
    toolName !== "fetch_citation" || holds(String(fields(args).legal_id).split("#")[0]) ? [] : valuesIn(result).flatMap((n) => [Math.floor(n), Math.round(n)])));
}

/** Whether a line speaks of one of these paused programs: by its kind, or by
 *  its State. */
const speaksOf = (line: string, slugs: Iterable<string>) => [...slugs].some((slug) => {
  const program = getProgram(slug);
  const names = STATE_NAMES[program?.jurisdiction.slice(3) ?? ""] ?? [];
  return ASKED.some(({ kinds, words }) => program && kinds.includes(program.program_id) && words.test(line)) ||
    names.some((name) => new RegExp(`\\b${name}\\b`, "i").test(line));
});

/** What the tools return in place of a SNAP result for the other States
 *  (snap-household.ts, snap-members.ts, snap-undetermined.ts), and from
 *  stopped-results.ts the question in place of a $0 or a credit, and the
 *  sentence in place of an old amount while nobody looked up the current one. */
const REFUSALS = new Set([
  "family_facts_missing", "look_up_instead",
  "household_facts_missing", "age_contradicts_answer", "student_facts_missing", "members_missing", "snap_not_determined",
]);
const MEMBER_REFUSAL = "member_cannot_get_snap";
const STOPPED = "result_stopped";

/** For streamText's experimental_transform. The text is held until the answer
 *  is complete. `openCredit` is the one of `withoutPausedResults`. */
export function answerStream<TOOLS extends ToolSet>(
  chat: readonly ChatTurn[], history: ToolOutcome[] = [], openCredit: string | null = null
): StreamTextTransform<TOOLS> {
  const aboutSnap = chat.some((turn) => turn.role === "user" && SNAP.test(turn.text));
  return () => {
    const outcomes: ToolOutcome[] = [];
    const paused = new Set<string>();
    /** The last refusal for each program, and those for a member who can't get
     *  SNAP. */
    const refusals = new Map<string, string>();
    const barred = new Set<string>();
    /** The sentences for the results that were taken out, with their program:
     *  of a whole call, and of one that gave others. The latter by their words
     *  without what else is shown. */
    const stopped = new Map<string, string>();
    const leftOut = new Map<string, { program: string; reason: string }>();
    /** Programs with a SNAP result in this chat, or any result in this
     *  answer. */
    const calculated = new Set(history.flatMap((outcome) => snapResultFor(outcome) ?? []));
    const given: Given[] = [];
    let held = "";
    let ready = "";
    /** Whether a line with an amount of the model's own was taken out. */
    let omitted = false;
    let done = false;
    const note = (outcome: ToolOutcome) => {
      outcomes.push(outcome);
      for (const slug of refusedIn(outcome)) paused.add(slug);
      const { kind, program, error, taken_as_given, not_calculated } = fields(outcome.result);
      if (kind === STOPPED) stopped.set(String(error), String(program));
      // Only a calculation leaves something out: a description names every gap
      // that a program can have.
      const from = calculatedFor(outcome)?.slug;
      for (const { outputs, reason } of from ? list(not_calculated) : []) {
        // The check's own sentence comes from the check.
        if (creditIn(outcome.result) && Array.isArray(outputs) && outputs.includes(CREDIT)) continue;
        const key = withoutOneByOne(String(reason));
        if (!((leftOut.get(key)?.reason.length ?? 0) > String(reason).length)) leftOut.set(key, { program: from!, reason: String(reason) });
      }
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
    const shown = (about: (program: string) => boolean = () => true) => [
      ...[...paused].map(pausedReply),
      ...barred,
      ...[...stopped].flatMap(([text, program]) => (about(program) ? [text] : [])),
      ...[...refusals].flatMap(([program, text]) => (calculated.has(program) || !about(program) ? [] : [text])),
    ];
    const release = (atEnd: boolean) => {
      let text = held;
      held = "";
      const replies = shown();
      const without = (pattern: RegExp) => {
        text = text.split("\n").filter((line) => !(pattern.test(line) && DOLLARS.test(line))).join("\n");
      };
      const snapPaused = [...paused].some((slug) => getProgram(slug)?.program_id === "snap");
      if (snapPaused && given.length === 0) without(SNAP);
      // No other tool gave an amount, so none in the text has a source.
      if ([...paused].some((slug) => getProgram(slug)?.program_id !== "snap") && !outcomes.some(calculatedFor)) without(DOLLARS);
      // Beside another program's result: no line with an amount of its own,
      // one that no calculation gave and the visitor didn't write.
      if (paused.size > 0 && outcomes.some(calculatedFor)) {
        const calls = [...history, ...outcomes];
        const [sourced, legal] = [sourcedAmounts(chat, calls), legalAmounts(calls, paused)];
        // The app's own sentences, as the model repeats them, aren't lines of
        // its own: some say that a result would always be $0.
        const sentences = replies.flatMap((reply) => reply.split(/(?<=[.?!]) /));
        const lines = text.split("\n");
        const kept = lines.filter((whole) => {
          const line = sentences.reduce((rest, sentence) => rest.replaceAll(sentence, ""), whole);
          const amounts = amountsIn(line);
          const about = speaksOf(line, paused);
          if (about && IN_WORDS.test(line)) return false;
          if (amounts.length > 0 && amounts.every((n) => n === 0)) return !about && sourced.has(0);
          const own = amounts.filter((n) => n !== 0 && !sourced.has(Math.round(n)) && (about || !legal.has(Math.round(n))));
          return own.length === 0 || (own.length < amounts.length && !about);
        });
        if (kept.length < lines.length) {
          omitted = true;
          text = kept.join("\n").replace(/\n{3,}/g, "\n\n").replace(/^\n+/, "");
        }
      }
      // The question is the whole reply, unless the answer calculated something.
      if (replies.length > paused.size && !outcomes.some(calculatedFor)) text = "";
      for (const reply of new Set(replies)) {
        if (ready.includes(reply)) text = text.replace(reply, "");
        else if (atEnd && !text.includes(reply)) text = [reply, text].filter((t) => t.trim()).join("\n\n");
      }
      if (atEnd && (ready + text).trim()) {
        const assumes = outcomes.flatMap((outcome) => creditIn(outcome.result)?.assumes ?? []).at(-1);
        // The child tax credit's own assumptions name the other income already.
        const earned = outcomes.flatMap((outcome) => {
          const said = fields(fields(outcome.result).earned_income_credit).assumes;
          return typeof said === "string" ? [said] : [];
        }).at(-1);
        const either = assumes || !earned ? SENTENCES.notDenied : earned;
        const beside = [...(assumes ? [assumes] : []), ...(outcomes.some((outcome) => holdsCredit(outcome, true)) ? [either] : [])].join(" ");
        for (const reason of [...(beside ? [beside] : []), ...[...leftOut.values()].map((entry) => entry.reason)]) {
          if (![reason, withoutOneByOne(reason)].some((words) => (ready + text).includes(words))) text = [text.trimEnd(), reason].filter(Boolean).join("\n\n");
        }
      }
      if (atEnd && omitted && !(ready + text).includes(AMOUNT_LEFT_OUT)) text = [text.trimEnd(), AMOUNT_LEFT_OUT].filter(Boolean).join("\n\n");
      if (atEnd && given.length > 0 && (ready + text).trim()) text = `${text.trimEnd()}\n\n${givenLines(given)}`;
      if (text.trim() === "") return;
      if (ready && !/\s$/.test(ready) && !/^\s/.test(text)) text = `\n\n${text}`;
      ready += text;
    };
    /** The answer without a word of the model's. */
    const ownAnswer = (credit: CheckedCredit | null, sentence: string) => {
      const reasons = [...leftOut].flatMap(([words, { program }]) => (program === TAX && !/child tax credit/.test(words) ? [words] : []));
      return [...shown((program) => program !== TAX), heldAnswer(outcomes, credit, sentence, reasons, asksForEitc(chat))].join("\n\n");
    };
    /** The amounts that calculations give: this answer's, and earlier ones
     *  without an amount for the credit. */
    const known = () =>
      [...JSON.stringify([...history.filter((outcome) => !holdsCredit(outcome)), ...outcomes].filter(calculatedFor).map((outcome) => outcome.result)).matchAll(/\d+(\.\d+)?/g)].flatMap(([n]) => [Math.floor(+n), Math.round(+n)]);
    /** The visitor asks about a year whose amounts the rules don't hold yet. */
    const later = laterYear(chat);
    /** The visitor asks for the federal standard deduction, or speaks of it. */
    const deduction = deductionIn(chat, aboutSnap);
    /** Whether an earlier answer of the chat gave the child tax credit. */
    const checked = history.some((outcome) => creditIn(outcome.result)?.state === "shown");
    /** The visitor just said that a credit was denied, in a chat about taxes. */
    const deniedNow = openCredit === DENIED.sentence && deniedIn(chat.filter((turn) => turn.role === "user").slice(-1));
    const answer = () => {
      release(true);
      const credit = creditAfter(outcomes);
      if (isHeld(credit)) return ownAnswer(credit, credit.sentence);
      // The standard deduction, where nothing was calculated: the app's answer
      // for the question, and for an amount that the model states.
      if (deduction && !outcomes.some(calculatedFor) && (deduction === "asks" || (namesDeduction(ready) && namesAmount(ready, numbersIn(chat), Infinity)))) {
        return [...shown(), later ?? deductionAnswer(getCatalog().amounts)].join("\n\n");
      }
      // An amount for a later year that no call gave is the model's own.
      if (later && !outcomes.some(calculatedFor) && namesAmount(ready, numbersIn(chat), Infinity)) return [...shown(), later].join("\n\n");
      // The chat's last word on the credit is that it can't be given, and this
      // answer checked nothing new.
      const silent = deniedNow && !outcomes.some(calculatedFor);
      if (credit === null && openCredit && (silent || namesAmount(ready, known()))) return ownAnswer(null, openCredit);
      // An amount for the credit that no call of the chat gave is the model's
      // own. Beside another program's result, only a line that names both.
      const other = outcomes.some((outcome) => calculatedFor(outcome) && fields(outcome.args).program !== TAX);
      const own = (text: string) => NAMES_CREDIT.test(text) && namesAmount(text, known());
      // The app's own sentences name the credit, too.
      const words = [...leftOut.values()].reduce((text, { reason }) => text.replaceAll(reason, ""), ready);
      if (credit === null && !checked && (other ? words.split("\n") : [words]).some(own)) return ownAnswer(null, askForAll());
      return ready;
    };
    return new TransformStream<TextStreamPart<TOOLS>, TextStreamPart<TOOLS>>({
      transform(part, controller) {
        if (part.type === "text-delta") {
          if ((aboutSnap && given.length === 0) || paused.size > 0 || refusals.size > 0 || barred.size > 0 || stopped.size > 0) held += part.textDelta;
          else ready += part.textDelta;
          return;
        }
        if (part.type === "tool-result") note(part as unknown as ToolOutcome);
        if (part.type === "step-finish" || part.type === "finish" || part.type === "error") {
          const last = part.type !== "step-finish" || part.finishReason !== "tool-calls";
          if (!last) release(false);
          else if (!done) {
            const text = forVisitor(answer(), chat);
            if (text) controller.enqueue({ type: "text-delta", textDelta: text });
            done = text !== "";
          }
        }
        controller.enqueue(part);
      },
      flush(controller) {
        const text = done ? "" : forVisitor(answer(), chat);
        if (text) controller.enqueue({ type: "text-delta", textDelta: text });
      },
    });
  };
}

// -- The compare column ------------------------------------------------------

/** The words that ask for a kind of program. */
const ASKED: Array<{ kinds: string[]; words: RegExp }> = [
  { kinds: ["snap"], words: SNAP },
  { kinds: ["tanf", "tca"], words: /\b(tanf|tca|tfa|calworks|welfare|cash (assistance|aid|benefits?)|temporary (cash|family) assistance|(asistencia|ayuda) (en efectivo|monetaria|temporal))\b/i },
  { kinds: ["scretd"], words: /\b(property|real[- ]estate) tax(es)? deferral\b|\bdefer\b.*\b(property|real[- ]estate) tax(es)?\b|\b(aplaza\w*|diferi\w*|posponer)\b.*\bimpuestos?\b.*\b(propiedad|inmobiliari\w+|predial\w*)/i },
];

/** The reply for the column without tools, when the visitor's last message
 *  names one State, in full, and asks for a program that is paused there; null
 *  otherwise. */
export function pausedComparison(chat: readonly ChatTurn[]): string | null {
  const last = chat.findLast((turn) => turn.role === "user")?.text ?? "";
  const named = Object.keys(STATE_NAMES).filter((code) => STATE_NAMES[code].some((name) => new RegExp(`\\b${name}\\b`, "i").test(last)));
  if (named.length !== 1) return null;
  const kinds = ASKED.filter(({ words }) => words.test(last)).flatMap((asked) => asked.kinds);
  return getCatalog().programs
    .filter((p) => p.jurisdiction === `us-${named[0]}` && kinds.includes(p.program_id) && isPaused(p.slug))
    .map((p) => pausedReply(p.slug))
    .join("\n\n") || null;
}
