/**
 * What must happen everywhere to a result that stopped-results.ts names. No
 * engine: the stand-in answers every rule with one amount or "not met", so
 * whatever isn't taken out shows. The real engine is in
 * stopped-results-engine.test.ts.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { runInNewContext } from "node:vm";
import type { ToolInvocation } from "ai";
import { convertArrayToReadableStream } from "ai/test";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { passing } from "../../scripts/mock-engine";
import { answers } from "../../scripts/snap-scenarios";
import { getCatalog, getProgram } from "./catalog";
import { CREDIT_OUTPUTS, DENIAL_FACTS, SENTENCES, withoutHeldCredit } from "./child-tax-credit";
import { runCompiled, type ExecutionRequest, type ExecutionResponse, type OutputValue } from "./engine";
import { legalIdToUrl } from "./legal-links";
import { formatValue } from "./money";
import { answerStream, withoutPausedResults, type ToolOutcome } from "./paused-answer";
import { pausedReply, pausedSnapOf } from "./paused-programs";
import { detectProgramSlugs } from "./prefetch";
import { buildSystemPrompt } from "./prompts";
import { queryKey, type Facts } from "./request-builder";
import type { ChatTurn } from "./snap-household";
import { activeStops, FAMILIES, familyAtZero, partialStops, publishedResults, STOPS, withoutOneByOne, withoutStopped, type Stop } from "./stopped-results";
import { createTools } from "./tools";

vi.mock("./engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./engine")>()),
  runCompiled: vi.fn(),
}));

/** The amount the stand-in gives for every rule, but for one that is $0, and
 *  the child tax credit, which has a check and tests of its own
 *  (child-tax-credit.test.ts). */
let amount = "5";
let zero: string | null = null;
async function standIn(slug: string, request: ExecutionRequest): Promise<ExecutionResponse> {
  const judged = new Set(getProgram(slug)!.outputs.filter((o) => o.semantics === "judgment").map(queryKey));
  return {
    metadata: { requested_mode: request.mode, actual_mode: request.mode, fallback_reason: null },
    results: request.queries.map((query) => ({
      entity_id: query.entity_id,
      period: query.period as ExecutionResponse["results"][number]["period"],
      outputs: Object.fromEntries(query.outputs.map((key): [string, OutputValue] => {
        const name = key.split("#").pop()!;
        return [key, judged.has(key)
          ? { kind: "judgment", name, id: key, outcome: passing(name) ?? "not_holds" }
          : { kind: "scalar", name, id: key, dtype: "decimal", value: { kind: "decimal", value: name === zero ? "0" : CREDIT_OUTPUTS.includes(name) ? "0" : amount } }];
      })),
    })),
  };
}

const onProvenance = vi.fn();
const tools = createTools(onProvenance);
type Result = Record<string, unknown> & {
  error?: string; kind?: string; primary_output?: string | null; outputs?: Array<{ name: string }>;
  not_calculated?: Array<{ outputs: string[]; reason: string }>;
};
async function call(tool: { execute?: unknown }, args: object): Promise<Result> {
  const { _ms, ...rest } = await (tool.execute as (args: object, options: object) => Promise<Result>)(args, {});
  expect(typeof _ms).toBe("number");
  return rest;
}

const slotsOf = (slug: string) => new Map(Object.values(getProgram(slug)!.inputs).flat().map((slot) => [slot.name, slot] as const));
/** A value that isn't the default. */
const state = (slug: string, slot: string): Facts => {
  const { dtype } = slotsOf(slug).get(slot)!;
  return { [slot]: dtype === "bool" ? true : dtype === "date" ? "2026-01-20" : 500 };
};
const whole = STOPS.filter((stop) => !stop.outputs);
/** The entries that hold always or where a fact is stated. Those for a credit,
 *  for earlier years and for an old amount have tests of their own. */
const partial = STOPS.filter((stop) => stop.outputs && !stop.checked && !stop.before && !stop.instead);
/** The entries that hold for a call, but for those that point elsewhere. */
const holding = (...args: Parameters<typeof activeStops>) => activeStops(...args).filter((stop) => !stop.instead);
/** The facts under which an entry holds: one set for each fact that triggers it. */
function cases({ program, when }: Stop): Facts[] {
  const { facts } = answers(program);
  return when ? when.given.map((slot) => ({ ...facts, ...state(program, slot) })) : [facts];
}
/** A result without the entry that names what is missing from it. */
const text = ({ not_calculated, ...rest }: Result) => JSON.stringify(rest);
const names = (list: readonly string[], json: string) => list.filter((name) => new RegExp(`\\b${name}\\b`).test(json));
/** Whether nothing fills this input: it still starts at 0 or "no". */
const waits = (slug: string) => (name: string) => {
  const slot = slotsOf(slug).get(name);
  return Boolean(slot) && !slot!.aux && (slot!.default === 0 || slot!.default === false);
};
/** What to change once a release fills one of an entry's gaps, or null. The
 *  entry falls only with the last one. */
