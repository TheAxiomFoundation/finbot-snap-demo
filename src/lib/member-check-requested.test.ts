import { afterEach, describe, expect, it, vi } from "vitest";

import { getProgram, type CatalogProgram } from "./catalog";
import * as engine from "./engine";
import { buildRequest, computeProgram, queryKey, type BuildOptions, type Facts, type ShapedResult } from "./request-builder";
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

const fiit = getProgram("us-fiit")!;
const CHILD_GATE = "eitc_qualifying_child";
const SENIOR_GATE = "senior_deduction_qualified_individual";
/** A lookup of a value that counts members through CHILD_GATE, plus gates. */
const countAnd = (...gates: string[]): BuildOptions => ({
  program: fiit,
  period: "2026",
  members: [{ facts: { is_taxpayer: true, age: 40 } }, { facts: { age: 8 } }],
  outputsOverride: ["eitc_child_count", ...gates],
});

type Request = Parameters<typeof engine.runCompiled>[1];
/** Each person's queried output names in a request, sorted. */
const askedOf = (program: CatalogProgram, request: Request) =>
  Object.fromEntries(
    request.queries.map((q) => [q.entity_id, q.outputs.map((id) => program.outputs.find((o) => queryKey(o) === id)!.name).sort()])
  );
const COUNTS = { eitc_child_count: CHILD_GATE, senior_deduction: SENIOR_GATE };
/** The canned engine, with each of COUNTS reading its gate, throwing on any
 *  request that asks for one of `failing` gates at person 2. */
function cannedCount(...failing: string[]) {
  cannedEngine(fiit, "person:1", [CHILD_GATE]);
  const canned = runCompiled.getMockImplementation()!;
  const keyOf = (name: string) => queryKey(fiit.outputs.find((o) => o.name === name)!);
  runCompiled.mockImplementation(async (slug, request) => {
    if (askedOf(fiit, request)["person:2"]?.some((name) => failing.includes(name))) throw new Error("no value for key `0`");
    const response = await canned(slug, request);
    for (const result of response.results) {
      for (const [name, gate] of Object.entries(COUNTS)) {
        const id = keyOf(name);
        if (!result.outputs?.[id]) continue;
        result.trace = { ...result.trace, [id]: { kind: "scalar", name, id, value: { kind: "integer", value: 1 }, dependencies: [keyOf(gate)] } };
      }
    }
    return response;
  });
}
const firstPersonNotes = (result: ShapedResult) => result.applied.notes.filter((n) => n.includes("first listed person only"));
const checksOf = (result: ShapedResult) => result.member_checks?.map((m) => m.checks?.map((c) => [c.name, c.value]));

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
    // On the tax program: the tools give no SNAP result for Florida, nor for a
    // household in which somebody can't get SNAP.
    cannedEngine(fiit, "person:2", [SENIOR_GATE]);
    const result = (await tools.lookup_value.execute!(
      { program: fiit.slug, output: SENIOR_GATE, period: "2026", facts: { filing_status: 0 }, members: [{ facts: { is_taxpayer: true, age: 70 } }, { facts: { age: 40 } }] },
      { toolCallId: "member-check-requested-test", messages: [] }
    )) as Record<string, any>;
    expect(result.value).toBe("holds");
    expect(result.member_checks).toEqual([
      { member: 1, checks: [expect.objectContaining({ name: SENIOR_GATE, value: "holds" })] },
      { member: 2, checks: [expect.objectContaining({ name: SENIOR_GATE, value: "not_holds" })] },
    ]);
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
    const gate = "eitc_qualifying_child";
    cannedEngine(fiit, "person:1", [gate]);
    const family: BuildOptions = { program: fiit, period: "2026", members: [{ facts: { is_taxpayer: true, age: 40 } }, { facts: { age: 8 } }] };
    for (const extra of [{}, { extraOutputs: [gate] }, { outputsOverride: [gate] }]) {
      const { applied } = await computeProgram({ ...family, ...extra });
      const child = applied.assumed_facts?.find((a) => a.slot === "qualifying_child_name_age_and_tin_included_on_return");
      expect(child?.members, JSON.stringify(extra)).toEqual([2]);
    }
  });
});

