/**
 * Amounts that hold for one year: which ones they are, and that no result with
 * one is given for a later year. No engine here; the real one answers in
 * stopped-results-engine.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { answers } from "../../scripts/snap-scenarios";
import { amountEnd, ENDS_BY_HAND, namesPeriodFrom, ruleEnds } from "./annual-updates";
import { getCatalog, getProgram } from "./catalog";
import { runCompiled, type OutputValue } from "./engine";
import { buildSystemPrompt } from "./prompts";
import { queryKey } from "./request-builder";
import { activeStops, partialStops, pastYear } from "./stopped-results";
import { createTools } from "./tools";

vi.mock("./engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./engine")>()),
  runCompiled: vi.fn(),
}));

const SENTENCE = "We don't have the 2027 amounts yet. I can calculate 2026.";
const YEARLY = ["us-ak-tanf", "us-fiit", "us-md-tca", "us-ny-income-tax"];
const tools = createTools();
type Result = Record<string, unknown> & { outputs?: Array<{ name: string }>; not_calculated?: Array<{ outputs: string[]; reason: string }> };
async function call(tool: { execute?: unknown }, args: object): Promise<Result> {
  const { _ms, ...rest } = await (tool.execute as (args: object, options: object) => Promise<Result>)(args, {});
  return rest;
}
const lookup = (program: string, output: string, period?: string) => call(tools.lookup_value, { program, output, ...(period && { period }) });
const refused = (program: string, error = SENTENCE) => ({ error, kind: "result_stopped", program, hint: expect.any(String) });
const on = (day: string) => vi.setSystemTime(new Date(`${day}T12:00:00Z`));
/** Runs `check` as if no amount in the catalogue had an end. */
async function withoutEnds<T>(check: () => Promise<T>): Promise<T> {
  const ends = getCatalog().programs.flatMap((program) => program.outputs.filter((output) => output.amounts_end).map((output) => [output, output.amounts_end] as const));
  for (const [output] of ends) delete output.amounts_end;
  try {
    return await check();
  } finally {
    for (const [output, end] of ends) output.amounts_end = end;
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  on("2026-12-26");
  vi.mocked(runCompiled).mockReset();
  vi.mocked(runCompiled).mockImplementation(async (slug, request) => {
    const judged = new Set(getProgram(slug)!.outputs.filter((o) => o.semantics === "judgment").map(queryKey));
    return {
      metadata: { requested_mode: request.mode, actual_mode: request.mode, fallback_reason: null },
      results: request.queries.map((query) => ({
        entity_id: query.entity_id,
        period: query.period as never,
        outputs: Object.fromEntries(query.outputs.map((key): [string, OutputValue] => {
          const name = key.split("#").pop()!;
          return [key, judged.has(key)
            ? { kind: "judgment", name, id: key, outcome: "holds" }
            : { kind: "scalar", name, id: key, dtype: "decimal", value: { kind: "decimal", value: "5" } }];
        })),
      })),
    };
  });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the end of an amount", () => {
  const amount = (id: string, from: string, more: object = {}) => amountEnd({ id, unit: "USD", versions: [{ effective_from: from, ...more }] });

  it("is a year after its start where its legal id names that period", () => {
    expect(amount("us:policies/irs/rev-proc-2025-32/earned-income-credit#eitc_maximum_amounts", "2026-01-01")).toBe("2027-01-01");
    expect(amount("us-ak:policies/dpa/atap/standards/2026/adult-included#need", "2026-01-01")).toBe("2027-01-01");
    expect(amount("us:policies/usda/snap/fy-2026-cola/deductions#standard", "2025-10-01")).toBe("2026-10-01");
    // Another year than the one it starts in, or none.
    expect(amount("us-ar:policies/dhs/tea/manual/2024/income-eligibility-standard#limit", "2023-01-01")).toBeNull();
    expect(amount("us:statutes/26/151#senior_deduction_base_amount", "2026-01-01")).toBeNull();
    // A rate isn't an amount of one year.
    expect(amountEnd({ id: "us:policies/irs/rev-proc-2025-32/income-tax-brackets#rates", unit: null, versions: [{ effective_from: "2026-01-01" }] })).toBeNull();
    expect(namesPeriodFrom("us:policies/irs/rev-proc-2025-32/page-15#x_2026", "2025-01-01")).toBe(false);
  });

  it("is the day after its last one, whatever it is called, for its latest version only", () => {
    expect(amount("us-ny:statutes/tax/601#rate", "2026-01-01", { effective_to: "2026-12-31" })).toBe("2027-01-01");
    expect(amountEnd({ id: "a", versions: [{ effective_from: "2027-01-01" }, { effective_from: "2026-01-01", effective_to: "2026-12-31" }] })).toBeNull();
  });

  it("stands by hand for one amount, until the rule has a later one", () => {
    expect(Object.keys(ENDS_BY_HAND)).toEqual(["us:statutes/26/24/h#ctc_child_amount_under_subsection_h"]);
    for (const [id, end] of Object.entries(ENDS_BY_HAND)) {
      expect(amount(id, "2018-01-01")).toBe(end);
      expect(amount(id, end)).toBeNull();
      expect(amount(id, "2018-01-01", { effective_to: "2027-12-31" })).toBe("2028-01-01");
    }
  });

  it("reaches every rule that rests on it, unless another formula takes over", () => {
    const parameter = (name: string) => ({ kind: "parameter_lookup", parameter: name });
    const rule = (name: string) => ({ kind: "derived", name });
    const yearly = { name: "yearly", unit: "USD", id: "us:policies/irs/rev-proc-2025-32/x#yearly", versions: [{ effective_from: "2026-01-01" }] };
    const past = { name: "past", unit: "USD", id: "us:policies/irs/rev-proc-2024-40/x#past", versions: [{ effective_from: "2025-01-01" }] };
    const lasting = { name: "lasting", unit: "USD", id: "us:statutes/1#lasting", versions: [{ effective_from: "2018-01-01" }] };
    const rules = [
      { name: "direct", expr: { kind: "add", items: [parameter("lasting"), parameter("yearly")] } },
      { name: "above", expr: { kind: "if", then: rule("direct") } },
      { name: "apart", expr: parameter("lasting") },
      { name: "replaced", versions: [
        { effective_from: "2026-01-01", effective_to: "2026-12-31", expr: rule("direct") }, { effective_from: "2027-01-01", expr: parameter("lasting") },
      ] },
      { name: "stops", versions: [{ effective_from: "2026-01-01", effective_to: "2026-06-30", expr: parameter("lasting") }] },
      { name: "already", expr: parameter("past") },
    ];
    expect(Object.fromEntries(ruleEnds(rules, [yearly, past, lasting], "2026-01-01"))).toEqual({
      direct: "2027-01-01", above: "2027-01-01", stops: "2026-07-01",
    });
  });
});