function gapNote({ program, missing, alsoMissing = [] }: Stop, waiting: (name: string) => boolean): string | null {
  const filled = missing.filter((name) => !waiting(name));
  if (filled.length === 0) return null;
  const open = [...missing.filter(waiting), ...alsoMissing];
  return `${program} no longer waits for ${filled.join(", ")}. If the release fills it in, ${
    open.length > 0 ? `take it out of the entry's list in stopped-results.ts. The entry stays, for ${open.join("; ")}.` : "delete that entry in stopped-results.ts."
  }`;
}
/** Runs `check` with the entry gone, as after a release that fills its gaps. */
async function without<T>(stop: Stop, check: () => T | Promise<T>): Promise<T> {
  const at = STOPS.indexOf(stop);
  STOPS.splice(at, 1);
  try {
    return await check();
  } finally {
    STOPS.splice(at, 0, stop);
  }
}

beforeEach(() => {
  vi.mocked(runCompiled).mockReset();
  vi.mocked(runCompiled).mockImplementation(standIn);
  amount = "5";
  zero = null;
  onProvenance.mockClear();
});

describe("the list", () => {
  it("is these entries", () => {
    expect(STOPS.map(({ program, outputs, when, checked, before, instead }) =>
      `${program}: ${outputs ? "some results" : "all"}${when ? `, with ${when.given[0]}` : ""}${checked ? ", where the check doesn't pass them" : ""}${before ? `, before ${before}` : ""}${instead ? `, for ${instead}` : ""}`
    )).toEqual([
      "us-fl-tca: all", "us-az-tanf: all", "us-ct-tanf: all", "us-de-tanf: all", "us-ca-tanf: all", "us-in-tanf: all", "us-ks-tanf: all", "us-ny-tanf: all",
      "us-il-scretd: all", "us-ut-tanf: some results", "us-ak-tanf: some results", "us-tx-tanf: some results", "us-fiit: some results",
      "us-fiit: some results, where the check doesn't pass them", "us-fiit: some results", "us-fiit: some results, before 2025-01-01",
      "us-fiit: some results, for ctc_phaseout_threshold", "us-ca-snap: some results, for snap_asset_limit", "us-ny-snap: some results, for snap_asset_limit",
      "us-fiit: some results, with prior_deficiency_denial_without_required_eligibility_information",
      "us-ga-tanf: some results, with assistance_unit_included_income",
      "us-tx-tanf: some results, with household_adjusted_gross_income",
      "us-ca-snap: some results, with household_initial_month",
      "us-ny-snap: some results, with household_initial_month",
      "us-co-snap: some results, with initial_application_month",
    ]);
    expect(FAMILIES.map(({ program }) => program)).toEqual(["us-ga-tanf", "us-tx-tanf", "us-al-tanf"]);
  });

  it("still names its gaps, in the words of the pinned release", () => {
    const wrong: string[] = [];
    for (const stop of STOPS) {
      const { program, missing, alsoMissing = [], outputs, under = [], when, instead } = stop;
      const catalogued = getProgram(program);
      if (!catalogued) {
        wrong.push(`${program} isn't in the release: delete its entries in stopped-results.ts`);
        continue;
      }
      const slots = slotsOf(program);
      const note = gapNote(stop, waits(program));
      if (note) wrong.push(note);
      if (missing.length + alsoMissing.length === 0) wrong.push(`${program}: an entry names no gap`);
      for (const name of when?.given ?? []) if (!slots.has(name)) wrong.push(`${program} has no fact ${name}`);
      const results = new Set(catalogued.outputs.map((o) => o.name));
      const named = [...(outputs ?? []), ...under, ...(instead ? [instead] : [])];
      for (const name of named) if (!results.has(name)) wrong.push(`${program} has no result ${name}`);
      // Two kinds are only looked up by name: an old amount, and this part of a credit.
      const lookedUp = instead || outputs?.[0] === "ctc_refundable_maximum_under_subsection_h";
      if (outputs && !lookedUp && !catalogued.certified_outputs.some((name) => outputs.includes(name))) wrong.push(`${program}: an entry names no published result`);
    }
    for (const { program, amounts, facts } of FAMILIES) {
      const results = new Set(getProgram(program)!.outputs.map((o) => o.name));
      for (const name of amounts) if (!results.has(name)) wrong.push(`${program} has no result ${name}`);
      for (const name of facts) if (!slotsOf(program).has(name)) wrong.push(`${program} has no fact ${name}`);
    }
    expect(wrong).toEqual([]);
  });

  it("tells to delete an entry only when the last of its gaps is filled", () => {
    const seconds: Record<string, string> = {
      "us-az-tanf": "current_federal_poverty_level_for_caretaker_relative_family_size", "us-ct-tanf": "payment_standard_for_family",
      "us-ca-tanf": "income_reporting_threshold_under_sections_11265_3_and_11265_47", "us-ks-tanf": "the family's income, which no rule reads",
      "us-ny-tanf": "the rent limit of every county but Albany (rulespec-us#4551)",
      "us-ak-tanf": "the amount in the State's own table: ak_atap is $924 where it says $923 (rulespec-us#4552)",
    };
    for (const [program, second] of Object.entries(seconds)) {
      const stop = STOPS.find((entry) => entry.program === program)!;
      const note = gapNote(stop, (name) => name !== stop.missing[0])!;
      expect(note, program).toContain(`no longer waits for ${stop.missing[0]}. `);
      expect(note, program).toMatch(/The entry stays, for /);
      expect(note.slice(note.indexOf("The entry stays")), program).toContain(second);
      expect(note, program).not.toContain("delete");
    }
    for (const stop of STOPS.filter(({ missing }) => missing.length > 0)) {
      const note = gapNote(stop, () => false)!;
      if (stop.alsoMissing) expect(note, stop.program).toContain(`The entry stays, for ${stop.alsoMissing.join("; ")}.`);
      else expect(note, stop.program).toMatch(/delete that entry in stopped-results\.ts\.$/);
    }
    // No input holds Kansas's income. With one, that gap may be filled.
    expect([...slotsOf("us-ks-tanf").keys()].filter((name) => /income|earn|wage/.test(name))).toEqual([]);
  });

  it("says for each in plain words what is missing and who can tell, with no name from the rules", () => {
    const technical = /[_`]|\bus-|encod|engine|input|slug|spec\b|release|artifact|issue|github|rulespec|review/i;
    for (const { program, sentence, without: label = sentence } of STOPS) {
      expect(sentence, program).toMatch(/^Axiom can('t| give) .* can tell you .*\.$/);
      expect(label, program).toMatch(/^(This is .* without income\. )?Axiom can('t| give) .* can tell you .*\.$/);
      expect(sentence + label, program).not.toMatch(technical);
    }
    for (const { program, question, none } of FAMILIES) {
      expect(question, program).toMatch(/^[A-Z][^.]*\?$/);
      expect(none, program).toMatch(/ is for families with .* can tell you .*\.$/);
      expect(none + question, program).not.toMatch(technical);
    }
  });
});

describe("a program that is stopped as a whole", () => {
  it("is refused in every tool, before the engine, and stays out of the pre-fetch", async () => {
    for (const { program: slug, sentence } of whole) {
      const program = getProgram(slug)!;
      const refusal = { error: `${sentence} I can still explain the law, or estimate other programs.`, kind: "program_paused", program: slug, hint: expect.any(String) };
      expect(pausedReply(slug)).toBe(refusal.error);
      expect(await call(tools.describe_program, { program: slug })).toEqual(refusal);
      expect(await call(tools.compute, { program: slug })).toEqual(refusal);
      // Florida's cash program holds that State's food stamp rules: they are SNAP.
      const refusalOf = (output: (typeof program.outputs)[number]) => {
        const snap = pausedSnapOf(program, output);
        return snap ? { ...refusal, error: pausedReply(snap), program: snap } : refusal;
      };
      for (const output of program.outputs) {
        const { name, id } = output;
        expect(await call(tools.lookup_value, { program: slug, output: id ?? name }), name).toEqual(refusalOf(output));
        expect(await call(tools.compute, { program: slug, extra_outputs: [name] }), name)
          .toEqual(refusalOf(output) === refusal ? refusal : { ...refusal, extra_outputs_errors: [{ name, ...refusalOf(output) }] });
      }
      const food = program.outputs.filter((output) => refusalOf(output) !== refusal).length;
      expect(food > 0, slug).toBe(slug === "us-fl-tca");
      expect(detectProgramSlugs(`${program.display_name}: how much would I get?`)).not.toContain(slug);
    }
    expect(runCompiled).not.toHaveBeenCalled();
    expect(onProvenance).not.toHaveBeenCalled();
  });

  it("comes back when its entry is deleted", async () => {
    for (const stop of whole) {
      const described = await without(stop, () => call(tools.describe_program, { program: stop.program }));
      expect(described, stop.program).toMatchObject({ slug: stop.program, primary_output: getProgram(stop.program)!.primary_output });
      expect(await without(stop, () => call(tools.compute, { program: stop.program })), stop.program).toMatchObject({ outputs: expect.any(Array) });
    }
  });
});

describe("some results of a program", () => {
  it("are nowhere in a compute result, and the others are as they were", async () => {
    for (const stop of partial) {
      const program = getProgram(stop.program)!;
      const besides = holding(stop.program).filter((other) => other !== stop && !stop.outputs!.some((name) => other.outputs!.includes(name)));
      const left = program.certified_outputs.filter((name) => ![stop, ...besides].some((entry) => entry.outputs!.includes(name)));
      for (const facts of cases(stop)) {
        const args = { program: stop.program, facts, extra_outputs: [...stop.outputs!] };
        const label = `${stop.program} ${JSON.stringify(facts)}`;
        // Without the entry they would be there, but for those another entry
        // takes out whatever the facts.
        const others = holding(stop.program).filter((other) => other !== stop).flatMap((other) => other.outputs!);
        const before = await without(stop, () => call(tools.compute, args));
        expect(before.outputs!.map((o) => o.name), label).toEqual(expect.arrayContaining(stop.outputs!.filter((name) => !others.includes(name))));
        onProvenance.mockClear();
        const result = await call(tools.compute, args);
        if (left.length === 0) {
          expect(result, label).toEqual({ error: stop.sentence, kind: "result_stopped", program: stop.program, hint: expect.any(String) });
          expect(onProvenance, label).not.toHaveBeenCalled();
          continue;
        }
        expect(names(stop.outputs!, text(result)), label).toEqual([]);
        expect(result.outputs!.map((o) => o.name).sort(), label).toEqual([...left].sort());
        expect(result.primary_output, label).toBe(left.includes(program.primary_output) ? program.primary_output : null);
        // Where no income was stated, the text says that the amount is without.
        const wider = partialStops(stop.program).find((other) => other !== stop && other.without && stop.outputs!.every((name) => other.outputs!.includes(name)));
        expect(result.not_calculated, label).toContainEqual({
          outputs: expect.arrayContaining(program.certified_outputs.filter((name) => stop.outputs!.includes(name))), reason: wider?.without ?? stop.sentence,
        });
        expect(result.not_calculated!.map((entry) => entry.reason).filter((reason) => reason !== (wider?.without ?? stop.sentence)), label).toEqual(
          besides.filter((other) => program.certified_outputs.some((name) => other.outputs!.includes(name))).map((other) => other.sentence)
        );
        expect(onProvenance, label).toHaveBeenCalledOnce();
      }
    }
  });

  it("take every note, check and derivation about them along", () => {
    const [stop] = partialStops("us-fiit");
    const tax = "income_tax_before_credits";
    const output = (name: string, more: object = {}) => ({
      name, label: name, value: 0, unit: "USD", semantics: "scalar", entity: "TaxUnit", published_output: true, acknowledged_incomplete: true, legal_id: null, ...more,
    });
    const check = (name: string) => ({ name, value: "not_holds" as const, legal_id: null });
    const derivation = { rule_path: [], parameters_used: [] };
    const result = withoutStopped(getProgram("us-fiit")!, {
      program: "us-fiit", display_name: "Tax", period: "2026", member_count: 1, primary_output: "income_tax_before_refundable_credits",
      outputs: [output(tax), output("eitc", { zero_because: [check(tax), check("eitc_allowed")] })],
      member_checks: [{ member: 1, checks: [check(tax), check("eitc_qualifying_child")] }],
      applied: {
        period: "2026", member_count: 1, facts_applied: {}, defaulted_slots: 0, disclosures: [], notes: [`${tax} is odd`, "eitc is odd"],
        unstated_ages: [{ member: 1, slot: "age", passed: [{ rule: tax, tests: [], source: null }], results: [{ ages: "0", outputs: { [tax]: 0, eitc: 0 } }] }],
      },
      citations: [], incomplete_note: `Flagged: ${tax}, eitc.`, provenance: { [tax]: derivation, eitc: derivation },
      stamps: { release_tag: "", corpus_sha: "", engine_ref: "", evaluated_at: "" },
    }, [stop]);
    expect(result.not_calculated).toEqual([{ outputs: expect.arrayContaining([tax]), reason: withoutOneByOne(stop.sentence) }]);
    const { not_calculated, ...rest } = result;
    expect(names(stop.outputs!, JSON.stringify(rest))).toEqual([]);
    expect(rest).toMatchObject({
      primary_output: null, outputs: [{ name: "eitc", zero_because: [{ name: "eitc_allowed" }] }], member_checks: [{ member: 1, checks: [{ name: "eitc_qualifying_child" }] }],
      applied: { notes: ["eitc is odd"], unstated_ages: [{ member: 1, passed: [], results: [{ ages: "0", outputs: { eitc: 0 } }] }] },
      incomplete_note: "Flagged in the program spec as not fully encoded: eitc.", provenance: { eitc: derivation },
    });
  });

  it("are refused by lookup_value, and only these", async () => {
    for (const stop of partial) {
      const program = getProgram(stop.program)!;
      const facts = cases(stop)[0];
      expect(activeStops(stop.program, facts), stop.program).toContain(stop);
      for (const { name, id } of program.outputs) {
        if (!stop.outputs!.includes(name)) continue;
        for (const output of [name, id ?? name]) {
          expect(await call(tools.lookup_value, { program: stop.program, output, facts }), name).toEqual({
            error: stop.sentence, kind: "result_stopped", program: stop.program, hint: expect.any(String),
            ...(stop.outputs!.includes("eitc") && { child_tax_credit: { check: expect.any(Number), state: "stopped", sentence: stop.sentence, both: true } }),
          });
        }
      }
      const other = program.certified_outputs.find((name) => !stop.outputs!.includes(name));
      if (other) expect(await call(tools.lookup_value, { program: stop.program, output: other, facts }), other).toMatchObject({ name: other });
    }
  });

  it("stay where the entry's fact isn't stated", async () => {
    for (const stop of partial.filter((s) => s.when)) {
      const always = holding(stop.program);
      const base = answers(stop.program).facts;
      expect(holding(stop.program, base), stop.program).toEqual(always);
      for (const slot of stop.when!.given) {
        const zero: Facts = { [slot]: slotsOf(stop.program).get(slot)!.dtype === "bool" ? false : 0 };
        expect(holding(stop.program, { ...base, ...zero }), slot).toEqual(always);
        expect(holding(stop.program, base, [{ facts: state(stop.program, slot) }]), slot).toEqual([stop]);
      }
    }
  });

  it("an amount with income stays out, whatever other fact comes with it", async () => {
    for (const { program, when, without: label } of partial.filter((stop) => stop.without)) {
      for (const slot of slotsOf(program).values()) {
        const facts = { ...state(program, slot.name), ...state(program, when!.given[0]) };
        expect(activeStops(program, facts), slot.name).toEqual([expect.objectContaining({ when })]);
        expect(JSON.stringify(await call(tools.compute, { program, facts })), slot.name).not.toContain(label);
      }
    }
    // A deduction that the model finds in the rules doesn't bring it back.
    const facts = { household_has_minor_or_pregnant_member: true, assistance_unit_member_count: 3, assistance_unit_included_income: 600, allowable_earned_income_deductions: 250 };
    expect(await call(tools.compute, { program: "us-ga-tanf", facts })).toMatchObject({ kind: "result_stopped", error: partialStops("us-ga-tanf")[0].sentence });
  });

  it("a credit denied before is the only fact of the income tax that takes both credits out", async () => {
    const denied = "prior_deficiency_denial_without_required_eligibility_information";
    for (const slot of slotsOf("us-fiit").values()) {
      if (slot.dtype !== "bool" && typeof slot.default !== "number") continue;
      const active = holding("us-fiit", state("us-fiit", slot.name));
      if (DENIAL_FACTS.includes(slot.name)) expect(active).toEqual([expect.objectContaining({ sentence: expect.stringContaining("denied before") })]);
      else expect(active, slot.name).toEqual(holding("us-fiit"));
    }
    const result = await call(tools.compute, { program: "us-fiit", facts: { filing_status: 1, taxable_income: 95000, [denied]: true } });
    expect(result.outputs!.map((o) => o.name)).toEqual(["regular_tax_before_credits"]);
    expect(result.not_calculated).toHaveLength(1);
  });

  it("an amount without income says so, in a compute result and in a lookup", async () => {
    const labelled = partial.filter((stop) => stop.without);
    expect(labelled.map((stop) => stop.program)).toEqual(["us-ga-tanf", "us-tx-tanf"]);
    for (const { program, outputs, without: label } of labelled) {
      const reasons = (result: Result) => result.not_calculated?.map((entry) => entry.reason);
      expect(reasons(await call(tools.compute, { program })), program).toEqual([label]);
      const always = holding(program).flatMap((stop) => stop.outputs!);
      for (const output of outputs!.filter((name) => !always.includes(name))) {
        expect(reasons(await call(tools.lookup_value, { program, output })), output).toEqual([label]);
      }
    }
  });

  it("$0 is a question about the family while nobody said who is in it", async () => {
    amount = "0";
    for (const { program, amounts, facts: family, question } of FAMILIES) {
      const asked = { error: question, kind: "family_facts_missing", program, hint: expect.stringContaining(family.join(", ")) };
      expect(await call(tools.compute, { program }), program).toEqual(asked);
      for (const output of amounts) expect(await call(tools.lookup_value, { program, output }), output).toEqual(asked);
      // Income that stops the amount comes first.
      for (const income of partial.filter((stop) => stop.program === program && stop.without)) {
        for (const output of amounts.filter((name) => income.outputs!.includes(name))) {
          expect(await call(tools.lookup_value, { program, output, facts: state(program, income.when!.given[0]) }), output).toMatchObject({ kind: "result_stopped" });
        }
      }
    }
    expect(FAMILIES.map((family) => family.program)).toEqual(expect.arrayContaining(partial.filter((stop) => stop.without).map((stop) => stop.program)));
    // Texas's payment standard stays with income, and is $0 for the same reason.
    const wages = { household_adjusted_gross_income: 200 };
    const texas = { error: FAMILIES[1].question, kind: "family_facts_missing" };
    expect(await call(tools.compute, { program: "us-tx-tanf", facts: wages })).toMatchObject(texas);
    expect(await call(tools.lookup_value, { program: "us-tx-tanf", output: "tx_tanf_payment_standard", facts: wages })).toMatchObject(texas);
    // Without income, Georgia's countable income is rightly $0.
    for (const output of ["net_countable_income", "gross_countable_income"]) {
      expect(await call(tools.lookup_value, { program: "us-ga-tanf", output })).toMatchObject({ name: output, value: 0 });
    }
    amount = "280";
    zero = "net_countable_income";
    expect(await call(tools.compute, { program: "us-ga-tanf", extra_outputs: [zero] })).toMatchObject({ primary_output: "ga_tanf_annual_benefit" });
    // Texas's grant after the needs test is always $0, and taken out anyway.
    amount = "382";
    zero = "tx_tanf";
    expect(await call(tools.compute, { program: "us-tx-tanf" })).toMatchObject({ primary_output: "tanf_first_month_grant_amount", not_calculated: [{ outputs: ["tx_tanf"] }] });
  });

  it("\"no\" to each fact is an answer: the $0 stays, and says who the program is for", async () => {
    amount = "0";
    for (const { program, amounts, facts: family, none } of FAMILIES) {
      const facts: Facts = Object.fromEntries(family.map((fact) => [fact, false]));
      const result = await call(tools.compute, { program, facts });
      expect(result.outputs!.length, program).toBeGreaterThan(0);
      expect(result.not_calculated!.map((entry) => entry.reason), program).toEqual([none]);
      for (const output of amounts) {
        expect(await call(tools.lookup_value, { program, output, facts }), output).toMatchObject({ value: 0, not_calculated: [{ outputs: [], reason: none }] });
      }
      // One stated for a member counts.
      const zeros = amounts.map((name) => ({ name, value: 0 }));
      expect(familyAtZero(program, [], {}, [{ facts }], zeros), program).toMatchObject({ answered: true });
      expect(familyAtZero(program, [], {}, [{}], zeros), program).toMatchObject({ answered: false });
    }
    // With income the payment standard is still $0 for the same reason.
    const no = Object.fromEntries(FAMILIES[1].facts.map((fact) => [fact, false]));
    const texas = await call(tools.compute, { program: "us-tx-tanf", facts: { ...no, household_adjusted_gross_income: 200 } });
    expect(texas.outputs).toMatchObject([{ name: "tx_tanf_payment_standard" }]);
    expect(texas.not_calculated!.map((entry) => entry.reason)).toEqual([expect.stringContaining("with income yet"), FAMILIES[1].none]);
  });

  it("one \"no\" out of three leaves the question open, and one \"yes\" ends it", async () => {
    amount = "0";
    const [, { program, facts, question, none }] = FAMILIES;
    // "No second parent" doesn't say that there are no children.
    for (const left of facts) {
      const some = Object.fromEntries(facts.filter((fact) => fact !== left).map((fact) => [fact, false]));
      for (const said of [{ [facts.find((fact) => fact !== left)!]: false }, some]) {
        expect(await call(tools.compute, { program, facts: said }), JSON.stringify(said)).toMatchObject({ error: question, kind: "family_facts_missing" });
        expect(await call(tools.lookup_value, { program, output: "tx_tanf_payment_standard", facts: said }), JSON.stringify(said)).toMatchObject({ error: question });
      }
      const yes = await call(tools.compute, { program, facts: { ...some, [left]: true } });
      expect(yes, left).toMatchObject({ outputs: expect.any(Array) });
      expect(JSON.stringify(yes), left).not.toContain(none);
    }
  });

  it("Alabama's words speak of a child only", () => {
    const alabama = FAMILIES.find((family) => family.program === "us-al-tanf")!;
    for (const words of [alabama.question, alabama.none]) {
      expect(words).toMatch(/child under 18/);
      expect(words).not.toMatch(/pregnan/i);
    }
  });

  it("Alabama's $0 for a family whose wages are too high stays as it is", async () => {
    amount = "0";
    const [, , { program, question }] = FAMILIES;
    expect(program).toBe("us-al-tanf");
    const wages = { gross_earned_income: 3000 };
    expect(await call(tools.compute, { program, facts: wages })).toMatchObject({ error: question });
    const result = await call(tools.compute, { program, facts: { ...wages, household_has_minor_or_pregnant_member: true } });
    expect(result.outputs).toMatchObject([{ name: "al_tanf_annual_benefit", value: 0 }]);
    expect(result).not.toHaveProperty("not_calculated");
  });

  it("a result that could pass for the missing one carries the sentence when it is looked up alone", async () => {
    for (const { program, under = [], when, sentence } of partial) {
      const facts = when ? state(program, when.given[0]) : {};
      for (const output of under) {
        const looked = await call(tools.lookup_value, { program, output, facts: { ...answers(program).facts, ...facts } });
        expect(looked, output).toMatchObject({ name: output, not_calculated: [{ outputs: [], reason: withoutOneByOne(sentence) }] });
      }
    }
    const carried = partial.flatMap((stop) => stop.under ?? []);
    expect(carried).toEqual(expect.arrayContaining(["regular_tax_before_credits", "ut_fep_payment_standard_amount", "ak_atap_maximum_payment", "tx_tanf_payment_standard", "snap_monthly_allotment"]));
    // Also where another entry holds: the regular tax of somebody whose credit was denied.
    const denied = { prior_deficiency_denial_without_required_eligibility_information: true };
    expect(await call(tools.lookup_value, { program: "us-fiit", output: "regular_tax_before_credits", facts: denied })).toMatchObject({ not_calculated: [{ reason: withoutOneByOne(partialStops("us-fiit")[0].sentence) }] });
    expect(await call(tools.lookup_value, { program: "us-fiit", output: "eitc" })).not.toHaveProperty("not_calculated");
    expect(await call(tools.lookup_value, { program: "us-co-snap", output: "snap_monthly_allotment", facts: answers("us-co-snap").facts })).not.toHaveProperty("not_calculated");
  });

  it("keep the warning that income is missing, about the result that is left", async () => {
    amount = "0";
    const result = await call(tools.compute, { program: "us-fiit", facts: { employee_compensation_includible_in_gross_income: 60000 } });
    const { notes } = result.applied as { notes: string[] };
    expect(notes.some((note) => note.startsWith("WARNING: regular_tax_before_credits is $0,"))).toBe(true);
  });

  it("are not published in describe_program, list_programs or the prompt", async () => {
    const listed = (await call(tools.list_programs, {})).programs as Array<{ slug: string }>;
    const prompt = buildSystemPrompt();
    const digest = prompt.slice(prompt.indexOf("ENCODED COVERAGE"), prompt.indexOf("\n\nPAUSED"));
    for (const slug of new Set(partial.map((stop) => stop.program))) {
      const program = getProgram(slug)!;
      const always = holding(slug).flatMap((stop) => stop.outputs!);
      const published = publishedResults(program);
      expect(published.published_outputs).toEqual(program.certified_outputs.filter((name) => !always.includes(name)));
      expect(published.primary_output).toBe(always.includes(program.primary_output) ? null : program.primary_output);
      expect(await call(tools.describe_program, { program: slug })).toMatchObject({
        ...published, not_calculated: partialStops(slug).map((stop) => ({ outputs: expect.any(Array), reason: stop.sentence })),
      });
      expect(listed.find((p) => p.slug === slug)).toMatchObject(published);
      expect(names(always, digest.split("\n").find((line) => line.startsWith(`- ${slug} — `))!), slug).toEqual([]);
      for (const stop of partialStops(slug)) expect(prompt).toContain(`: "${stop.sentence}"`);
    }
    expect(partial.map((stop) => stop.program)).toContain("us-fiit");
    expect(publishedResults(getProgram("us-fiit")!).primary_output).toBeNull();
  });

  it("every other program is described without a word about it", async () => {
    const named = new Set(STOPS.map((stop) => stop.program));
    for (const program of getCatalog().programs.filter((p) => !named.has(p.slug))) {
      const described = await call(tools.describe_program, { program: program.slug });
      expect(described, program.slug).not.toHaveProperty("not_calculated");
      if (!described.error) expect(described).toMatchObject({ primary_output: program.primary_output, published_outputs: program.certified_outputs });
    }
  });
});

describe("an amount that the law has raised or replaced since", () => {
  const old = STOPS.filter((stop) => stop.instead);

  it("points to the right one, before the engine", async () => {
    expect(old.length).toBe(3);
    for (const { program, outputs, instead, sentence } of old) {
      const { id } = getProgram(program)!.outputs.find((o) => o.name === outputs![0])!;
      for (const output of [outputs![0], id!]) {
        expect(await call(tools.lookup_value, { program, output, facts: answers(program).facts })).toEqual({
          error: sentence, kind: "look_up_instead", program, hint: expect.stringContaining(`Look up ${instead} `),
        });
      }
      expect(runCompiled, program).not.toHaveBeenCalled();
      const result = await call(tools.compute, { program, facts: answers(program).facts, extra_outputs: [outputs![0], instead!] });
      expect(names(outputs!, text(result).replaceAll(instead!, "")), program).toEqual([]);
      expect(result.outputs!.map((o) => o.name), program).toContain(instead);
      expect(result.not_calculated, program).toContainEqual({ outputs: [outputs![0]], reason: sentence });
      vi.mocked(runCompiled).mockClear();
    }
  });

  it("isn't in the prompt or a description, and changes no other answer", async () => {
    const prompt = buildSystemPrompt();
    for (const { program, outputs, sentence } of old) {
      expect(prompt, program).not.toContain(sentence);
      expect(JSON.stringify(await call(tools.describe_program, { program })), program).not.toContain(sentence);
      expect(names(outputs!, JSON.stringify(await call(tools.describe_program, { program }))), program).toEqual([]);
    }
    for (const program of ["us-ca-snap", "us-ny-snap"]) {
      const entry = old.find((stop) => stop.program === program)!;
      const run = () => call(tools.compute, { program, facts: answers(program).facts });
      const result = await run();
      expect(result).not.toHaveProperty("not_calculated");
      expect(result).toEqual(await without(entry, run));
    }
  });
});

describe("in one answer", () => {
  it("a family's income can't be left out to get an amount after all", async () => {
    for (const stop of partial.filter((s) => s.when && !s.answersWithout)) {
      const chat = createTools(undefined, [{ role: "user", text: "How much would I get?" }]);
      const [facts] = cases(stop);
      const always = holding(stop.program).flatMap((other) => other.outputs!);
      const output = stop.outputs!.find((name) => getProgram(stop.program)!.certified_outputs.includes(name) && !always.includes(name))!;
      expect(await call(chat.lookup_value, { program: stop.program, output, facts })).toMatchObject({ kind: "result_stopped" });
      for (const retry of [await call(chat.lookup_value, { program: stop.program, output }), await call(chat.compute, { program: stop.program })]) {
        expect(names([output], text(retry)), stop.program).toEqual([]);
        expect(JSON.stringify(retry), stop.program).toContain(stop.sentence);
      }
      // The next question starts afresh.
      const next = createTools(undefined, [{ role: "user", text: "And without income?" }]);
      expect(await call(next.lookup_value, { program: stop.program, output }), stop.program).toMatchObject({ name: output });
    }
  });

  it("a full month of SNAP is still calculated beside the first one", async () => {
    for (const [program, name, month] of [
      ["us-ca-snap", "California", { household_initial_month: true }], ["us-co-snap", "Colorado", { initial_application_month: true }],
      ["us-co-snap", "Colorado", { application_date: "2026-01-20" }],
    ] as Array<[string, string, Facts]>) {
      const chat = createTools(undefined, [{ role: "user", text: `No savings, nobody is disabled. SNAP in ${name}?` }]);
      const facts = answers(program).facts;
      const first = await call(chat.compute, { program, facts: { ...facts, ...month } });
      expect(first.outputs!.map((o) => o.name), name).toEqual(["snap_eligible"]);
      expect(first.not_calculated, name).toEqual([{ outputs: ["snap_benefit"], reason: expect.stringContaining("the first month yet") }]);
      expect(first.taken_as_given, name).toMatchObject({ result: "Snap eligible (yes)" });
      expect((await call(chat.compute, { program, facts })).outputs!.map((o) => o.name), name).toContain("snap_benefit");
    }
  });

  const outcome = (program: string, result: object, args: object = {}, toolName = "compute"): ToolOutcome => ({ toolName, args: { program, ...args }, result });
  async function shown(outcomes: ToolOutcome[], say: string, question = "How much would I get?"): Promise<string> {
    const chat: ChatTurn[] = [{ role: "user", text: question }];
    const parts = [
      ...outcomes.map((o) => ({ type: "tool-result", ...o })), { type: "step-finish", finishReason: "tool-calls" },
      { type: "text-delta", textDelta: say }, { type: "step-finish", finishReason: "stop" }, { type: "finish" },
    ];
    const stream = answerStream(chat)({ tools: {}, stopStream() {} } as never) as unknown as TransformStream<object, { type: string; textDelta?: string }>;
    const reader = convertArrayToReadableStream<object>(parts).pipeThrough(stream).getReader();
    let text = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text;
      if (value.type === "text-delta") text += value.textDelta;
    }
  }

  it("a refused call's sentence is the whole reply, whatever the model writes", async () => {
    const [georgia] = partialStops("us-ga-tanf");
    const refused = outcome("us-ga-tanf", await call(tools.compute, { program: "us-ga-tanf", facts: { assistance_unit_included_income: 500 } }));
    for (const say of ["About $230 a month.", "You don't qualify.", "", georgia.sentence]) expect(await shown([refused], say)).toBe(georgia.sentence);
  });

  it("the question for a $0 is the whole reply, unless the next call gave the amount", async () => {
    const { without: label } = partial.find((stop) => stop.program === "us-ga-tanf")!;
    const { question, none } = FAMILIES.find((family) => family.program === "us-ga-tanf")!;
    amount = "0";
    const asked = outcome("us-ga-tanf", await call(tools.compute, { program: "us-ga-tanf" }));
    expect(await shown([asked], "Your amount is $0.")).toBe(question);
    const no = outcome("us-ga-tanf", await call(tools.compute, { program: "us-ga-tanf", facts: { household_has_minor_or_pregnant_member: false } }));
    for (const calls of [[no], [asked, no]]) expect(await shown(calls, "**$0 a month.**")).toBe(`**$0 a month.**\n\n${none}`);
    amount = "3360";
    const given = outcome("us-ga-tanf", await call(tools.compute, { program: "us-ga-tanf" }));
    expect(await shown([asked, given], "**$280 a month.**")).toBe(`**$280 a month.**\n\n${label}`);
  });

  it("the sentence about an old amount goes once the right one is looked up", async () => {
    const stop = STOPS.find((entry) => entry.instead === "ctc_phaseout_threshold")!;
    const lookup = async (output: string) => outcome("us-fiit", await call(tools.lookup_value, { program: "us-fiit", output }), { output }, "lookup_value");
    const refused = await lookup(stop.outputs![0]);
    expect(await shown([refused], "It starts at $75,000.")).toBe(stop.sentence);
    expect(await shown([refused, await lookup(stop.instead!)], "It starts at $200,000.")).toBe("It starts at $200,000.");
  });

  it("the sentence stands under the results that are left, once", async () => {
    const [always] = partialStops("us-fiit");
    const taxes = outcome("us-fiit", await call(tools.compute, { program: "us-fiit", facts: { filing_status: 1, taxable_income: 95000 } }));
    const say = "**Your regular tax is $10,904.**";
    // The stand-in's earned income credit isn't $0.
    const once = `${say}\n\n${SENTENCES.notDenied}\n\n${always.sentence}`;
    for (const calls of [[taxes], [taxes, taxes]]) expect(await shown(calls, say)).toBe(once);
    for (const written of [`${say}\n\n${always.sentence}`, once]) {
      const text = await shown([taxes], written);
      for (const sentence of [SENTENCES.notDenied, always.sentence]) expect(text.split(sentence), sentence).toHaveLength(2);
    }
  });

  it("a paused program leaves no amount in an answer in which nothing was calculated", async () => {
    const delaware = outcome("us-de-tanf", await call(tools.compute, { program: "us-de-tanf" }));
    expect(await shown([delaware], "Delaware pays up to $338 a month.\nAnything else?")).toBe(`${pausedReply("us-de-tanf")}\n\nAnything else?`);
    const alabama = outcome("us-al-tanf", { outputs: [{ name: "al_tanf_annual_benefit", value: 4128 }] });
    expect(await shown([delaware, alabama], "**Alabama: $4,128 a year.**")).toBe(`${pausedReply("us-de-tanf")}\n\n**Alabama: $4,128 a year.**`);
  });

  it("an open chat loses an earlier $0, and keeps what the tools gave without it", async () => {
    const turn = (say: string, o: ToolOutcome) => ({ role: "assistant", content: say, toolInvocations: [{ state: "result", toolCallId: "a", ...o }] });
    const old = (slug: string, output: string, facts: object = {}) =>
      withoutPausedResults([turn("$0 a month.", outcome(slug, { program: slug, outputs: [{ name: output, value: 0 }] }, { facts }))]).messages[0].content;
    expect(old("us-de-tanf", "de_tanf_annual_benefit")).toBe(pausedReply("us-de-tanf"));
    expect(old("us-fiit", "income_tax_before_refundable_credits")).toBe(partialStops("us-fiit")[0].sentence);
    expect(old("us-ga-tanf", "ga_tanf_annual_benefit", { assistance_unit_included_income: 500 })).toBe(partialStops("us-ga-tanf")[0].sentence);
    expect(old("us-ga-tanf", "ga_tanf_annual_benefit")).toBe("$0 a month.");
    const now = await call(tools.compute, { program: "us-fiit", facts: { filing_status: 1, taxable_income: 95000 } });
    const open = [turn("Your regular tax is $10,904.", outcome("us-fiit", now, { facts: { filing_status: 1 } }))];
    expect(withoutPausedResults(open).messages).toEqual(open);
  });
});

describe("on the page", () => {
  function load<T>(file: string, modules: Record<string, unknown>): T {
    const filename = path.resolve(__dirname, "../components", file);
    const exports = {};
    runInNewContext(ts.transpileModule(readFileSync(filename, "utf8"), {
      fileName: filename,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText, {
      exports,
      require(name: string) {
        if (!(name in modules)) throw new Error(`Unmocked dependency: ${name}`);
        return modules[name];
      },
    });
    return exports as T;
  }
  const html = (text: string) => text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;");

  it("the tool card gives the sentence, no headline in place of the missing one, and the other results", async () => {
    const { ToolCallCard } = load<{ ToolCallCard: (props: { invocation: ToolInvocation }) => React.ReactElement }>("ToolCallCard.tsx", {
      "react/jsx-runtime": jsxRuntime, "@/lib/legal-links": { legalIdToUrl }, "@/lib/money": { formatValue },
    });
    const card = async (tool: "compute" | "describe_program" | "lookup_value", args: { program: string } & Record<string, unknown>) =>
      renderToStaticMarkup(ToolCallCard({ invocation: { state: "result", toolCallId: "a", toolName: tool, args: { program: args.program }, result: await call(tools[tool], args) } }));
    const [always] = partialStops("us-fiit");
    const computed = await card("compute", { program: "us-fiit", facts: { filing_status: 1, taxable_income: 95000 } });
    expect(computed).toContain(html(always.sentence));
    expect(computed).not.toContain('class="value"');
    expect(computed).toContain("Regular tax before credits");
    expect(computed).not.toMatch(/Income tax before|Alternative minimum tax/);
    expect(await card("describe_program", { program: "us-fiit" })).not.toMatch(/primary output|income_tax_before_credits/);
    // Texas keeps its headline where no income was given, and says so.
    const texas = await card("compute", { program: "us-tx-tanf" });
    expect(texas).toContain('class="value"');
    expect(texas).toContain(html(partialStops("us-tx-tanf").find((stop) => stop.without)!.without!));
    for (const output of ["ut_fep_eligible", "ut_fep_payment_standard_amount"]) {
      expect(await card("lookup_value", { program: "us-ut-tanf", output }), output).toContain(html(partialStops("us-ut-tanf")[0].sentence));
    }
  });

  it("no card shows the child tax credit once a call of the answer has stopped it", () => {
    const seen: unknown[] = [];
    const { AssistantTurn } = load<{ AssistantTurn: (props: object) => React.ReactElement }>("AssistantTurn.tsx", {
      "react/jsx-runtime": jsxRuntime, react: { useState: () => [true, () => {}] }, "@/lib/child-tax-credit": { withoutHeldCredit },
      "./ActivityTrail": { ActivityTrail: () => null }, "./MarkdownText": { MarkdownText: () => null }, "./RunningPill": { RunningPill: () => null },
      "./ToolCallCard": { ToolCallCard: ({ invocation }: { invocation: ToolInvocation }) => (seen.push(invocation), null) },
    });
    const invocation = (result: object, toolCallId: string) => ({ state: "result", toolCallId, toolName: "compute", args: { program: "us-fiit" }, result: { program: "us-fiit", ...result } });
    const given = invocation({ outputs: [{ name: "eitc", value: 4427 }, { name: CREDIT_OUTPUTS[0], value: 2200 }], child_tax_credit: { check: 1, state: "shown" } }, "a");
    const stopped = invocation({ outputs: [], child_tax_credit: { check: 1, state: "stopped", sentence: "Not yet." } }, "b");
    renderToStaticMarkup(AssistantTurn({ toolInvocations: [given], text: "" }));
    expect(JSON.stringify(seen.splice(0))).toContain("2200");
    renderToStaticMarkup(AssistantTurn({ toolInvocations: [given, stopped], text: "" }));
    expect(seen).toHaveLength(2);
    expect(JSON.stringify(seen)).not.toContain("2200");
    expect(JSON.stringify(seen)).toContain("4427");
  });

  it("the left column of the comparison is headed by whoever wrote it", () => {
    const { RawColumn, rawReply } = load<{
      RawColumn: (props: { reply: object | null }) => React.ReactElement; rawReply: (json: object) => object;
    }>("CompareColumns.tsx", {
      "react/jsx-runtime": jsxRuntime,
      "./MarkdownText": { MarkdownText: ({ source }: { source: string }) => source }, "./RunningPill": { RunningPill: ({ label }: { label: string }) => label },
    });
    const column = (json: object | null) => renderToStaticMarkup(RawColumn({ reply: json && rawReply(json) }));
    const stopped = column({ text: "Not yet.", by: "axiom" });
    expect(stopped).toContain(">Axiom</div>");
    expect(stopped).toContain("Not yet.");
    expect(stopped).not.toMatch(/OpenAI|Same model, no rules engine/);
    for (const [json, says] of [[{ text: "About $4,000." }, "About $4,000."], [{ error: "down" }, "error: down"], [null, "running"]] as const) {
      expect(column(json)).toContain(">OpenAI alone</div>");
      expect(column(json)).toContain("Same model, no rules engine.");
      expect(column(json)).toContain(says);
    }
  });
});