describe("the second request of a lookup with member gates, canned response", () => {
  it("asks for and shows only the looked-up gate, at every listed member", async () => {
    cannedEngine(az);
    const result = await computeProgram(mixed(az, { outputsOverride: [CITIZENSHIP] }));
    expect(runCompiled.mock.calls.map(([, request]) => askedOf(az, request))).toEqual([
      { "person:1": [CITIZENSHIP] },
      { "person:1": [CITIZENSHIP], "person:2": [CITIZENSHIP] },
    ]);
    expect(checksOf(result)).toEqual([[[CITIZENSHIP, "holds"]], [[CITIZENSHIP, "not_holds"]]]);
    expect(firstPersonNotes(result)).toEqual([]);
  });

  it("asks for the gate a value counts through and the looked-up gate, and no other", async () => {
    cannedCount();
    const plain = await computeProgram(countAnd());
    const both = await computeProgram(countAnd(SENIOR_GATE));
    const asked = runCompiled.mock.calls.map(([, request]) => askedOf(fiit, request));
    expect(asked).toEqual([
      { "taxunit:1": ["eitc_child_count"] },
      { "taxunit:1": ["eitc_child_count"], "person:1": [CHILD_GATE], "person:2": [CHILD_GATE] },
      { "taxunit:1": ["eitc_child_count"], "person:1": [SENIOR_GATE] },
      { "taxunit:1": ["eitc_child_count"], "person:1": [CHILD_GATE, SENIOR_GATE], "person:2": [CHILD_GATE, SENIOR_GATE] },
    ]);
    expect(checksOf(plain)).toEqual([[[CHILD_GATE, "not_holds"]], [[CHILD_GATE, "holds"]]]);
    expect([...firstPersonNotes(plain), ...firstPersonNotes(both)]).toEqual([]);
  });

  it("keeps the counted gate's checks when the looked-up gate can't be checked", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    cannedCount(SENIOR_GATE);
    const plain = await computeProgram(countAnd());
    for (const gates of [[SENIOR_GATE], [SENIOR_GATE, CHILD_GATE]]) {
      const result = await computeProgram(countAnd(...gates));
      expect(result.member_checks, gates.join()).toEqual(plain.member_checks);
      expect(output(result, SENIOR_GATE)).toBe("holds");
      expect(firstPersonNotes(result)).toEqual([expect.stringContaining(SENIOR_GATE)]);
    }
  });

  it("keeps another counted gate's checks when a looked-up gate that is counted too can't be checked", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    cannedCount(CHILD_GATE);
    const result = await computeProgram(countAnd("senior_deduction", CHILD_GATE));
    expect(checksOf(result)).toEqual([[[SENIOR_GATE, "holds"]], undefined]);
    expect(firstPersonNotes(result)).toEqual([expect.stringContaining(CHILD_GATE)]);
    // The lookup, both gates, then the senior gate: no set is run twice.
    expect(runCompiled).toHaveBeenCalledTimes(3);
  });

  it("drops a run that fails or changes a looked-up value", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const key = queryKey(fl.outputs.find((o) => o.name === GATE)!);
    const breaks: Array<(response: engine.ExecutionResponse) => void> = [
      () => {
        throw new Error("no value for key `0`");
      },
      (r) => (r.results.find((x) => x.entity_id === "person:1")!.outputs[key] = { kind: "judgment", name: GATE, id: key, outcome: "not_holds" }),
    ];
    for (const breakIt of breaks) {
      cannedEngine(fl);
      const canned = runCompiled.getMockImplementation()!;
      runCompiled.mockImplementationOnce(canned).mockImplementationOnce(async (slug, request) => {
        const response = await canned(slug, request);
        breakIt(response);
        return response;
      });
      const result = await computeProgram(mixed(fl, { outputsOverride: [GATE] }));
      expect(output(result, GATE)).toBe("holds");
      expect(result.member_checks).toBeUndefined();
      expect(firstPersonNotes(result)).toEqual([expect.stringContaining(GATE)]);
      expect(JSON.stringify(result)).not.toContain("no value for key");
    }
    // Two members with equal checks (`same_as`) are both answered.
    cannedEngine(fl, "nobody");
    const same = await computeProgram(mixed(fl, { outputsOverride: [GATE] }));
    expect(same.member_checks?.[1]).toEqual({ member: 2, same_as: 1 });
    expect(firstPersonNotes(same)).toEqual([]);
  });
});

