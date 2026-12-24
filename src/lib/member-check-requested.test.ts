import { afterEach, describe, expect, it, vi } from "vitest";

import { getProgram, type CatalogProgram } from "./catalog";
import * as engine from "./engine";
import { buildRequest, computeProgram, queryKey, type BuildOptions, type Facts } from "./request-builder";
import { tools } from "./tools";
import { engineAvailable, memberCheck, output } from "../../scripts/snap-scenarios";

// A member gate that a compute also asks for as an output used to be queried
// for person 1 only, so the answer couldn't say who else failed it (#80).
vi.mock("./engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./engine")>();
  return { ...actual, runCompiled: vi.fn(actual.runCompiled) };
});

const GATE = "snap_member_eligible";
const CITIZENSHIP = "snap_member_citizenship_or_alien_status_eligible";
const fl = getProgram("us-fl-snap")!;
const az = getProgram("us-az-snap")!;
const hasEngine = engineAvailable();
const runCompiled = vi.mocked(engine.runCompiled);
const actualRun = runCompiled.getMockImplementation()!;

afterEach(() => {
  vi.restoreAllMocks();
  runCompiled.mockReset();
  runCompiled.mockImplementation(actualRun);
});

const mixed = (program: CatalogProgram, extra: Partial<BuildOptions> = {}): BuildOptions => ({
  program,
  period: "2026-10",
  members: [
    { facts: { member_age: 35, member_is_us_citizen: true } },
    { facts: { member_age: 33, member_is_us_citizen: false } },
  ],
  ...extra,
});

/** The people a gate is queried for, one entry per query that names it. */
const queriedFor = (options: BuildOptions, name = GATE) => {
  const key = queryKey(options.program.outputs.find((o) => o.name === name)!);
  return buildRequest(options).request.queries.flatMap((q) => q.outputs.filter((o) => o === key).map(() => q.entity_id));
};

/** Answers every query in the engine's response shape: `failing` person fails
 *  the `fails` judgments, everything else holds or is 1. */
function cannedEngine(program: CatalogProgram, failing = "person:2", fails = [GATE, CITIZENSHIP]) {
  const keyOf = (name: string) => queryKey(program.outputs.find((o) => o.name === name) ?? fl.outputs.find((o) => o.name === name)!);
  runCompiled.mockImplementation(async (_slug, request) => ({
    metadata: { requested_mode: "explain", actual_mode: "explain", fallback_reason: null },
    results: request.queries.map(({ entity_id, period, outputs }) => {
      const outcome = (name: string) =>
        entity_id === failing && fails.includes(name) ? ("not_holds" as const) : ("holds" as const);
      return {
        entity_id,
        period,
        outputs: Object.fromEntries(
          outputs.map((id): [string, engine.OutputValue] => {
            const { name, semantics } = program.outputs.find((o) => queryKey(o) === id)!;
            return semantics === "judgment"
              ? [id, { kind: "judgment", name, id, outcome: outcome(name) }]
              : [id, { kind: "scalar", name, id, dtype: "decimal", value: { kind: "decimal", value: "1" } }];
          })
        ),
        trace: outputs.includes(keyOf(GATE))
          ? {
              [keyOf(GATE)]: { kind: "judgment", name: GATE, id: keyOf(GATE), outcome: outcome(GATE), dependencies: [keyOf(CITIZENSHIP)] },
              [keyOf(CITIZENSHIP)]: { kind: "judgment", name: CITIZENSHIP, id: keyOf(CITIZENSHIP), outcome: outcome(CITIZENSHIP), dependencies: [] },
            }
          : {},
      };
    }),
  }));
}

describe("queries for a member gate that is also a requested output", () => {
  it("cover every listed member once", () => {
    expect(queriedFor(mixed(fl))).toEqual(["person:1", "person:2"]);
    expect(queriedFor(mixed(fl, { extraOutputs: [GATE] }))).toEqual(["person:1", "person:2"]);
  });

  it("cover member 1 only when members are synthesized or none are given", () => {
    for (const facts of [{ household_size: 3 }, {}] as Facts[]) {
      const options = { program: fl, facts, extraOutputs: [GATE] };
      expect(queriedFor(options)).toEqual(["person:1"]);
      expect(buildRequest(options).memberCheckIds).toEqual(["person:1"]);
    }
    // A lookup with no members list checks no gate and still reads its value.
    const lookup = { program: fl, outputsOverride: [GATE], memberChecks: [GATE] };
    expect(queriedFor(lookup)).toEqual(["person:1"]);
    expect(buildRequest(lookup).memberCheckIds).toEqual([]);
  });

  it("leave the other gates as they were", () => {
    const plain = buildRequest(mixed(az));
    const asked = buildRequest(mixed(az, { extraOutputs: [GATE] }));
    expect(plain.memberCheckNames.size).toBeGreaterThan(1);
    expect(asked.memberCheckNames).toEqual(plain.memberCheckNames);
    for (const gate of plain.memberCheckNames) {
      expect(queriedFor(mixed(az, { extraOutputs: [GATE] }), gate), gate).toEqual(["person:1", "person:2"]);
    }
  });
});

