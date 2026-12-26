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

import { amountYear } from "./amount-years";
import { periodStartDate } from "./annual-updates";
import { getCatalog, getProgram, searchOutputs, type CatalogProgram } from "./catalog";
import { citationUrl, fetchCitation } from "./citations";
import { programDisclosures } from "./catalog-overlay";
import {
  abroadIn, CHECK_OUTPUTS, checkCredit, checkEitc, CREDIT, CREDIT_OUTPUTS, creditTurn, deniedIn, EITC, EITC_OUTPUTS, heldOutputs, isHeld, leftOutOf, otherIncomeIn, otherMoneyIn, saysDenied, stoppedCredit, TAX, type CheckedCredit,
  type HeldCredit,
} from "./child-tax-credit";
import { describeProgramPayload } from "./describe";
import { EngineError } from "./engine";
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
  computeProgram,
  defaultPeriodFor,
  labelFor,
  lookupAmendment,
  memberCountSlotNames,
  nearestNames,
  resolveOutput,
  shownValue,
  type BuildOptions,
  type RuleProvenance,
  type ShapedResult,
  type Stamps,
} from "./request-builder";
import { resultOf, takenAsGiven, type Given } from "./snap-given";
import { ageContradiction, questionBefore, SNAP_TABLE_VALUES, type ChatTurn, type HouseholdQuestion } from "./snap-household";
import { memberRefusal, memberRules, type MemberRefusal } from "./snap-members";
import { undeterminedSnap } from "./snap-undetermined";
import { activeStops, besideLookup, DENIED, familyAtZero, publishedResults, withoutStopped, type Family, type Stop } from "./stopped-results";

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
    "Evaluation period, YYYY-MM or YYYY, subject to encoded formula and parameter coverage. Defaults to the current month (current year for annual programs) — only pass this when the user asks about a different time. A missing formula version or parameter value returns a coverage limitation instead of an amount or eligibility verdict."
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

/** In place of a result that stopped-results.ts takes out. */
type StoppedCall = { error: string; kind: "result_stopped"; program: string; hint: string };

function stoppedCall(slug: string, stops: readonly Stop[]): StoppedCall {
  return {
    error: stops.map((stop) => stop.sentence).join(" "),
    kind: "result_stopped",
    program: slug,
    hint: "Reply with the sentences in `error`, word for word. Don't say $0, \"not met\" or \"not eligible\", and don't try again without a fact the user gave or with a deduction or limit of your own.",
  };
}

/** In place of the results of a year whose amounts the rules don't hold yet. */
const yearCall = (slug: string, sentence: string): StoppedCall => ({
  error: sentence,
  kind: "result_stopped",
  program: slug,
  hint: "Reply with the sentence in `error`, word for word. Give no amount for the year it names, not from memory either, and none of an earlier year for it.",
});

/** In place of an amount that the law has raised or replaced since. */
const lookInstead = ({ program, sentence, instead }: Stop) => ({
  error: sentence,
  kind: "look_up_instead" as const,
  program,
  hint: `Look up ${instead} in this program with the same facts, and give that. Never give the law's older amount.`,
});

/** In place of the child tax credit where the check doesn't pass it. */
const heldCredit = (credit: HeldCredit) => ({
  error: credit.sentence,
  kind: credit.state === "asks" ? "family_facts_missing" as const : "result_stopped" as const,
  program: TAX,
  hint: credit.state === "asks"
    ? `If the user already said this, state it (${credit.waits_for!.join(", ")}; 0 only where they said there is none), keep every other fact, and call again. Otherwise the app asks it: write no text of your own.`
    : "The app writes the whole answer: write no text of your own, and don't calculate again without a fact the user gave.",
  child_tax_credit: credit,
});

const startOf = ({ program, period }: BuildOptions) => periodStartDate(period?.trim() || defaultPeriodFor(program));

/** In place of an amount that came out at $0 because a fact about the family
 *  is missing. */
const familyQuestion = ({ program, question, facts }: Family) => ({
  error: question,
  kind: "family_facts_missing" as const,
  program,
  hint: `If the user already said this, "no" included, state it in ${facts.join(", ")} (true or false for each) and call again. Otherwise ask it, word for word. Never give $0 for it.`,
});

/** The program, or the error to return in its place. describe_program,
 *  compute and lookup_value all start here, so a paused program never reaches
 *  the engine and its inputs are never offered. */
function programOr404(slug: string): CatalogProgram | PausedProgram | { error: string; known_slugs: string[] } {
  const program = getProgram(slug);
  if (program) return isPaused(program.slug) ? pausedProgram(program.slug) : program;
  return {
    error: `unknown program: ${slug}`,
    known_slugs: nearestNames(slug, getCatalog().programs.map((p) => p.slug), 8),
  };
}

