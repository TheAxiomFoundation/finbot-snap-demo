/**
 * What keeps a SNAP figure for a paused State from the visitor when no tool is
 * asked for one: the model can write it from memory, take it from an earlier
 * answer in an open chat, or add it up from a legal text.
 *
 * The checks run on the server, in code:
 * - withoutPausedAnswers replaces such turns in the chat's history before the
 *   model reads them;
 * - pausedAnswerStream holds an answer in a chat about SNAP until the step is
 *   complete, and sends the State's reply (paused-programs.ts) in place of one
 *   that states an amount or a verdict no other program's result supports. It
 *   also writes that reply itself once a tool refused a paused program;
 * - the compare column, which has no tools, sends the reply without asking the
 *   model, and checks what it answers otherwise.
 *
 * They read words, not meaning: a figure spelled out, or a State that only a
 * city's name gives away, can pass. The prompt and the tools stand before them.
 */
import type { StreamTextTransform, TextStreamPart, ToolSet } from "ai";

import { getProgram } from "./catalog";
import { derivableFromPrompt, numbersInResults, withDerivedCombinations } from "./grounding";
import { isPaused, pausedReply, pausedSnapOf, pausedStatesIn } from "./paused-programs";
import { householdQuestion, SNAP_TABLE_VALUES, type Household } from "./snap-household";
import { STATE_NAMES } from "./state-names";

const SNAP = /\b(snap|food[- ]?stamps?|food (assistance|benefits?|aid)|calfresh|ebt)\b/i;
const OTHER_PROGRAM =
  /\b(tanf|tca|cash (assistance|aid|benefits?)|welfare|tax|taxes|eitc|ctc|medicaid|wic|fica|tariffs?)\b/i;
/** Codes that are also words in capitals: "OK", "HI", "OR". */
const WORD_CODES = new Set(["in", "or", "me", "ok", "hi", "oh"]);

/** Whether a text names a State whose SNAP isn't paused. */
const namesOpenState = (text: string) =>
  Object.entries(STATE_NAMES).some(
    ([code, names]) =>
      !isPaused(`us-${code}-snap`) &&
      (names.some((name) => new RegExp(`\\b${name}\\b`, "i").test(text)) ||
        (!WORD_CODES.has(code) && new RegExp(`\\b${code.toUpperCase()}\\b`).test(text)))
  );

/** The paused programs a chat is asking about now: the last message that
 *  names a State decides which, the last that names a program decides
 *  whether it is about SNAP. */