describe("the catalogue", () => {
  it("has ends in four programs, all on a January 1, and none in SNAP", () => {
    const programs = getCatalog().programs.filter((program) => program.outputs.some((output) => output.amounts_end));
    expect(programs.map((program) => program.slug).sort()).toEqual(YEARLY);
    // `pastYear` names a year. An end inside one needs another sentence.
    for (const { outputs } of programs) for (const { name, amounts_end } of outputs) expect(amounts_end ?? "2027-01-01", name).toMatch(/^\d{4}-01-01$/);
  });
});

describe("a result with an amount of 2026", () => {
  const examples = [
    ["us-fiit", "ctc_maximum_before_phaseout"], ["us-fiit", "ctc_after_advance_payments"], ["us-fiit", "eitc_maximum"], ["us-fiit", "eitc"],
    ["us-fiit", "income_tax_bracket_2_threshold"], ["us-fiit", "regular_tax_before_credits"], ["us-ak-tanf", "ak_atap_maximum_payment"],
    ["us-md-tca", "md_tca_maximum_monthly_benefit"], ["us-ny-income-tax", "ny_pit_pilot_main_income_tax"],
  ] as const;

  it("isn't given for 2027, asked by name or on January 1", async () => {
    for (const [program, output] of examples) {
      for (const period of ["2027", "2027-01", "2027-11"]) expect(await lookup(program, output, period), `${output} ${period}`).toEqual(refused(program));
      expect(await lookup(program, output, "2028"), output).toEqual(refused(program, "We don't have the 2028 amounts yet. I can calculate 2026."));
      expect(await lookup(program, output), output).toMatchObject({ value: 5 });
      on("2027-01-01");
      expect(await lookup(program, output), output).toEqual(refused(program));
      on("2026-12-26");
    }
  });

  it("isn't in a whole calculation for 2027 either", async () => {
    for (const program of ["us-fiit", "us-md-tca", "us-ny-income-tax"]) {
      vi.mocked(runCompiled).mockClear();
      expect(await call(tools.compute, { program, period: "2027" }), program).toEqual(refused(program));
      on("2027-01-01");
      expect(await call(tools.compute, { program }), program).toEqual(refused(program));
      on("2026-12-26");
      expect(runCompiled, program).not.toHaveBeenCalled();
    }
    // Alaska keeps what doesn't rest on the table of 2026.
    const alaska = await call(tools.compute, { program: "us-ak-tanf", period: "2027-01" });
    const ended = pastYear(getProgram("us-ak-tanf")!, "2027-01-01")!.outputs!;
    expect(alaska.outputs!.length).toBeGreaterThan(0);
    expect(alaska.outputs!.filter(({ name }) => ended.includes(name))).toEqual([]);
    expect(alaska.not_calculated).toEqual([{ outputs: expect.arrayContaining(["ak_atap_maximum_payment"]), reason: SENTENCE }]);
    const { not_calculated, ...rest } = alaska;
    expect(ended.filter((name) => new RegExp(`\\b${name}\\b`).test(JSON.stringify(rest)))).toEqual([]);
  });

  it("is the same for 2026 as before, letter for letter, also when it's asked in 2027", async () => {
    for (const program of YEARLY) {
      const run = () => Promise.all([
        ...getProgram(program)!.outputs.map(({ name }) => lookup(program, name, "2026")),
        call(tools.compute, { program, period: "2026" }), call(tools.compute, { program, period: "2026-12" }),
      ]);
      const now = await run();
      expect(now, program).toEqual(await withoutEnds(run));
      on("2027-01-01");
      expect(await run(), program).toEqual(now);
      on("2026-12-26");
    }
  }, 60_000);

  it("says that no year has it where that is so", async () => {
    const [final] = partialStops("us-fiit");
    for (const output of final.outputs!) expect(await lookup("us-fiit", output, "2027"), output).toEqual(refused("us-fiit", final.sentence));
    const [own] = partialStops("us-ak-tanf");
    expect(await lookup("us-ak-tanf", "ak_atap", "2027-01")).toEqual(refused("us-ak-tanf", own.sentence));
  });
});