/** Those of these results that belong to a paused State's SNAP, each with its
 *  refusal. Florida's cash program holds that State's food stamp rules: they
 *  are refused as SNAP also while the cash program is stopped as a whole. */
function foodStampsAmong(slug: string, names: readonly string[] = []) {
  const program = getProgram(slug);
  return names.flatMap((name) => {
    const output = program?.outputs.find((o) => o.name === name || o.id === name);
    const paused = program && output ? pausedSnapOf(program, output) : null;
    return paused ? [{ name, ...pausedProgram(paused) }] : [];
  });
}

/** The question to put before this SNAP result, or null. A wrong input name
 *  comes before it: buildRequest throws the error that names it. */
function beforeSnap(options: BuildOptions, tableValue: boolean, chat?: readonly ChatTurn[]): HouseholdQuestion | null {
  const question = (chat && questionBefore(options.program, chat, tableValue)) ?? (tableValue ? null : ageContradiction(options.program, options));
  if (question) buildRequest(options);
  return question;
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

/** Wrap a tool executor so every object result carries `_ms` (execution time)
 *  and the server logs a timing line. This is how we attribute latency between
 *  engine work (fast) and LLM round-trips (slow). */
function timed<A, R>(name: string, execute: (args: A) => Promise<R>): (args: A) => Promise<R> {
  return async (args: A) => {
    const started = Date.now();
    const result = await execute(args);
    const ms = Date.now() - started;
    const bytes = JSON.stringify(result)?.length ?? 0;
    console.log(`[finbot:timing] tool ${name} ${ms}ms ${bytes}B`);
    if (isErr(result)) {
      const shownArgs = JSON.stringify(args, (_, v) => (typeof v === "string" && v.length > 80 ? shownValue(v) : v));
      console.warn(`[finbot:tool-error] ${name} args=${shownArgs} result=${JSON.stringify(result)}`);
    }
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
 *  route always gives it; scripts and tests of the calculation don't.
 *  `earlier` are the calls of the chat's earlier answers. */
export function createTools(
  onProvenance?: (event: ProvenanceAnnotation) => void, chat?: readonly ChatTurn[], earlier: ReadonlyArray<{ toolName: string; args: unknown }> = []
) {
  /** Programs this answer was refused for because a member can't get SNAP. In a
   *  chat that holds for the rest of the answer: leaving the member out of the
   *  next call would bring the amount back. */
  const barredHere = new Map<string, MemberRefusal>();
  const noteBarred = (refusal: MemberRefusal) => {
    if (chat && refusal.kind === "member_cannot_get_snap") barredHere.set(refusal.program, refusal);
  };
  /** The federal tax calls of the chat, this answer's included. */
  const taxCalls = [...earlier];
  const noteTax = ({ program, facts, members }: BuildOptions) => {
    if (chat && program.slug === TAX) taxCalls.push({ toolName: "compute", args: { program: TAX, facts, members } });
  };
  /** What stopped-results.ts takes out of a result with these facts. In a chat
   *  an entry holds for the rest of the answer: the next call would only have
   *  to leave the family's income out. A credit that was denied before holds
   *  for the whole chat, also where only the visitor said so. */
  const stoppedHere = new Map<string, Set<Stop>>();
  const stopsFor = (options: BuildOptions): Stop[] => {
    const { program, facts, members } = options;
    const earlier = stoppedHere.get(program.slug) ?? new Set<Stop>();
    const denied = chat && program.slug === TAX && (deniedIn(chat) || taxCalls.some(saysDenied)) ? [DENIED] : [];
    const stops = activeStops(program.slug, facts, members, [...earlier, ...denied], startOf(options));
    if (chat) stoppedHere.set(program.slug, new Set([...earlier, ...stops.filter((stop) => stop.when && !stop.answersWithout)]));
    return stops;
  };
  const creditHere = creditTurn();
  /** Whether the child tax credit among these results can be given; null where
   *  there is none. A second calculation gives what the check reads: the first
   *  one holds only what was asked for. */
  const creditFor = async (options: BuildOptions, stops: readonly Stop[], shaped: ShapedResult): Promise<{ credit: CheckedCredit | null; assumes?: string }> => {
    const { program, facts, members } = options;
    if (program.slug !== TAX) return { credit: null };
    const found = shaped.outputs.filter((output) => CREDIT_OUTPUTS.includes(output.name));
    // An entry that takes out one of the two credits stops the answer as well.
    const stop = stops.find(({ outputs = [] }) => [CREDIT, EITC].some((name) => outputs.includes(name)) && shaped.outputs.some(({ name }) => outputs.includes(name)));
    // The earned income credit, where there is one.
    const earned = shaped.outputs.some((output) => EITC_OUTPUTS.includes(output.name) && output.value !== 0);
    if (!stop && !earned && found.length === 0) return { credit: null };
    const said = {
      inputs: program.inputs, facts, members, abroad: Boolean(chat && abroadIn(chat)), income: Boolean(chat && otherIncomeIn(chat)),
      leftOut: chat ? leftOutOf(program.inputs, taxCalls, facts, members) : {},
    };
    let credit: CheckedCredit | null = null;
    if (stop) credit = stoppedCredit(stop.sentence, stop === DENIED);
    else if (found.some((output) => output.value !== 0)) {
      const results = await computeProgram({ ...options, extraOutputs: undefined, outputsOverride: [...CHECK_OUTPUTS] }).then(
        ({ outputs }) => outputs,
        (err) => {
          console.error("[finbot] child tax credit check failed:", err);
          return null;
        }
      );
      credit = checkCredit({
        ...said, start: periodStartDate(shaped.applied.period), results, amounts: getCatalog().amounts, said: Boolean(chat && otherMoneyIn(chat)),
      });
    }
    const eitc = earned && !stop ? checkEitc(said) : null;
    if (eitc && "held" in eitc && !isHeld(credit)) credit = eitc.held;
    return { credit: chat ? creditHere(credit, facts) : credit, ...(eitc && "assumes" in eitc && { assumes: eitc.assumes }) };
  };
  /** What a SNAP result took as given, for the line under the answer. */
  const given = (options: BuildOptions, name: string, value: unknown): { taken_as_given?: Given } =>
    options.program.program_id === "snap" ? { taken_as_given: { result: resultOf(name, value), facts: takenAsGiven(options) } } : {};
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
      execute: timed("list_programs", async ({ jurisdiction, search }) => {
        const catalog = getCatalog();
        const programs = catalog.programs
          .filter((p) => !jurisdiction || p.jurisdiction === jurisdiction)
          .map((p) => ({
            slug: p.slug,
            jurisdiction: p.jurisdiction,
            display_name: p.display_name,
            default_period: defaultPeriodFor(p),
            ...publishedResults(p),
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
      execute: timed("describe_program", async ({ program: slug, inputs_search }) => {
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
      execute: timed("compute", async ({ program: slug, period: requested, facts, members, extra_outputs }) => {
        const program = programOr404(slug);
        if (isErr(program)) {
          const skipped = "kind" in program ? foodStampsAmong(slug, extra_outputs) : [];
          return skipped.length > 0 ? { ...program, extra_outputs_errors: skipped } : program;
        }
        const { period, past } = amountYear(program, requested, chat);
        try {
          // An unknown extra_outputs name must not fail the whole compute — the
          // main calculation is still valid, and failing it costs the model a
          // full retry round-trip (the dominant latency flake before this).
          // Skip unknown names and report them with suggestions instead.
          const extraErrors: Array<{ name: string; error: string; suggestions?: string[]; kind?: string; program?: string }> = [];
          const validExtras = extra_outputs?.filter((name) => {
            try {
              const paused = pausedSnapOf(program, resolveOutput(program, name));
              if (paused) extraErrors.push({ name, ...pausedProgram(paused) });
              return !paused;
            } catch (err) {
              if (err instanceof UnknownOutputError) {
                extraErrors.push({ name, error: err.message, suggestions: err.suggestions });
                return false;
              }
              throw err;
            }
          });
          const options: BuildOptions = { program, period, facts, members, extraOutputs: validExtras };
          noteTax(options);
          if (past) return yearCall(program.slug, past);
          const refusal = beforeSnap(options, false, chat) ?? barredHere.get(program.slug);
          if (refusal) return refusal;
          const [full, barred, undetermined] = await Promise.all([computeProgram(options), memberRefusal(options), undeterminedSnap(options)]);
          if (barred) noteBarred(barred);
          const withheld = barred ?? undetermined;
          if (withheld) return withheld;
          const stops = stopsFor(options);
          if (program.certified_outputs.every((name) => stops.some((stop) => stop.outputs?.includes(name)))) return stoppedCall(program.slug, stops);
          const family = familyAtZero(program.slug, stops, facts, members, full.outputs);
          if (family && !family.answered) return familyQuestion(family);
          const { credit, assumes } = await creditFor(options, stops, full);
          const held: Stop[] = isHeld(credit) && !stops.some((stop) => stop.outputs?.includes(CREDIT))
            ? [{ program: TAX, missing: [], outputs: heldOutputs(credit), sentence: credit.sentence, waitsFor: credit.waits_for }]
            : [];
          const { provenance, stamps, ...rest } = withoutStopped(program, full, [...stops, ...held], family?.none);
          const headline = rest.outputs.find((o) => o.name === program.primary_output) ?? rest.outputs.find((o) => o.published_output);
          const result = { ...rest, ...(credit && { child_tax_credit: credit }), ...(assumes && { earned_income_credit: { assumes } }), ...given(options, headline?.name ?? program.primary_output, headline?.value) };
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
            console.error("[finbot] compute failed:", err, "program:", slug, "facts:", facts);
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
      execute: timed("lookup_value", async ({ program: slug, output, period: requested, facts, members }) => {
        const program = programOr404(slug);
        if (isErr(program)) {
          const [snap] = "kind" in program ? foodStampsAmong(slug, [output]) : [];
          return snap ? pausedProgram(snap.program) : program;
        }
        const { period, past } = amountYear(program, requested, chat);
        try {
          const meta = resolveOutput(program, output);
          const paused = pausedSnapOf(program, meta);
          if (paused) return pausedProgram(paused);
          const old = activeStops(program.slug).find(({ outputs, instead }) => instead && outputs!.includes(meta.name));
          if (old) return lookInstead(old);
          const options: BuildOptions = { program, period, facts, members, outputsOverride: [meta.name] };
          noteTax(options);
          if (past) return yearCall(program.slug, past);
          const tableValue = SNAP_TABLE_VALUES.has(meta.name);
          const refusal = beforeSnap(options, tableValue, chat) ?? (tableValue ? undefined : barredHere.get(program.slug));
          if (refusal) return refusal;
          // A rule about one person (citizenship, say) rests on no income limit.
          const personal = tableValue || memberRules(program).some((rule) => rule.name === meta.name);
          const [shaped, barred, undetermined] = await Promise.all([
            computeProgram(options), tableValue ? null : memberRefusal(options), personal ? null : undeterminedSnap(options),
          ]);
          if (barred) noteBarred(barred);
          const withheld = barred ?? undetermined;
          if (withheld) return withheld;
          const stops = stopsFor(options);
          const { credit, assumes } = await creditFor(options, stops, shaped);
          if (isHeld(credit)) return heldCredit(credit);
          const stop = stops.find(({ outputs }) => outputs?.includes(meta.name));
          if (stop) return stoppedCall(program.slug, [stop]);
          const family = familyAtZero(program.slug, stops, facts, members, shaped.outputs);
          if (family && !family.answered) return familyQuestion(family);
          onProvenance?.({
            type: "provenance",
            tool: "lookup_value",
            program: program.slug,
            stamps: shaped.stamps,
            provenance: shaped.provenance,
          });
          const value = shaped.outputs.find((o) => o.name === meta.name);
          const beside = besideLookup(program.slug, stops, meta.name, family?.none);
          // A failed judgment names only what its inputs don't meet, as in
          // compute; one that holds lists the rule's whole requirement.
          const requires = value?.value === "not_holds" ? value.requires : meta.requires;
          // Name the law applied only for a value the engine returned.
          const amended = value?.value != null ? lookupAmendment(program, meta, shaped.period) : undefined;
          return {
            program: program.slug,
            name: meta.name,
            label: labelFor(meta.name),
            legal_id: meta.id,
            entity: meta.entity,
            semantics: meta.semantics,
            unit: meta.unit,
            value: value?.value ?? null,
            // With a members list: the gates this value counts members
            // through, or the looked-up gate itself (`value` is member 1's),
            // per member, read like compute's.
            ...(shaped.member_checks && { member_checks: shaped.member_checks }),
            ...(meta.semantics === "judgment" && (meta.requires || value?.requires_any) && {
              ...(requires && { requires }),
              ...(value?.requires_any && { requires_any: value.requires_any }),
              ...(meta.requires_partial && { requires_partial: true }),
            }),
            published_output: meta.certified,
            ...(beside.length > 0 && { not_calculated: beside }),
            acknowledged_incomplete: meta.acknowledged_incomplete,
            incomplete_note: meta.acknowledged_incomplete
              ? `Flagged in the program spec as not fully encoded: ${meta.name}.`
              : null,
            source: meta.source,
            url: meta.id ? citationUrl(meta.id) : null,
            ...(amended && { amended_by: amended }),
            applied: shaped.applied,
            ...(credit && { child_tax_credit: credit }),
            ...(assumes && EITC_OUTPUTS.includes(meta.name) && { earned_income_credit: { assumes } }),
            ...(!tableValue && given(options, meta.name, value?.value)),
          };
        } catch (err) {
          try {
            return asToolError(err, program, period);
          } catch {
            console.error("[finbot] lookup_value failed:", err, "program:", slug, "output:", output);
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
      execute: timed("fetch_citation", async ({ legal_id }) => {
        try {
          return await fetchCitation(legal_id);
        } catch (err) {
          console.error("[finbot] fetch_citation failed:", err);
          throw err;
        }
      }),
    }),
  };
}

/** The tool set without a provenance sink, for scripts and tests. */
export const tools = createTools();