export function pausedTopic(userTexts: string[]): string[] {
  let snap = false;
  let states: string[] = [];
  for (const text of userTexts) {
    const named = pausedStatesIn(text);
    if (named.length > 0 || namesOpenState(text)) states = named;
    if (SNAP.test(text)) snap = true;
    else if (OTHER_PROGRAM.test(text)) snap = false;
  }
  return snap ? states : [];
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

/** The paused program whose figures a call returned: only a call made before
 *  the program was paused can have any. */
function pausedFiguresIn({ args, result }: ToolOutcome): string | null {
  const { program: slug, output: ref } = fields(args);
  const program = typeof slug === "string" ? getProgram(slug) : undefined;
  if (!program || "error" in fields(result)) return null;
  if (isPaused(program.slug)) return program.slug;
  const output = program.outputs.find((o) => o.name === ref || (o.id !== null && o.id === ref));
  return output ? pausedSnapOf(program, output) : null;
}

/** What a call for another State's SNAP should have asked first, when it was
 *  made before the app asked (snap-household.ts): its amount rests on answers
 *  nobody gave. Null when it had them, or read a table value. */
function unaskedIn(outcome: ToolOutcome): string | null {
  const program = calculatedFor(outcome);
  const { output, ...household } = fields(outcome.args);
  if (!program || isPaused(program.slug) || SNAP_TABLE_VALUES.has(String(output))) return null;
  return householdQuestion(program, household as unknown as Household)?.error ?? null;
}

/** The program a call calculated a result for, or null. */
const calculatedFor = ({ toolName, args, result }: ToolOutcome) =>
  (toolName === "compute" || toolName === "lookup_value") && !("error" in fields(result))
    ? getProgram(String(fields(args).program)) ?? null
    : null;

/** Amounts of money in a line, with or without the dollar sign. */
function amountsIn(line: string): number[] {
  const number = "(\\d[\\d,]*)(?:\\.\\d+)?";
  return [`\\$\\s?${number}`, `\\b${number}\\s?(?:dollars|bucks)\\b`, `\\b${number}\\s?(?:/|per |a |each |every )\\s?mo(?:nth)?\\b`]
    .flatMap((pattern) => [...line.matchAll(new RegExp(pattern, "gi"))])
    .map((match) => Number(match[1].replace(/,/g, "")));
}

/** A line that tells the visitor they do or don't qualify. A line about what
 *  the law says ("students qualify only if ...") isn't one. */
function isVerdict(line: string): boolean {
  if (/\b(if|unless|whether)\b/i.test(line)) return false;
  return (
    /\b(you|your (household|family)|we)\b[^.!?]{0,60}\b(qualif(y|ies)|eligible|ineligible|entitled)\b/i.test(line) ||
    /^\W*(yes|no|likely|probably|possibly|currently)?\W*(likely |probably )?(not )?(eligible|ineligible)\b/i.test(line) ||
    (SNAP.test(line) && /\byou\b.{0,15}\b(can|could|would|will|should|may|might|d|ll)\b.{0,25}\b(get|receive)\b/i.test(line))
  );
}

export interface Evidence {
  /** The visitor's messages, oldest first. */
  userTexts: string[];
  /** The tool calls still in the chat's history, and those of the running
   *  answer. */
  outcomes?: ToolOutcome[];
  /** Paused programs a tool refused for this answer. */
  refused?: string[];
}

/** The answer as it may be sent: `text`, or the paused States' reply when the
 *  text states an amount or a verdict for them. In a chat about SNAP in a
 *  paused State every figure must come from the visitor or from another
 *  program's result; elsewhere only the lines that name such a State are
 *  looked at. */
export function checkedAnswer(text: string, { userTexts, outcomes = [], refused = [] }: Evidence): string {
  const about = [...new Set([...refused, ...pausedTopic(userTexts)])];
  const named = SNAP.test(text) || userTexts.some((t) => SNAP.test(t)) ? pausedStatesIn(text) : [];
  if (about.length === 0 && named.length === 0) return text;
  const everyLine = about.length > 0 || !userTexts.some(namesOpenState);
  const subject = about.length > 0 ? about : named;

  const calculated = outcomes.flatMap((o) => {
    const program = calculatedFor(o);
    return program ? [{ program, result: o.result }] : [];
  });
  const openSnap = calculated.some(({ program }) => program.program_id === "snap");
  const said = userTexts.join("\n");
  const saidNumbers = [...said.matchAll(/\d[\d,]*(?:\.\d+)?/g)].map((m) => Math.round(Number(m[0].replace(/,/g, ""))));
  /** Figures the visitor gave and, once something was calculated, what these
   *  results and the visitor's figures add up to. */
  const supportedBy = (results: unknown[]) => {
    if (results.length === 0) return new Set(saidNumbers);
    const numbers = numbersInResults(results);
    const periods = [...numbers].flatMap((n) => [Math.round(n / 12), Math.floor(n / 12), Math.ceil(n / 12), n * 12]);
    return new Set([...(openSnap ? withDerivedCombinations(numbers) : numbers), ...periods, ...saidNumbers, ...derivableFromPrompt(said)]);
  };
  const anywhere = supportedBy(calculated.map((c) => c.result));

  let rest = text;
  for (const slug of [...subject, ...named]) rest = rest.replaceAll(pausedReply(slug), "");
  const withheld = rest.split(/\n+|(?<=[.!?])\s+/).some((line) => {
    const here = pausedStatesIn(line);
    const pausedOnly = here.length > 0 && !namesOpenState(line);
    if (!everyLine && !pausedOnly) return false;
    const jurisdictions = ["us", ...here.map((slug) => getProgram(slug)?.jurisdiction)];
    const supported = pausedOnly
      ? supportedBy(calculated.filter(({ program }) => jurisdictions.includes(program.jurisdiction)).map((c) => c.result))
      : anywhere;
    if (amountsIn(line).some((amount) => !supported.has(amount))) return true;
    return isVerdict(line) && (calculated.length === 0 || (SNAP.test(line) && (pausedOnly || !openSnap)));
  });
  return withheld ? pausedAnswer(subject) : text;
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

export const userTextsOf = (messages: readonly ChatMessage[]) => messages.filter((m) => m.role === "user").map(messageText);

/** The history without earlier figures for a program that is paused by now,
 *  and the tool calls that remain in it. A turn that carries one is replaced
 *  whole by the reply, its tool results included: "what was my amount again?"
 *  needs no tool, so the refusal in the tools wouldn't stop it. An earlier
 *  SNAP amount for another State that was calculated without asking for
 *  savings, State and age gives way to that question, and so do later turns
 *  that repeat it. */
export function withoutPausedAnswers<M extends ChatMessage>(messages: readonly M[]): { messages: M[]; outcomes: ToolOutcome[] } {
  const results = new Map(
    messages.filter((m) => m.role === "tool").flatMap(partsOf).map((part) => [part.toolCallId, part.result] as const)
  );
  const dropped = new Set<unknown>();
  const outcomes: ToolOutcome[] = [];
  const userTexts: string[] = [];
  let unasked: string | null = null;
  const cleaned = messages.map((message): M => {
    if (message.role === "user") userTexts.push(messageText(message));
    if (message.role !== "assistant") return message;
    const calls = [
      ...list(message.toolInvocations),
      ...partsOf(message).flatMap((part) => {
        if (part.type === "tool-invocation") return [fields(part.toolInvocation)];
        return part.type === "tool-call" ? [{ ...part, result: results.get(part.toolCallId) }] : [];
      }),
    ].map((call) => ({ toolCallId: call.toolCallId, toolName: String(call.toolName), args: call.args, result: call.result }));
    const paused = calls.flatMap((call) => pausedFiguresIn(call) ?? []);
    const text = messageText(message);
    if (calls.some(calculatedFor)) unasked = calls.map(unaskedIn).find((question) => question !== null) ?? null;
    const reply = paused.length > 0
      ? pausedAnswer(paused)
      : unasked !== null && (calls.some(calculatedFor) || amountsIn(text).length > 0)
        ? unasked
        : checkedAnswer(text, { userTexts, outcomes: [...outcomes, ...calls], refused: calls.flatMap(refusedIn) });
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

/** For streamText's experimental_transform. Text is held only in a chat that
 *  mentions SNAP or a paused State, or after a refusal; any other chat streams
 *  as before. */
export function pausedAnswerStream<TOOLS extends ToolSet>(userTexts: string[], history: ToolOutcome[] = []): StreamTextTransform<TOOLS> {
  const watched = userTexts.some((text) => SNAP.test(text) || pausedStatesIn(text).length > 0);
  return () => {
    const outcomes = [...history];
    const refused = new Set<string>();
    let held = "";
    let sent = "";
    /** The held text, checked. At the end of the answer also a reply that is
     *  still unsaid: the refusal is the server's to state, not the model's. */
    const release = (atEnd: boolean): string => {
      let text = held;
      held = "";
      if (!text.trim() && !atEnd) return "";
      text = checkedAnswer(text, { userTexts, outcomes, refused: [...refused] });
      for (const slug of new Set([...refused, ...pausedTopic(userTexts)])) {
        const reply = pausedReply(slug);
        if (sent.includes(reply)) text = text.replace(reply, "").trim();
        else if (refused.has(slug) && !text.includes(reply)) text = `${reply}\n\n${text}`.trim();
      }
      if (!text.trim()) return "";
      const separated = sent ? `\n\n${text}` : text;
      sent += separated;
      return separated;
    };
    return new TransformStream<TextStreamPart<TOOLS>, TextStreamPart<TOOLS>>({
      transform(part, controller) {
        if (part.type === "text-delta" && (watched || refused.size > 0)) {
          held += part.textDelta;
          return;
        }
        const text = release(part.type === "finish" || (part.type === "step-finish" && part.finishReason !== "tool-calls"));
        if (text) controller.enqueue({ type: "text-delta", textDelta: text });
        if (part.type === "tool-result") {
          const outcome = part as unknown as ToolOutcome;
          outcomes.push(outcome);
          for (const slug of refusedIn(outcome)) refused.add(slug);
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
