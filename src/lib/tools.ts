/**
 * AI SDK tool definitions — five generic, catalog-driven tools. The system
 * prompt (`prompts.ts`) instructs the model to take every dollar amount and
 * eligibility verdict from these tools; that is a prompt-level contract with
 * no runtime check (`bun run eval:llm` measures it).
 *
 * Unknown program slugs, input names, and output names come back as
 * structured errors with nearest-match suggestions instead of thrown
 * exceptions, so the model can self-correct in the next step.
 */
import { tool } from "ai";
import { z } from "zod";

import { getCatalog, getProgram, searchOutputs, type CatalogProgram } from "./catalog";
import { citationUrl, fetchCitation } from "./citations";
import { programDisclosures } from "./catalog-overlay";
import { computeProgram, fullMonthNotice, isFullMonth, questionInstead } from "./missing-number";
import { describeProgramPayload } from "./describe";
import { EngineError } from "./engine";
import { periodFor } from "./last-year";
import { isPaused, pausedReply, pausedSnapOf } from "./paused-programs";
import {
  UnknownInputError,
  UnknownOutputError,
  NotBooleanInputError,
  NotSettableInputError,
  NotMemberInputError,
  NoMemberEntityError,
  UnitFactUnsetError,
  UnknownRelationError,
  UnstatedCitizenshipError,
  buildRequest,
  defaultPeriodFor,
  labelFor,
  lookupAmendment,
  memberCountSlotNames,
  nearestNames,
  resolveOutput,
  type BuildOptions,
  type RuleProvenance,
  type ShapedResult,
  type Stamps,
} from "./request-builder";
import { resultOf, takenAsGiven, type Given } from "./snap-given";
import { withoutUnaskedNo } from "./snap-allowance";
import { linesFor, sentencesUnder, withLines, type Line } from "./snap-cases";
import { ageContradiction, careContradiction, isTableValue, questionBefore, type ChatTurn, type HouseholdQuestion } from "./snap-household";
import { openNeeds, type Need } from "./snap-needs";
import { CHOOSE } from "./copy";
import { afterCall, counts, missingAges, readyHistory, settle, stillHomeless, withAges } from "./snap-questions";
import { isNamed, isOtherResult, misnamedFacts, states, underReadNames, type Misnamed } from "./snap-member-facts";
import { besideNothing, CANNOT_TELL, homeKey, householdSize, leftOpen, memberRefusal, memberRules, monthKey, sameHome, saysAll, withSettledFacts, type MemberRefusal } from "./snap-members";
import { disputedLimits, NY_LIMIT_NOTICE } from "./snap-rounding";
import { undeterminedSnap } from "./snap-undetermined";
import { withQuickRuns } from "./quick-runs";
import { shownProgram, withheldFor, withheldReply, withoutFigures, withoutWithheld } from "./withheld-results";

const FactsSchema = z
  .record(z.union([z.boolean(), z.number(), z.string()]))
  .describe(
    "Program input slots by exact slot name (see describe_program), e.g. {\"household_size\": 3, \"member_age\": 34}. Every slot not provided uses its documented default."
  );

const MembersSchema = z
  .array(
    z.object({
      facts: FactsSchema.optional(),
      relations: z
        .array(z.string())
        .optional()
        .describe(
          "Relation names linking this member to the primary entity (short names from describe_program, e.g. 'dependent_of_tax_unit'); unknown names are refused. Omit to link through every member relation."
        ),
    })
  )
  .describe(
    "One entry per household/tax-unit member. Member facts use member-entity slots (e.g. member_age). Top-level facts that name member-scope slots apply to EVERY listed member as a shared base (use for taxpayer-level facts like SSN-on-return); per-member facts override. Omit members to synthesize them from a recognized count input listed in describe_program. On a program with no member entity (describe_program member_entity: null), entries take no facts and only set its household-count input."
  );

const PeriodSchema = z
  .string()
  .regex(/^\d{4}(-\d{2})?$/)
  .optional()
  .describe(
    "Evaluation period, YYYY-MM or YYYY, subject to encoded formula and parameter coverage. Leave it out unless the user named a year or month: it defaults to the current month (current year for annual programs). Where a program's rules have ended, the last year that they have is calculated, and the result has it as calculated_year. A missing formula version or parameter value returns a coverage limitation instead of an amount or eligibility verdict."
  );

type PausedProgram = { error: string; kind: "program_paused"; program: string; hint: string };

function pausedProgram(slug: string): PausedProgram {
  return {
    error: pausedReply(slug),
    kind: "program_paused",
    program: slug,
    hint: "Reply with the sentences in `error`, word for word. Give no amount, limit or eligibility opinion for this program from memory, the federal rules, a legal text or another State's program, and don't try another tool to get one.",
  };
}

/** What stands in place of an amount of SNAP above $0 beside the $0 of somebody who may not get it. */
const beforeDecided = (name: string) => ({
  error: `The SNAP benefit is $0 here. \`${name}\` is worked out before the rules decide who gets SNAP, so it isn't given.`,
  hint: "Give no amount for it, and don't look for one under another name. The $0 stands.",
});

/** The paused SNAP program that a value of this program belongs to, or null. */
function pausedSnapNamed(program: CatalogProgram, output?: string): string | null {
  const asked = program.outputs.find((o) => o.name === output || (o.id !== null && o.id === output));
  return (asked && pausedSnapOf(program, asked)) ?? null;
}