describe("a gate a response leaves unanswered, canned response", () => {
  const childKey = queryKey(fiit.outputs.find((o) => o.name === CHILD_GATE)!);
  /** Every request that `hits` person 2's child gate gets `answer` there. */
  const childAnswer = (answer?: unknown, hits = (_asked: string[]) => true) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    cannedCount();
    const canned = runCompiled.getMockImplementation()!;
    runCompiled.mockImplementation(async (slug, request) => {
      const response = await canned(slug, request);
      const outputs = response.results.find((r) => r.entity_id === "person:2")?.outputs;
      if (outputs?.[childKey] && hits(Object.keys(outputs))) {
        if (answer === undefined) delete outputs[childKey];
        else outputs[childKey] = answer as engine.OutputValue;
      }
      return response;
    });
  };
  const scalar = { kind: "scalar", name: CHILD_GATE, id: childKey, dtype: "integer", value: { kind: "integer", value: 1 } };
  const judged = (outcome: unknown) => ({ kind: "judgment", name: CHILD_GATE, id: childKey, outcome });
  const childAssumed = (result: ShapedResult) =>
    result.applied.assumed_facts?.find((a) => a.slot === "qualifying_child_name_age_and_tin_included_on_return")?.members;

  it("a counted gate missing only beside the looked-up one is retried without it", async () => {
    childAnswer(undefined, (asked) => asked.length > 1);
    const result = await computeProgram(countAnd(SENIOR_GATE));
    expect(checksOf(result)).toEqual([[[CHILD_GATE, "not_holds"]], [[CHILD_GATE, "holds"]]]);
    expect(result.applied.notes.filter((n) => n.startsWith("WARNING"))).toEqual([expect.stringMatching(`${SENIOR_GATE} .*no answer for member 2\\.`)]);
  });

  it("missing from every run, it is named, and the checks that came back stay", async () => {
    // Later runs would answer, so a count warning on the gate would be confirmed.
    childAnswer(undefined, () => runCompiled.mock.calls.length <= 3);
    const result = await computeProgram(countAnd(SENIOR_GATE));
    expect(checksOf(result)).toEqual([[[SENIOR_GATE, "holds"], [CHILD_GATE, "not_holds"]], [[SENIOR_GATE, "holds"]]]);
    expect(result.applied.notes.filter((n) => n.startsWith("WARNING"))).toEqual([expect.stringMatching(`${CHILD_GATE} has no answer for member 2\\.`)]);
    expect(firstPersonNotes(result)).toEqual([]);
    expect(childAssumed(result)).toEqual([2]);
  });

  it("a compute that asks for the gate keeps the unanswered member's assumption", async () => {
    childAnswer();
    const compute = { ...countAnd(), outputsOverride: undefined };
    expect(childAssumed(await computeProgram({ ...compute, extraOutputs: [CHILD_GATE] }))).toEqual([2]);
    // Not asked for, as before: only a member who holds the gate is listed.
    expect(childAssumed(await computeProgram(compute))).toBeUndefined();
  });

  it.each([scalar, judged(null), judged("unknown")])("no answer: %j", async (answer) => {
    childAnswer(answer);
    const result = await computeProgram({ ...countAnd(), outputsOverride: [CHILD_GATE] });
    expect(checksOf(result)).toEqual([[[CHILD_GATE, "not_holds"]]]);
    expect(firstPersonNotes(result)).toEqual([expect.stringMatching(`${CHILD_GATE} .*no answer for member 2\\.`)]);
  });

  it("an ordinary lookup reads an incomplete response as before", async () => {
    childAnswer();
    const result = await computeProgram(countAnd());
    expect(checksOf(result)).toEqual([[[CHILD_GATE, "not_holds"]], [[CHILD_GATE, null]]]);
    expect(result.applied.notes.some((n) => n.includes("no answer"))).toBe(false);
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

  it("notes that the others weren't checked where a work rule has no value yet (2025-01)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { members } = mixed(fl);
    const result = await computeProgram({ program: fl, period: "2025-01", members: [...members!].reverse(), outputsOverride: [GATE] });
    expect(output(result, GATE)).toBe("not_holds");
    expect(result.member_checks).toBeUndefined();
    expect(firstPersonNotes(result)).toHaveLength(1);
  }, 60_000);
});