describe("results for a member gate that is also a requested output, canned response", () => {
  it.each([fl, az])("$slug: per-person results are the same with and without it", async (program) => {
    cannedEngine(program);
    const plain = await computeProgram(mixed(program));
    const asked = await computeProgram(mixed(program, { extraOutputs: [GATE] }));
    expect(memberCheck(asked, 1, GATE).value).toBe("holds");
    expect(memberCheck(asked, 2, GATE)).toMatchObject({ value: "not_holds", failed_because: [{ name: CITIZENSHIP }] });
    expect(asked.member_checks).toEqual(plain.member_checks);
    // Still an output, once, with member 1's value; the others are unchanged.
    expect(asked.outputs.filter((o) => o.name === GATE)).toEqual([expect.objectContaining({ value: "holds" })]);
    expect(asked.outputs.filter((o) => o.name !== GATE)).toEqual(plain.outputs);
    expect(asked.applied).toEqual(plain.applied);
  });

  it("a lookup of the gate itself says who fails it", async () => {
    cannedEngine(fl);
    const { period, members } = mixed(fl);
    const result = (await tools.lookup_value.execute!(
      { program: fl.slug, output: GATE, period, members },
      { toolCallId: "member-check-requested-test", messages: [] }
    )) as Record<string, any>;
    expect(result.value).toBe("holds");
    expect(result.member_checks).toEqual([
      { member: 1, checks: [expect.objectContaining({ name: GATE, value: "holds" })] },
      { member: 2, checks: [expect.objectContaining({ name: GATE, value: "not_holds" })] },
    ]);
  });

  it("a lookup of the gate says the others weren't checked when their run fails", async () => {
    // FL, 2025-01: member 1's citizenship failure short-circuits the work
    // rules, and member 2 reaches one with no parameter value then.
    vi.spyOn(console, "error").mockImplementation(() => {});
    cannedEngine(fl);
    const canned = runCompiled.getMockImplementation()!;
    runCompiled.mockImplementationOnce(canned).mockRejectedValueOnce(new Error("parameter `x` has no value for key `0`"));
    const result = await computeProgram(mixed(fl, { outputsOverride: [GATE] }));
    expect(output(result, GATE)).toBe("holds");
    expect(result.member_checks).toBeUndefined();
    const unchecked = result.applied.notes.filter((n) => n.includes("first listed person only"));
    expect(unchecked).toEqual([expect.stringContaining(GATE)]);
    expect(JSON.stringify(result)).not.toContain("no value for key");

    // No such note when the run succeeds.
    cannedEngine(fl);
    const checked = await computeProgram(mixed(fl, { outputsOverride: [GATE] }));
    expect(checked.applied.notes.some((n) => n.includes("first listed person only"))).toBe(false);
  });

  it("a lookup of the gate with one member or none runs once, as its value says it all", async () => {
    cannedEngine(fl);
    for (const members of [undefined, mixed(fl).members!.slice(0, 1)]) {
      runCompiled.mockClear();
      const result = await computeProgram({ program: fl, period: "2026-10", members, outputsOverride: [GATE] });
      expect(output(result, GATE)).toBe("holds");
      expect(result.member_checks).toBeUndefined();
      expect(runCompiled).toHaveBeenCalledTimes(1);
    }
  });

  it("an assumption tied to the gate is disclosed only where the gate holds", async () => {
    // The taxpayer isn't a qualifying child, so the child-TIN assumption
    // changed nothing for them.
    const fiit = getProgram("us-fiit")!;
    const gate = "eitc_qualifying_child";
    cannedEngine(fiit, "person:1", [gate]);
    const family: BuildOptions = { program: fiit, period: "2026", members: [{ facts: { is_taxpayer: true, age: 40 } }, { facts: { age: 8 } }] };
    for (const extra of [{}, { extraOutputs: [gate] }, { outputsOverride: [gate] }]) {
      const { applied } = await computeProgram({ ...family, ...extra });
      const child = applied.assumed_facts?.find((a) => a.slot === "qualifying_child_name_age_and_tin_included_on_return");
      expect(child?.members, JSON.stringify(extra)).toEqual([2]);
    }
  });

  it("a lookup of one gate shows no other gate", async () => {
    cannedEngine(az);
    const result = await computeProgram(mixed(az, { outputsOverride: [CITIZENSHIP] }));
    expect(output(result, CITIZENSHIP)).toBe("holds");
    expect(result.member_checks?.map((m) => m.checks?.map((c) => [c.name, c.value]))).toEqual([
      [[CITIZENSHIP, "holds"]],
      [[CITIZENSHIP, "not_holds"]],
    ]);
  });
});

describe.skipIf(!hasEngine)("real-engine Florida SNAP, a citizen and a person with no eligible status", () => {
  it("gives the same per-person results with and without the extra output, and on a lookup", async () => {
    const plain = await computeProgram(mixed(fl));
    const asked = await computeProgram(mixed(fl, { extraOutputs: [GATE] }));
    const lookup = await computeProgram(mixed(fl, { outputsOverride: [GATE] }));
    expect(memberCheck(plain, 1, GATE).value).toBe("holds");
    expect(memberCheck(plain, 2, GATE).value).toBe("not_holds");
    expect(asked.member_checks).toEqual(plain.member_checks);
    expect(lookup.member_checks).toEqual(plain.member_checks);
    expect(output(asked, GATE)).toBe("holds");
    expect(output(lookup, GATE)).toBe("holds");
  }, 60_000);
});