/** The program, or the error to return in its place. describe_program,
 *  compute and lookup_value all start here, so a paused program never reaches
 *  the engine and its inputs are never offered. A food stamp value looked up
 *  under a paused cash program gets the reply for that State's SNAP. */
function programOr404(slug: string, output?: string): CatalogProgram | PausedProgram | { error: string; known_slugs: string[] } {
  const program = getProgram(slug);
  if (program && isPaused(program.slug)) return pausedProgram(pausedSnapNamed(program, output) ?? program.slug);
  if (program) return program;
  return {
    error: `unknown program: ${slug}`,
    known_slugs: nearestNames(slug, getCatalog().programs.map((p) => p.slug), 8),
  };
}

/** The question to put before this SNAP result, or null. A wrong input name
 *  comes before it: buildRequest throws the error that names it. */
function beforeSnap(options: BuildOptions, tableValue: boolean, chat?: readonly ChatTurn[]): HouseholdQuestion | null {
  const question = (chat && questionBefore(options.program, chat, tableValue)) ?? (tableValue ? null : ageContradiction(options.program, options) ?? careContradiction(options.program, options));
  if (question) buildRequest(options);
  return question;
}

/** Whether a call's facts are inputs, each in its place. */
function isBuilt(options: BuildOptions): boolean {
  try {
    buildRequest(options);
    return true;
  } catch {
    return false;
  }
}

function isErr(x: unknown): x is { error: string } {
  return typeof x === "object" && x !== null && "error" in x;
}