describe("what holds beyond its year", () => {
  it("still answers for 2027 as it did", async () => {
    for (const program of YEARLY) {
      const stays = getProgram(program)!.outputs.filter((output) => !output.amounts_end).map((output) => output.name);
      const run = () => Promise.all(stays.map((name) => lookup(program, name, "2027")));
      const now = await run();
      expect(now, program).toEqual(await withoutEnds(run));
      expect(JSON.stringify(now), program).not.toContain("We don't have");
    }
    const stopped = activeStops("us-fiit").flatMap((stop) => stop.outputs!);
    for (const output of ["income_tax_bracket_3_rate", "ctc_phaseout_threshold", "senior_deduction", "eitc_phase_out_rate"]) {
      expect(stopped).not.toContain(output);
      expect(await lookup("us-fiit", output, "2027"), output).toMatchObject({ name: output, value: 5 });
    }
  }, 60_000);

  it("SNAP answers on January 1 with the year of its standards", async () => {
    on("2027-01-01");
    for (const program of ["us-ca-snap", "us-ny-snap", "us-co-snap"]) {
      const result = await call(tools.compute, { program, facts: answers(program).facts });
      expect(result.outputs!.length, program).toBeGreaterThan(0);
      expect(JSON.stringify(result), program).toContain("FY2026");
      expect(JSON.stringify(result), program).not.toContain("We don't have");
    }
  });
});

describe("what the model reads", () => {
  it("names the year from January 1 on, and not before", async () => {
    const texts = async () => [buildSystemPrompt(), ...(await Promise.all(YEARLY.map(async (program) => JSON.stringify(await call(tools.describe_program, { program })))))];
    for (const text of await texts()) expect(text).not.toContain("We don't have the");
    on("2027-01-01");
    for (const text of await texts()) expect(text).toContain(SENTENCE);
  });
});
