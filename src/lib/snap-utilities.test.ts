import { beforeEach, describe, expect, it, vi } from "vitest";

import { mockRun, passing } from "../../scripts/mock-engine";
import { answers, engineAvailable, SNAP_TEST_PERIOD } from "../../scripts/snap-scenarios";
import { EngineError, runCompiled } from "./engine";
import type { Facts } from "./request-builder";
import { givenLines, type Given } from "./snap-given";
import { createTools } from "./tools";

vi.mock("./engine", async (importOriginal) => {
  const engine = await importOriginal<typeof import("./engine")>();
  return { ...engine, runCompiled: vi.fn(engine.runCompiled) };
});
const { runCompiled: runEngine } = await vi.importActual<typeof import("./engine")>("./engine");

const tools = createTools();
const context = { toolCallId: "snap-utilities-test", messages: [] };
const CALIFORNIA = "us-ca-snap";
const EARNED = "snap_gross_monthly_earned_income";
const RENT = "household_shelter_costs_incurred";
const HEATING = "household_has_heating_and_cooling_costs_separate_from_rent_or_mortgage";
const START =
  "doesn't count California's smaller allowance for households that pay for other utilities, such as water, sewer, trash or a phone, but not for heating or cooling. If you pay for at least two of these, or for a phone, ";
const HIGHER = `${START}your real amount may be higher. Your county office can tell you.`;
const QUALIFY = `${START}you might still qualify. Your county office can tell you.`;
type Result = { taken_as_given?: Given; kind?: string };

const call = (program: string, facts: Facts, members: Facts[] = [{ member_age: 40 }]) => ({
  program, period: SNAP_TEST_PERIOD, facts: { ...answers(program).facts, household_size: members.length, ...facts }, members: members.map((m) => ({ facts: m })),
});
const compute = async (...args: Parameters<typeof call>) => (await tools.compute.execute!(call(...args), context)) as Result;
const lookup = async (output: string, ...args: Parameters<typeof call>) => (await tools.lookup_value.execute!({ ...call(...args), output }, context)) as Result;

beforeEach(() => {
  vi.mocked(runCompiled).mockReset();
});

describe("the sentence on California's smaller allowance", () => {
  it("stands under the facts, once, and names its results where the facts differ", () => {
    const a = { result: "$24", facts: "A", note: HIGHER };
    expect(givenLines([a, { result: "Snap net income ($900)", facts: "A" }, a])).toBe(`This takes as given: A. If one of these is wrong, tell me.\n\nThis ${HIGHER}`);
    expect(givenLines([a, { result: "$180", facts: "B" }])).toBe(`$24 takes as given: A.\n\n$180 takes as given: B. If one of these is wrong, tell me.\n\n$24 ${HIGHER}`);
  });

  it("is said where the second calculation fails, and not where it changes nothing, with heating counted or in another State", async () => {
    vi.mocked(runCompiled).mockImplementation(async (slug, request) => {
      if (request.mode === "fast" && request.dataset.inputs.some((i) => i.name.endsWith(`#input.${HEATING}`) && i.value.value === true)) throw new EngineError("axiom-engine 500");
      return mockRun((rule) => (rule === "snap_eligible" ? "not_holds" : passing(rule)))(slug, request);
    });
    expect((await lookup("snap_eligible", CALIFORNIA, {})).taken_as_given?.note).toBe(QUALIFY);
    vi.mocked(runCompiled).mockImplementation(mockRun((rule) => (rule === "snap_eligible" ? "not_holds" : passing(rule))));
    expect((await lookup("snap_eligible", CALIFORNIA, {})).taken_as_given).toEqual({ result: expect.any(String), facts: expect.any(String) });
    expect((await lookup("snap_eligible", CALIFORNIA, { [HEATING]: true })).taken_as_given).not.toHaveProperty("note");
    expect((await lookup("snap_eligible", "us-ny-snap", {})).taken_as_given).not.toHaveProperty("note");
  });
});

describe.skipIf(!engineAvailable())("on the real engine", () => {
  beforeEach(() => {
    vi.mocked(runCompiled).mockImplementation(runEngine);
  });

  it("is said where the allowance could raise the result, and nowhere else", async () => {
    const family = [{ member_age: 40 }, { member_age: 38 }, { member_age: 8 }];
    const costs = { [EARNED]: 1500, [RENT]: 900 };
    expect((await compute(CALIFORNIA, costs)).taken_as_given?.note).toBe(HIGHER);
    expect((await lookup("snap_benefit", CALIFORNIA, costs)).taken_as_given?.note).toBe(HIGHER);
    expect((await compute(CALIFORNIA, { [EARNED]: 3800, [RENT]: 1400 }, family)).taken_as_given).toMatchObject({ result: "$0", note: QUALIFY });
    for (const [why, facts, members] of [
      ["heating counted", { ...costs, [HEATING]: true }], ["the highest amount already", {}], ["the most that shelter costs can count for", { ...costs, [RENT]: 2500 }],
      ["too much gross income", { ...costs, [EARNED]: 6000 }], ["no immigration status", {}, [{ member_age: 40, member_is_us_citizen: false }]],
    ] as Array<[string, Facts, Facts[]?]>) expect((await compute(CALIFORNIA, facts, members)).taken_as_given, why).not.toHaveProperty("note");
    expect((await lookup("snap_eligible", CALIFORNIA, costs)).taken_as_given, "a yes").not.toHaveProperty("note");
    expect((await lookup("snap_net_income", CALIFORNIA, costs)).taken_as_given, "not an amount of SNAP").not.toHaveProperty("note");
    for (const [slug, earned] of [["us-ny-snap", EARNED], ["us-co-snap", "snap_countable_earned_income"]]) {
      expect((await compute(slug, { [earned]: 1500, [RENT]: 900 })).taken_as_given, slug).toEqual({ result: expect.stringMatching(/^\$/), facts: expect.any(String) });
    }
  }, 120_000);
});