/** Convert builder errors into data the model can act on. */
function asToolError(err: unknown, program: CatalogProgram, requestedPeriod?: string) {
  if (err instanceof NotSettableInputError) {
    return {
      error: err.message,
      kind: err.kind,
      slot: err.slot,
      path: err.path,
      hint: "Remove this fact and disclose the encoding limitation. Do not retry by setting an eligibility gate or routing it through members[].facts.",
    };
  }
  if (err instanceof NotMemberInputError) {
    const counts = memberCountSlotNames(program);
    return {
      error: err.message,
      kind: err.kind,
      misplaced: err.misplaced,
      hint: err.memberEntity
        ? "These slots take one value for the whole unit, not one per member. Move each into the top-level facts and retry. If members gave different values for one slot, ask the user which applies instead of picking one."
        : counts.length > 0
          ? `This program has no member entity. Put every fact in the top-level facts and retry. members[] here only sets the household count (${counts.join(", ")}): keep one entry per member without facts, or set the count fact directly.`
          : "This program has no member entity. Put every fact in the top-level facts, drop members[], and retry. If the household size matters, set the program's own count fact from describe_program.",
    };
  }
  if (err instanceof NoMemberEntityError) {
    return {
      error: err.message,
      kind: err.kind,
      member_count: err.memberCount,
      ...(err.conflicts.length > 0 && { conflicts: err.conflicts }),
      hint: err.conflicts.length > 0
        ? "members[] and the count fact give two different household sizes. Retry with one: set the count fact to the number of members, or drop members[] if the count is deliberately different (e.g. household members outside the assistance unit). If the user's description gives two sizes, ask which applies."
        : "members[] cannot change this program's result. Drop members[] and put every fact in the top-level facts. If the household size matters, set the program's own count fact from describe_program (inputs_search \"count\" or \"size\") and retry.",
    };
  }
  if (err instanceof NotBooleanInputError) {
    return {
      error: err.message,
      kind: err.kind,
      given: err.given,
      hint: "In each place named, replace the value with true or false, without quotes, from what the user said, or ask them. Then retry.",
    };
  }
  if (err instanceof UnstatedCitizenshipError) {
    return {
      error: err.message,
      kind: err.kind,
      slot: err.slot,
      given: err.given,
      hint:
        `Use what the user said, or ask them; never assume. Then retry with ${err.slot} true or false ` +
        (err.synthesizedCount === null ? "in the facts of each member named." : "in the top-level facts.") +
        ((err.synthesizedCount ?? 1) > 1
          ? ` This household is given only by its size, so top-level facts describe member 1 only: to state citizenship or status for the other ${err.synthesizedCount! - 1}, give one members[] entry per person instead.`
          : ""),
    };
  }
  if (err instanceof UnknownRelationError) {
    return {
      error: err.message,
      kind: err.kind,
      unknown: err.unknown,
      hint: err.known.length > 0
        ? `Use exact relation names from describe_program (${err.known.join(", ")}), or omit relations to link the member through every member relation (the usual case). Retry compute with corrected names.`
        : "This program has no member relations. Drop relations from every members[] entry and retry.",
    };
  }
  if (err instanceof UnitFactUnsetError) {
    return {
      error: err.message,
      kind: err.kind,
      unset: err.unset,
      hint: "Each slot listed is read on the unit as well as on each member, and a members[] value reaches only that member. Put the unit's value in the top-level facts and retry. Keep a member entry only for a member whose own value differs (e.g. a dependent's own return). If members gave different values, ask the user which one applies to the unit instead of picking one.",
    };
  }
  if (err instanceof UnknownInputError) {
    return {
      error: err.message,
      suggestions: err.suggestions,
      hint: "Use exact input slot names from describe_program (inputs_search narrows the list). Retry compute with a corrected fact name.",
    };
  }
  if (err instanceof UnknownOutputError) {
    return {
      error: err.message,
      suggestions: err.suggestions,
      hint: "Use exact output names from describe_program or list_programs search.",
    };
  }
  // Typed builder refusals are handled above, so a malformed input or output
  // name, which those errors quote, never reads as an engine diagnostic.
  // Only a failure the engine itself reported (EngineError, from either
  // transport) can disclose a missing rule. Keep the missing rule visible as
  // an encoding limitation, without shaping any value.
  const gap = err instanceof EngineError
    ? /derived `([^`]+)` has no formula version at (\d{4}-\d{2}-\d{2})/.exec(err.message)
    : null;
  if (gap) {
    const [, output, atDate] = gap;
    const period = requestedPeriod ?? defaultPeriodFor(program);
    const disclosure = `Axiom has no rule in force for ${period} for ${output}.`;
    return {
      error: disclosure,
      kind: "no_formula_version",
      program: program.slug,
      period,
      output,
      at_date: atDate,
      applied: { disclosures: [...programDisclosures(program), disclosure] },
      hint: "Disclose this rule-coverage limitation. Do not present a dollar amount or eligibility verdict, change the requested period, or retry with different eligibility facts.",
    };
  }
  // The same for a parameter table with no value for the requested key at
  // the period's start (a historical income-limit table not yet encoded).
  // The rule exists but cannot be evaluated, so this too is a coverage
  // limitation, never a figure. The disclosure names the missing key (for an
  // income-limit table, the household size) when the diagnostic gives one:
  // the table may hold values for other keys.
  const missingValue = err instanceof EngineError
    ? /parameter `([^`]+)` has no value(?: for key `([^`]+)`)? at (\d{4}-\d{2}-\d{2})/.exec(err.message)
    : null;
  if (missingValue) {
    const [, parameter, rawKey, atDate] = missingValue;
    const key = rawKey === undefined ? undefined : /^-?\d+$/.test(rawKey) ? Number(rawKey) : rawKey;
    const period = requestedPeriod ?? defaultPeriodFor(program);
    const disclosure = `Axiom has no value in force for ${period} for ${key === undefined ? "" : `key ${key} of `}the parameter ${parameter}.`;
    return {
      error: disclosure,
      kind: "no_parameter_value",
      program: program.slug,
      period,
      parameter,
      ...(key !== undefined && { key }),
      at_date: atDate,
      applied: { disclosures: [...programDisclosures(program), disclosure] },
      hint: "Disclose this parameter-coverage limitation. Do not present a dollar amount or eligibility verdict, change the requested period, or retry with different eligibility facts.",
    };
  }
  throw err;
}

/** Engine (and other unexpected) failures as data, never as a thrown error:
 *  a throw inside a tool executor ends the chat stream, and the user gets an
 *  empty reply instead of an explanation or a retry. */
function engineFailure(err: unknown): { error: string; hint: string } {
  const message = (err instanceof Error ? err.message : String(err)).slice(0, 600);
  const missing = /missing input `([^`]+)`/.exec(message)?.[1];
  return {
    error: `calculation failed: ${message}`,
    hint: missing
      ? `The rules engine needed input "${missing}", which this request did not resolve. If describe_program lists it as an input slot and the user's facts determine it, retry once with it set as a fact. Otherwise tell the user this calculation could not be completed — do NOT state a figure for it from memory.`
      : "The rules engine could not finish this calculation. If the error points at a fact you passed, retry once with a corrected value. Otherwise tell the user this calculation could not be completed — do NOT state a figure for it from memory.",
  };
}

/** What a tool gets besides its arguments: the conversation as the assistant had it when it made the call. */
type Step = { messages?: readonly unknown[] };

/** Wrap a tool executor so every object result carries `_ms` (execution time),
 *  which the tool cards show. */
function timed<A, R>(execute: (args: A, step?: Step) => Promise<R>): (args: A, step?: Step) => Promise<R> {
  return async (args: A, step?: Step) => {
    const started = Date.now();
    const result = await withQuickRuns(() => execute(args, step));
    const ms = Date.now() - started;
    if (result && typeof result === "object" && !Array.isArray(result)) {
      return { ...(result as object), _ms: ms } as R;
    }
    return result;
  };
}

/** Provenance for one compute/lookup, handed to `onProvenance` instead of the
 *  model — the trace-derived rule paths and stamps are a UI/audit concern
 *  (20–50 KB of derivation per call), not something the model should have to
 *  carry through its context window. */
export interface ProvenanceAnnotation {
  type: "provenance";
  tool: "compute" | "lookup_value";
  program: string;
  stamps: Stamps;
  provenance: Record<string, RuleProvenance>;
}

/** Build the tool set. `onProvenance`, when given, is called once per
 *  compute/lookup_value with the trace-derived rule paths and stamps that
 *  call produced — the model never sees them (see `ProvenanceAnnotation`);
 *  route.ts forwards them to the client as stream annotations instead.
 *  `chat` is what the visitor and the app wrote so far: with it, no SNAP is
 *  calculated before the app has put its question (snap-household.ts). The
 *  route always gives it; scripts and tests of the calculation don't. */
export function createTools(onProvenance?: (event: ProvenanceAnnotation) => void, chat?: readonly ChatTurn[]) {
  let readyChat = chat && readyHistory(chat);
  let first: Promise<void> | undefined;
  /** What the chat holds goes on with each call that says something of its household. While an answer waits for its first
   *  calculation, the calls for its household go one after the other: one that the assistant has to correct doesn't use it up. */
  const inTurn = <A extends { program: string; output?: string } & Pick<BuildOptions, "facts" | "members">, R>(execute: (args: A, step?: Step) => Promise<R>): ((args: A, step?: Step) => Promise<R>) => timed(async (args: A, step?: Step): Promise<R> => {
    const program = getProgram(args.program);
    if (program && readyChat) readyChat = withAges(readyChat, { program, facts: args.facts, members: args.members });
    const waits = () => !!program && !!readyChat?.answers.some((one) => one.waits && sameHome(one.home, { program, facts: args.facts, members: args.members }));
    while (first && waits()) await first;
    const run = execute(args, step).then((result) => {
      if (program && readyChat && counts(args, result)) readyChat = afterCall(readyChat, { program, facts: args.facts, members: args.members });
      return result;
    });
    if (waits()) first = run.then(() => {}, () => {}).then(() => { first = undefined; });
    return run;
  });
  /** Programs this answer was refused for because a member can't get SNAP. In a
   *  chat that holds for the rest of the answer: leaving the member out of the
   *  next call would bring the amount back. One for a fact on no list isn't
   *  kept from a call that fails on its inputs: the next call may name that fact
   *  rightly. Where the refusal leaves the answer open, a later call that says all
   *  that every refused one said, and more, is looked at by itself. */
  const barredHere = new Map<string, { refusal: MemberRefusal; calls: BuildOptions[] }>();
  const barredFor = (options: BuildOptions): MemberRefusal | undefined => {
    const barred = barredHere.get(options.program.slug);
    return barred && (barred.calls.includes(options) || barred.refusal.error !== CANNOT_TELL || !barred.calls.every((call) => saysAll(options, call))) ? barred.refusal : undefined;
  };
  /** The refusal that stands for a call. What this one said counts from now on, too. */
  const stillBarred = (options: BuildOptions): MemberRefusal | undefined => {
    const refusal = barredFor(options);
    if (refusal) barredHere.get(options.program.slug)!.calls.push(options);
    return refusal;
  };
  const noteBarred = (refusal: MemberRefusal, options: BuildOptions) => {
    if (chat && refusal.kind === "member_cannot_get_snap" && (!refusal.other_results_stand || isBuilt(options)) && !stillBarred(options)) barredHere.set(refusal.program, { refusal, calls: [options] });
  };
  const refusalFor = async (options: BuildOptions, sent: BuildOptions) => {
    const barred = await memberRefusal(options, sent);
    if (barred) noteBarred(barred, options);
    return barred;
  };
  /** The SNAP facts that this answer's calls stated under a name for which the
   *  calculation reads another. In a chat no SNAP is given until a call states
   *  the same value under that name, for the same person or household: a call
   *  without it would give the amount for other facts. A call after that one
   *  states the input too, with any value. */
  const misnamedHere = new Map<string, Array<Pick<Misnamed, "reads" | "member"> & { values: Misnamed["value"][]; stated: boolean }>>();
  // Ages given on the household have no member positions yet. Using homeKey
  // would give every person the highest age and lose the correction on retry.
  const householdAgeKey = (options: BuildOptions) => `${options.program.slug}:${householdSize(options)}`;
  /** The correction to make, or null. Like a misspelt name it's asked for
   *  before anything is calculated, and no result has a value carried over. */
  const otherName = async (options: BuildOptions) => {
    const { program } = options;
    const size = householdSize(options);
    const found = misnamedFacts(program, options, size).filter((one) => !isNamed(one, options));
    if (chat && found.length > 0) {
      for (const { reads, member, value } of found) {
        const unplaced = member === null && reads === "member_age" && (size ?? 1) > 1;
        const key = unplaced ? householdAgeKey(options) : homeKey(options);
        const asked = misnamedHere.get(key) ?? [];
        const isIt = (one: { reads: string; member: number | null }) => one.reads === reads && one.member === member;
        // Each value of one call has to be stated; one from a later call may stand in for it.
        if (!asked.some(isIt) || new Set(found.filter(isIt).map((one) => String(one.value))).size > 1) asked.push({ reads, member, values: [value], stated: false });
        else for (const one of asked.filter(isIt)) Object.assign(one, { values: [...one.values, value], stated: false });
        misnamedHere.set(key, asked);
      }
      // What else in the call stops SNAP does so as beside the right name: its sentence goes out at once.
      const named = underReadNames(options, size);
      const barred = await memberRefusal(withSettledFacts(named), named).catch(() => null);
      if (barred) noteBarred(barred, options);
      if (barredFor(options)) return null;
    }
    const names = [...new Set(found.flatMap(({ reads, alone }) => (alone ? [reads] : [])))];
    if (names.length === 0) return null;
    return {
      error: names.map((name) => `This calculation reads \`${name}\`.`).join(" "),
      suggestions: names,
      hint: "Nothing was calculated. If what the user said is the same thing, send the same value for the same person under this name instead, and call again.",
    };
  };
  /** What stands in place of SNAP as long as a call hasn't made it, or null. */
  const notCorrected = (options: BuildOptions): MemberRefusal | null => {
    const { program } = options;
    const asked = [...(misnamedHere.get(homeKey(options)) ?? []), ...(misnamedHere.get(householdAgeKey(options)) ?? [])];
    const names = [
      ...asked.filter(({ reads, member, values, stated }) => !states(options, reads, member, stated ? undefined : values)),
      ...misnamedFacts(program, options, householdSize(options)).filter((one) => !isNamed(one, options)),
    ].map(({ reads }) => reads);
    if (names.length === 0) {
      for (const one of asked) one.stated = true;
      misnamedHere.delete(householdAgeKey(options));
      return null;
    }
    return {
      ...leftOpen(program),
      until_corrected: true,
      hint: `Nothing was calculated. An earlier call holds a value for ${[...new Set(names)].map((name) => `\`${name}\``).join(" and ")}: send it under that name unchanged, for the same person, and call again. Otherwise reply with the sentences in \`error\`, word for word, and give no amount.`,
    };
  };
  /** Whether nobody can tell who gets SNAP. Not while an answer that is still to come can settle it: then the question goes out. */
  const undeterminedFor = async (options: BuildOptions, ready: readonly Need[], personal?: boolean) => {
    const check = (one: BuildOptions) => undeterminedSnap(one, personal);
    const now = await check(options);
    if (now?.kind !== "snap_not_determined") return now;
    const others = ready.flatMap(({ other }) => (other ? [other] : []));
    for (const other of [...others, (one: BuildOptions) => others.reduce((all, next) => next(all), one)]) {
      if (others.length > 0 && (await check(other(options)))?.kind !== "snap_not_determined") return null;
    }
    return now;
  };
  // A later lookup can ask for a different result. Compare that result on
  // the original facts too, even if the new call omitted the deciding fact.
  const waiting = new Map<string, { answer: HouseholdQuestion | MemberRefusal; options: BuildOptions; ready: readonly Need[] }>();
  /** How long the conversation was when the assistant was told that the ages are missing. A call in a later step comes after it has read that. */
  const toldAt = new Map<string, number>();
  const agesMissing = (options: BuildOptions, step?: Step) => {
    const key = householdAgeKey(options), now = step?.messages?.length ?? 0;
    const question = missingAges(options, readyChat, now > (toldAt.get(key) ?? Infinity));
    if (question) toldAt.set(key, now);
    return question;
  };
  const askedFirst = async (options: BuildOptions, { tableValue = false, other = false } = {}) => {
    const renamed = tableValue || other ? null : await otherName(options);
    if (renamed) return renamed;
    const question = beforeSnap(options, tableValue, chat);
    const key = monthKey(options);
    if (chat && question?.kind === "care_costs_contradict_answer") waiting.set(key, { answer: question, options, ready: [] });
    const prior = waiting.get(key);
    if (question || tableValue || !prior) return question;
    const name = options.outputsOverride?.[0];
    if (!name || prior.answer.kind === "care_costs_contradict_answer") return prior.answer;
    const { program } = options;
    const checked = await openNeeds({ ...prior.options, outputsOverride: [name] }, [name], program.certified_outputs, chat, prior.ready);
    return checked?.differ.has(name) ? prior.answer : null;
  };
  /** The results of a call that turn on a fact nobody stated, or that the rules
   *  can't settle, and what stands in their place (snap-needs.ts), or null. */
  const allowanceFor = async (options: BuildOptions, { outputs, applied }: ShapedResult, question: HouseholdQuestion | null, ready: readonly Need[]) => {
    const { program } = options;
    const names = outputs.map(({ name }) => name);
    const benefit = [program.primary_output, ...program.certified_outputs];
    // While a ready answer is missing, the facts of the comparison don't
    // establish that no allowance applies, even for an unchanged benefit.
    if (ready.length > 0) applied.notes = applied.notes.filter((note) => !note.startsWith("NOTE: the rules added none of "));
    // An allowance that the rules added to a cost is told beside the results, so it's looked at with them.
    const added = (applied.added_allowances ?? []).flatMap((slot) => slot.added.map(({ rule }) => rule));
    const open = await openNeeds(options, [...names, ...added], benefit, chat, ready);
    // A question about the person leaves every result open.
    const found = question ? { figure: question.error, answer: open && benefit.some((name) => open.differ.has(name)) ? open.answer : question, differ: new Set([...names, ...benefit]) } : open;
    if (!found) return null;
    const { answer: original, figure, differ } = found;
    const { questions, ...answer } = { questions: [] as string[], ...original };
    const asked = questions.filter((q) => ready.some(({ says }) => says === q) ? readyChat?.pending?.form.question === q && sameHome(readyChat.pending.home, options) : chat?.some(({ role, text }) => role === "assistant" && text.includes(q)));
    const OFFICE = " If you don't know, your State's SNAP office can work it out.";
    const again = (what: string) => questions.map((q) => !asked.includes(q) ? q : ready.some(({ says }) => says === q) ? `${CHOOSE} ${q}` : `Axiom can't give ${what} without this: ${q}`).join(" ") + OFFICE;
    if (asked.length) answer.error = again("an amount");
    // A figure behind a benefit that is the same either way is left out by itself, and so is a
    // verdict beside the same amount, unless the visitor's answer can settle it.
    if (!benefit.some((name) => differ.has(name)) || (answer.kind === "member_cannot_get_snap" && !differ.has(program.primary_output))) return { differ, instead: { figure_only: true, error: !asked.length ? figure : figure === questions.join(" ") ? again("that figure") : figure + OFFICE, hint: "This figure turns on it, so it isn't given. Say so with the sentences in `error`, word for word. What else was calculated stands." } };
    const instead = chat ? { ...answer, withheld_outputs: [...differ] } : answer;
    if (chat && names.some((name) => differ.has(name))) waiting.set(monthKey(options), { answer: instead, options, ready });
    return { differ, instead };
  };
  /** What a SNAP result took as given, for the line under the answer. */
  const given = (options: BuildOptions, name: string, value: unknown, lines: readonly Line[], named: boolean): { taken_as_given?: Given; after_refusal?: true } => {
    if (options.program.program_id !== "snap") return {};
    const { sentences, not_asked, student, closing } = withLines(lines, name, value);
    const printed_notes = sentencesUnder(options, name, value);
    return {
      // Two calls of one step don't know of each other when they start.
      ...(barredHere.has(options.program.slug) && !barredFor(options) && { after_refusal: true }),
      taken_as_given: {
        result: resultOf(options.program, name, value), facts: takenAsGiven(options),
        ...(not_asked && { not_asked }), ...(student && { student }), ...(sentences.length > 0 && { sentences }), ...(printed_notes.length > 0 && { printed_notes }), ...(closing && { closing }), ...(isFullMonth(options, name, value) && { full_month: fullMonthNotice(options.program.slug, named) }),
      },
    };
  };
  return {
    list_programs: tool({
      description:
        "Search encoded output names (thresholds, deductions, credits) across all encoded programs via `search`. The system-prompt coverage digest already lists every program with its primary output — do NOT call this to confirm a program exists or to restate coverage; call it only when you genuinely need the output-name search.",
      parameters: z.object({
        jurisdiction: z
          .string()
          .optional()
          .describe("Optional filter, e.g. 'us-co' for Colorado or 'us' for federal."),
        search: z
          .string()
          .optional()
          .describe("Case-insensitive multi-word search across all encoded output names in every program. Numbers also match the rule's legal citation ('exemption amount 151' finds 26 USC 151 rules); years and filler words are ignored. If no output matches every word, the closest matches come back with `unmatched_terms`."),
      }),
      execute: timed(async ({ jurisdiction, search }) => {
        const catalog = getCatalog();
        const programs = catalog.programs
          .filter((p) => !jurisdiction || p.jurisdiction === jurisdiction)
          .map(shownProgram)
          .map((p) => ({
            slug: p.slug,
            jurisdiction: p.jurisdiction,
            display_name: p.display_name,
            default_period: defaultPeriodFor(p),
            primary_output: p.primary_output,
            published_outputs: p.certified_outputs,
            acknowledged_incomplete: p.acknowledged_incomplete,
            ...(isPaused(p.slug) && { paused: true }),
          }));
        // A paused program's rules stay findable, for questions about the law;
        // the same rules under another program would be a way round the pause.
        const matches = search
          ? searchOutputs(search, { jurisdiction }).filter((m) => !pausedSnapOf(getProgram(m.program)!, m.output))
          : null;
        return {
          release: catalog.release_tag,
          programs,
          total_programs: catalog.programs.length,
          ...(matches !== null && {
            search_matches: matches.map((m) => ({
              program: m.program,
              name: m.output.name,
              legal_id: m.output.id,
              entity: m.output.entity,
              semantics: m.output.semantics,
              unit: m.output.unit,
              published_output: m.output.certified,
              ...(withheldFor(m.program, m.output.name) && { not_available: true }),
              ...(m.unmatched && { unmatched_terms: m.unmatched }),
            })),
          }),
        };
      }),
    }),

    describe_program: tool({
      description:
        "Describe one program's computable surface: its entities, member relations, published outputs, and input slots (name:dtype, defaults applied when omitted). Call this ONCE, without inputs_search, before the first compute for a program — most programs fit in one response. Only call again with `inputs_search` if the response reports omitted slots and you need one it didn't show.",
      parameters: z.object({
        program: z.string().describe("Program slug from list_programs, e.g. 'us-co-snap'."),
        inputs_search: z
          .string()
          .optional()
          .describe("Case-insensitive filter over input slot names, e.g. 'income' or 'shelter'."),
      }),
      execute: timed(async ({ program: slug, inputs_search }) => {
        const program = programOr404(slug);
        if (isErr(program)) return program;
        return describeProgramPayload(program, inputs_search);
      }),
    }),

    compute: tool({
      description:
        "Run an encoded program against a scenario and return its primary output plus all published outputs, with citations. Facts are input-slot overrides on top of documented defaults; everything else stays defaulted. If the result flags acknowledged_incomplete outputs, tell the user that part of the rule chain is not fully encoded yet.",
      parameters: z.object({
        program: z.string().describe("Program slug from list_programs, e.g. 'us-ny-snap'."),
        period: PeriodSchema,
        facts: FactsSchema.optional(),
        members: MembersSchema.optional(),
        extra_outputs: z
          .array(z.string())
          .optional()
          .describe("Additional encoded output names to include in the same run (e.g. intermediate deductions for a breakdown)."),
      }),
      execute: inTurn(async ({ program: slug, period, facts, members, extra_outputs }, step) => {
        const program = programOr404(slug);
        if (isErr(program)) {
          // A paused cash program refuses the State's paused SNAP beside it.
          const encoded = getProgram(slug);
          const refused = (extra_outputs ?? []).flatMap((name) => {
            const snap = encoded && pausedSnapNamed(encoded, name);
            return snap ? [{ name, ...pausedProgram(snap) }] : [];
          });
          return refused.length > 0 ? { ...program, extra_outputs_errors: refused } : program;
        }
        try {
          // An unknown extra_outputs name must not fail the whole compute — the
          // main calculation is still valid, and failing it costs the model a
          // full retry round-trip (the dominant latency flake before this).
          // Skip unknown names and report them with suggestions instead.
          const extraErrors: Array<{ name: string; error: string; suggestions?: string[]; kind?: string; program?: string }> = [];
          const validExtras = extra_outputs?.filter((name) => {
            try {
              const output = resolveOutput(program, name);
              const paused = pausedSnapOf(program, output);
              const withheld = withheldFor(program.slug, output.name);
              if (paused) extraErrors.push({ name, ...pausedProgram(paused) });
              else if (withheld) extraErrors.push({ name, ...withheldReply(program.slug, withheld) });
              else return true;
              return false;
            } catch (err) {
              if (err instanceof UnknownOutputError) {
                extraErrors.push({ name, error: err.message, suggestions: err.suggestions });
                return false;
              }
              throw err;
            }
          });
          // A program whose main result isn't given still has the results that were
          // asked for besides.
          const reason = withheldFor(program.slug, program.primary_output);
          if (reason) {
            const refused = withheldReply(program.slug, reason);
            if (!validExtras?.length) return extraErrors.length === 0 ? refused : { ...refused, extra_outputs_errors: extraErrors };
            extraErrors.push({ name: program.primary_output, ...refused });
          }
          const { period: at, year } = periodFor(program, period);
          period = at;
          const sent: BuildOptions = { program, period, facts, members, ...(reason ? { outputsOverride: validExtras } : { extraOutputs: validExtras }) };
          const { options, ready, named } = settle(sent, readyChat);
          // What was asked besides on how the office handles a case stands beside
          // an amount that is withheld for a fact that the calculation doesn't use.
          const others = (validExtras ?? []).map((name) => resolveOutput(program, name).name).filter((name) => isOtherResult(program, name));
          const withOthers = async (refused: MemberRefusal) => {
            if (!refused.other_results_stand || others.length === 0) return refused;
            // The refusal stands without them too.
            const beside = await computeProgram({ ...options, extraOutputs: undefined, outputsOverride: others }).catch(() => null);
            return beside ? { ...refused, other_results: withoutWithheld(program, beside).outputs } : refused;
          };
          const question = await askedFirst(options);
          if (question) return question;
          const before = stillBarred(options) ?? notCorrected(options);
          if (before) return withOthers(before);
          const missing = agesMissing(options, step) ?? stillHomeless(options, readyChat);
          if (missing) return missing;
          const open = undeterminedFor(options, ready);
          const under = linesFor(withoutUnaskedNo(options, chat));
          for (const one of [open, under]) one.catch(() => {}); // They're read below; the refusal doesn't hang on their runs.
          const [full, barred] = await Promise.all([computeProgram(options), refusalFor(options, sent)]);
          if (barred) return withOthers(barred);
          const undetermined = await open;
          if (undetermined?.kind === "snap_not_determined") return undetermined;
          const disputed = await disputedLimits(options, full.outputs);
          for (const name of disputed) extraErrors.push({ name, ...NY_LIMIT_NOTICE });
          const whole = withoutWithheld(program, disputed.size ? withoutFigures(full, disputed) : full);
          const allowance = await allowanceFor(options, whole, undetermined, ready);
          const differs = ({ name }: { name: string }) => allowance?.differ.has(name) ?? false;
          if (allowance && "kind" in allowance.instead) {
            const requested = validExtras?.map((name) => resolveOutput(program, name).name);
            const kept = whole.outputs.filter((one) => requested?.includes(one.name) && !differs(one) && !besideNothing(options, one.name, one.value));
            return {
              ...allowance.instead,
              ...(kept.length && { other_results: kept, applied: { period: whole.period, disclosures: whole.applied.disclosures } }),
              ...(disputed.size && { extra_outputs_errors: extraErrors }),
            };
          }
          const { provenance, stamps, ...shaped } = allowance ? withoutFigures(whole, allowance.differ) : whole;
          const lines = await under;
          const above = (one: { name: string; value: unknown }) => besideNothing(options, one.name, one.value);
          const rest = { ...shaped, outputs: shaped.outputs.filter((one) => !above(one)) };
          for (const { name } of whole.outputs.filter(differs)) extraErrors.push({ name, ...allowance!.instead });
          for (const { name } of shaped.outputs.filter(above)) extraErrors.push({ name, ...beforeDecided(name) });
          const income = questionInstead(program.slug, rest);
          if (income) return extraErrors.length === 0 ? income : { ...income, extra_outputs_errors: extraErrors };
          const headline = rest.outputs.find((o) => o.name === program.primary_output);
          const result = { ...year, ...rest, ...given(options, program.primary_output, headline?.value, lines, named) };
          onProvenance?.({ type: "provenance", tool: "compute", program: program.slug, stamps, provenance });
          return extraErrors.length === 0
            ? result
            : {
                ...result,
                extra_outputs_errors: extraErrors,
                extra_outputs_note:
                  "These extra_outputs names were SKIPPED (each with its error, an unknown name with suggestions) — every other output above was computed normally. Re-request a skipped output (once, via a suggested name) only if it is essential to the user's question.",
              };
        } catch (err) {
          try {
            return asToolError(err, program, period);
          } catch {
            return engineFailure(err);
          }
        }
      }),
    }),

    lookup_value: tool({
      description:
        "Read a single encoded output — a threshold, limit, deduction amount, or any intermediate value — by name. Routes the query to the right entity automatically. Facts still apply: size-indexed values (income limits, maximum allotments) need the relevant count input from describe_program. A value read through a count of qualifying members (a credit maximum indexed by qualifying children) needs members[], and its member_checks show whether each member counted. A judgment about a person returns the first listed person's value; only if member_checks list that judgment does the result cover the other members.",
      parameters: z.object({
        program: z.string().describe("Program slug from list_programs."),
        output: z.string().describe("Output name (or legal id) exactly as returned by describe_program or list_programs search."),
        period: PeriodSchema,
        facts: FactsSchema.optional(),
        members: MembersSchema.optional(),
      }),
      execute: inTurn(async ({ program: slug, output, period, facts, members }, step) => {
        const program = programOr404(slug, output);
        if (isErr(program)) return program;
        try {
          const meta = resolveOutput(program, output);
          const paused = pausedSnapOf(program, meta);
          if (paused) return pausedProgram(paused);
          const reason = withheldFor(program.slug, meta.name);
          if (reason) return withheldReply(program.slug, reason);
          const { period: at, year } = periodFor(program, period, meta);
          period = at;
          const tableValue = isTableValue(program, meta.name);
          const sent: BuildOptions = { program, period, facts, members, outputsOverride: [meta.name] };
          const { options, ready, named } = settle(sent, readyChat);
          const other = isOtherResult(program, meta.name);
          const question = await askedFirst(options, { tableValue, other });
          if (question) return question;
          const before = tableValue ? undefined : stillBarred(options) ?? (other ? undefined : notCorrected(options));
          if (before && !(before.other_results_stand && other)) return before;
          const missing = tableValue ? null : (other ? null : agesMissing(options, step)) ?? stillHomeless(options, readyChat);
          if (missing) return missing;
          const personal = memberRules(program).some((rule) => rule.name === meta.name);
          const open = tableValue ? Promise.resolve(null) : undeterminedFor(options, ready, personal);
          const under = tableValue ? Promise.resolve([]) : linesFor(withoutUnaskedNo(options, chat));
          for (const one of [open, under]) one.catch(() => {}); // As in compute.
          const [full, barred] = await Promise.all([computeProgram(options), tableValue ? null : refusalFor(options, sent)]);
          if (barred) return barred;
          const undetermined = await open;
          if (undetermined?.kind === "snap_not_determined") return undetermined;
          const whole = withoutWithheld(program, full);
          if ((await disputedLimits(options, whole.outputs)).has(meta.name)) return NY_LIMIT_NOTICE;
          const allowance = tableValue ? null : await allowanceFor(options, whole, undetermined, ready);
          if (allowance?.differ.has(meta.name)) return allowance.instead;
          const lines = await under;
          const shaped = allowance ? withoutFigures(whole, allowance.differ) : whole;
          const income = questionInstead(program.slug, shaped);
          if (income) return income;
          onProvenance?.({
            type: "provenance",
            tool: "lookup_value",
            program: program.slug,
            stamps: shaped.stamps,
            provenance: shaped.provenance,
          });
          const value = shaped.outputs.find((o) => o.name === meta.name);
          if (besideNothing(options, meta.name, value?.value)) return beforeDecided(meta.name);
          // A failed judgment names only what its inputs don't meet, as in
          // compute; one that holds lists the rule's whole requirement.
          const requires = value?.value === "not_holds" ? value.requires : meta.requires;
          // Name the law applied only for a value the engine returned.
          const amended = value?.value != null ? lookupAmendment(program, meta, shaped.period) : undefined;
          return {
            program: program.slug,
            ...year,
            name: meta.name,
            ...(ready.some(({ kind }) => kind === "energy_aid_missing") && { compared_energy: true }),
            label: labelFor(meta.name),
            legal_id: meta.id,
            entity: meta.entity,
            semantics: meta.semantics,
            unit: meta.unit,
            value: value?.value ?? null,
            ...(shaped.not_calculated && { not_calculated: shaped.not_calculated }),
            // With a members list: the gates this value counts members
            // through, or the looked-up gate itself (`value` is member 1's),
            // per member, read like compute's.
            ...(shaped.member_checks && { member_checks: shaped.member_checks }),
            ...(!shaped.not_calculated && meta.semantics === "judgment" && (meta.requires || value?.requires_any) && {
              ...(requires && { requires }),
              ...(value?.requires_any && { requires_any: value.requires_any }),
              ...(meta.requires_partial && { requires_partial: true }),
            }),
            published_output: meta.certified,
            acknowledged_incomplete: meta.acknowledged_incomplete,
            incomplete_note: meta.acknowledged_incomplete
              ? `Flagged in the program spec as not fully encoded: ${meta.name}.`
              : null,
            source: meta.source,
            url: meta.id ? citationUrl(meta.id) : null,
            ...(amended && { amended_by: amended }),
            applied: shaped.applied,
            ...(!tableValue && given(options, meta.name, value?.value, lines, named)),
          };
        } catch (err) {
          try {
            return asToolError(err, program, period);
          } catch {
            return engineFailure(err);
          }
        }
      }),
    }),

    fetch_citation: tool({
      description:
        "Pull the legal text behind a legal id returned by compute or lookup_value, e.g. 'us:statutes/7/2017/a' or 'us-co:regulations/10-ccr-2506-1/4.207.3'. Use when the user asks for the source of a number or rule. When the result carries `amended_by`, a later statute amended the law behind this text and the encoded rules apply the amended provision for periods from its `applies_from`: for those periods, cite `amended_by` (its text, citation and enacting law) as the law the encoded rules applied.",
      parameters: z.object({
        legal_id: z
          .string()
          .describe("Legal id from a compute/lookup result or citation list. Strip any '#rule_name' suffix."),
      }),
      execute: timed(({ legal_id }) => fetchCitation(legal_id)),
    }),
  };
}

/** The tool set without a provenance sink, for scripts and tests. */
export const tools = createTools();
