import { beforeEach, describe, expect, it, vi } from "vitest";

import { mockRun, passing } from "../../scripts/mock-engine";
import { answers, engineAvailable, numericOutput, SNAP_TEST_PERIOD } from "../../scripts/snap-scenarios";
import { getProgram } from "./catalog";
import { EngineError, runCompiled } from "./engine";
import { buildSystemPrompt } from "./prompts";
import { computeProgram, type Facts, type ShapedResult } from "./request-builder";
import { UNDETERMINED } from "./snap-undetermined";
import { createTools } from "./tools";

vi.mock("./engine", async (importOriginal) => {
  const engine = await importOriginal<typeof import("./engine")>();
  return { ...engine, runCompiled: vi.fn(engine.runCompiled) };
});
const { runCompiled: runEngine } = await vi.importActual<typeof import("./engine")>("./engine");

const onProvenance = vi.fn();
const tools = createTools(onProvenance);
const context = { toolCallId: "snap-undetermined-test", messages: [] };
type Result = Record<string, unknown>;
const call = (program: string, facts: Facts, members?: Facts[]) => {
  const given = answers(program);
  return {
    program, period: SNAP_TEST_PERIOD, household_state: given.household_state,
    facts: { ...given.facts, household_size: members?.length ?? 3, ...facts }, members: members?.map((m) => ({ facts: m })),
  };
};
const compute = async (...args: Parameters<typeof call>) => (await tools.compute.execute!(call(...args), context)) as Result;
const lookup = async (output: string, ...args: Parameters<typeof call>) => (await tools.lookup_value.execute!({ ...call(...args), output }, context)) as Result;

const COLORADO = "us-co-snap";
const refusal = { error: UNDETERMINED[COLORADO], kind: "snap_not_determined", program: COLORADO, hint: expect.any(String) };
async function withheld(facts: Facts, members?: Facts[]) {
  onProvenance.mockClear();
  for (const { _ms, ...result } of [
    await compute(COLORADO, facts, members),
    await lookup("snap_eligible", COLORADO, facts, members),
    await lookup("snap_benefit", COLORADO, facts, members),
    await lookup("snap_net_income", COLORADO, facts, members),
  ]) expect(result, JSON.stringify([facts, members])).toEqual(refusal);
  expect(onProvenance).not.toHaveBeenCalled();
}
const notEligible = mockRun((rule) => (rule === "snap_eligible" ? "not_holds" : passing(rule)));

beforeEach(() => {
  vi.mocked(runCompiled).mockReset();
  onProvenance.mockClear();
});

describe("Colorado SNAP without a $0 or \"not eligible\"", () => {
  it("withholds the result, and every looked-up one, unless the household qualifies", async () => {
    vi.mocked(runCompiled).mockImplementation(notEligible);
    await withheld({});
    await withheld({}, [{}, {}, {}]);
    await withheld({ household_size: 1 });
    // Eligible, but for $0.
    vi.mocked(runCompiled).mockImplementation(async (slug, request) => {
      const response = await mockRun()(slug, request);
      request.queries.forEach((query, i) => {
        const key = query.outputs.find((o) => /(^|#)snap_benefit$/.test(o));
        if (key) response.results[i].outputs[key] = { kind: "scalar", name: "snap_benefit", id: key, dtype: "decimal", value: { kind: "decimal", value: "0" } };
      });
      return response;
    });
    await withheld({});
    // The check itself failed, or gave no answer.
    vi.mocked(runCompiled).mockImplementation(async (slug, request) => {
      if (request.queries.some((q) => q.outputs.some((o) => o.endsWith("#snap_eligible")))) throw new EngineError("axiom-engine 500");
      return mockRun()(slug, request);
    });
    expect(await lookup("snap_net_income", COLORADO, {})).toMatchObject({ kind: "snap_not_determined" });
    vi.mocked(runCompiled).mockImplementation(mockRun((rule) => (rule === "snap_eligible" ? undefined : passing(rule))));
    await withheld({});
  });

  it("gives everything else as before", async () => {
    vi.mocked(runCompiled).mockImplementation(mockRun());
    expect(await compute(COLORADO, {})).toMatchObject({ primary_output: "snap_benefit" });
    vi.mocked(runCompiled).mockImplementation(notEligible);
    // Table values, a rule about the person, and the other States.
    for (const output of ["snap_maximum_allotment", "co_snap_expanded_categorical_gross_income_limit", "snap_member_citizenship_or_alien_status_eligible"]) {
      expect(await lookup(output, COLORADO, {})).toMatchObject({ name: output });
    }
    for (const slug of ["us-ca-snap", "us-ny-snap"]) {
      expect(await compute(slug, {}), slug).toMatchObject({ primary_output: "snap_benefit" });
      expect(await lookup("snap_eligible", slug, {}), slug).toMatchObject({ value: "not_holds" });
    }
    // Somebody who lives alone and fails a rule about the person.
    vi.mocked(runCompiled).mockImplementation(mockRun((rule) => (rule === "snap_eligible" || /citizenship/.test(rule) ? "not_holds" : passing(rule))));
    expect(await compute(COLORADO, { household_size: 1 })).toMatchObject({ primary_output: "snap_benefit" });
  });

  it("the model is told to say no more than that", () => {
    const prompt = buildSystemPrompt();
    expect(prompt).toContain("kind: snap_not_determined");
    expect(prompt).not.toMatch(/Where Axiom can't apply a state's broad-based categorical eligibility/);
  });
});

describe.skipIf(!engineAvailable())("on the real engine", () => {
  beforeEach(() => {
    vi.mocked(runCompiled).mockImplementation(runEngine);
  });
  const EARNED = "snap_countable_earned_income";
  const SAVINGS = "liquid_resource_current_redemption_rate";
  const family: Facts[] = [{ member_age: 40 }, { member_age: 8 }, { member_age: 5 }];

  it("withholds the answer above the lower income limit, above the higher one, and above the savings limit", async () => {
    // For three people in FY2026 the limits are $2,888 (130%) and about $4,400 (200%) a month.
    await withheld({ [EARNED]: 3300 }, family);
    await withheld({ [EARNED]: 6000 }, family);
    await withheld({ [SAVINGS]: 5000 }, family);
    await withheld({ household_size: 1, [EARNED]: 2200 }, [{ member_age: 40 }]);
  }, 120_000);

  it("gives the same amount as before below them", async () => {
    for (const [facts, members] of [[{ [EARNED]: 1000 }, family], [{ [SAVINGS]: 500 }, family], [{}, [{ member_age: 40 }]]] as Array<[Facts, Facts[]]>) {
      const { program, period, facts: given, members: people } = call(COLORADO, facts, members);
      const before = numericOutput(await computeProgram({ program: getProgram(program)!, period, facts: { ...given, household_lives_in_application_state: true }, members: people }), "snap_benefit");
      expect(before).toBeGreaterThan(0);
      expect(numericOutput((await compute(COLORADO, facts, members)) as unknown as ShapedResult, "snap_benefit")).toBe(before);
    }
  }, 120_000);
});
