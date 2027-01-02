import { beforeEach, describe, expect, it, vi } from "vitest";

import { answers, engineAvailable, SNAP_TEST_PERIOD } from "../../scripts/snap-scenarios";
import { getProgram } from "./catalog";
import { EngineError, runCompiled, type ExecutionRequest, type ExecutionResponse } from "./engine";
import { quickRun, withQuickRuns } from "./quick-runs";
import { buildRequest, type BuildOptions, type Facts } from "./request-builder";
import { createTools } from "./tools";

vi.mock("./engine", async (importOriginal) => {
  const engine = await importOriginal<typeof import("./engine")>();
  return { ...engine, runCompiled: vi.fn(engine.runCompiled) };
});
const { runCompiled: runEngine } = await vi.importActual<typeof import("./engine")>("./engine");

const CO = "us-co-snap";
const PAY = "snap_countable_earned_income";
const home = (facts: Facts, ...people: Facts[]): BuildOptions => ({
  program: getProgram(CO)!, period: SNAP_TEST_PERIOD, facts: { ...answers(CO).facts, household_size: people.length, ...facts }, members: people.map((own) => ({ facts: own })),
});
const read = (options: BuildOptions, ...names: string[]) => quickRun(options, buildRequest({ ...options, outputsOverride: names, memberChecks: [], mode: "fast" }).request);
const runs = () => vi.mocked(runCompiled).mock.calls.map(([, request]) => request);
/** What each answer says for the household: its id, and the names with their values. */
const values = ({ results }: ExecutionResponse) =>
  results.filter((one) => one.entity_id === "household:1").map((one) => Object.fromEntries(Object.entries(one.outputs).map(([key, output]) => [key.split("#").pop(), output.kind === "scalar" ? Number(output.value.value) : output.outcome])));

beforeEach(() => {
  vi.mocked(runCompiled).mockReset();
});

describe("the quick calculations of one call", () => {
  /** An engine that answers with each household's own pay. Its net income is $1 more, so that no result passes for another one. */
  const payOf = ({ dataset }: ExecutionRequest, id: string) => Number(dataset.inputs.find((one) => one.entity_id === id && one.name.endsWith(`#input.${PAY}`))!.value.value);
  const pays = async (_slug: string, request: ExecutionRequest) => ({
    metadata: { requested_mode: "fast", actual_mode: "fast", fallback_reason: null },
    results: request.queries.map((query) => ({
      entity_id: query.entity_id, period: query.period,
      outputs: Object.fromEntries(query.outputs.map((id) => [id, { kind: "scalar", id, name: id, dtype: "decimal", value: { kind: "decimal", value: String(payOf(request, query.entity_id) + (id.endsWith("snap_net_income") ? 1 : 0)) } }])),
    })),
  }) as unknown as ExecutionResponse;
  const adult = { member_age: 40 };
  const [one, two] = [home({ [PAY]: 100 }, adult), home({ [PAY]: 200 }, adult, { member_age: 5 })];

  it("go out in one run if they're asked for at the same moment, and each gets its own household's values", async () => {
    vi.mocked(runCompiled).mockImplementation(pays);
    const found = await withQuickRuns(() => Promise.all([read(one, "snap_benefit"), read(two, "snap_benefit"), read(one, "snap_net_income")]));
    // Each one what it asked for, and nothing else.
    expect(found.map(values)).toEqual([[{ snap_benefit: 100 }], [{ snap_benefit: 200 }], [{ snap_net_income: 101 }]]);
    expect(runs()).toHaveLength(1);
    // The same people with another pay are a household of their own here.
    const paid = await withQuickRuns(() => Promise.all([read(one, "snap_benefit"), read(home({ [PAY]: 300 }, adult), "snap_benefit")]));
    expect(paid.map((response) => values(response)[0].snap_benefit)).toEqual([100, 300]);
    const [{ queries, dataset }] = runs();
    // One query for each household, and the people of one aren't those of the other.
    expect(queries.filter(({ entity_id }) => entity_id.startsWith("household")).map(({ entity_id }) => entity_id)).toEqual(["household:1", "household:1~1"]);
    const ages = dataset.inputs.filter((input) => input.name.endsWith("#input.member_age")).map((input) => [input.entity_id, Number(input.value.value)]);
    expect(ages).toEqual(expect.arrayContaining([["person:1", 40], ["person:1~1", 40], ["person:2~1", 5]]));
    expect(new Set(dataset.inputs.map((input) => `${input.name} ${input.entity_id} ${input.interval.start}`)).size).toBe(dataset.inputs.length);
  });

  it("never run twice, also later in the same call, and belong to one call", async () => {
    vi.mocked(runCompiled).mockImplementation(pays);
    await withQuickRuns(async () => {
      const first = await Promise.all([read(one, "snap_benefit"), read(one, "snap_benefit")]);
      expect(first[0]).toBe(first[1]);
      expect(await read({ ...one }, "snap_benefit")).toBe(first[0]);
      expect(runs()).toHaveLength(1);
      await read(one, "snap_net_income");
      expect(runs()).toHaveLength(2);
    });
    await withQuickRuns(() => read(one, "snap_benefit"));
    expect(runs()).toHaveLength(3);
    // Without a tool call each goes out by itself.
    await Promise.all([read(one, "snap_benefit"), read(one, "snap_benefit")]);
    expect(runs()).toHaveLength(5);
  });

  it("stay apart for two calls at the same time", async () => {
    vi.mocked(runCompiled).mockImplementation(pays);
    const call = (home: BuildOptions) => withQuickRuns(() => Promise.all([read(home, "snap_benefit"), read(home, "snap_net_income")]));
    const found = await Promise.all([call(one), call(two)]);
    expect(found.map((some) => some.map(values))).toEqual([[[{ snap_benefit: 100 }], [{ snap_net_income: 101 }]], [[{ snap_benefit: 200 }], [{ snap_net_income: 201 }]]]);
    expect(runs().map(({ queries }) => queries.map(({ entity_id }) => entity_id))).toEqual([["household:1"], ["household:1"]]);
  });

  it("take a household's results by its id and month, and go one by one where a run leaves one out", async () => {
    type Results = ExecutionResponse["results"];
    const changed = (change: (results: Results) => Results) => async (slug: string, request: ExecutionRequest) => {
      const response = await pays(slug, request);
      return request.queries.length > 1 ? { ...response, results: change(response.results) } : response;
    };
    const without = ({ outputs, ...one }: Results[number]) => ({ ...one, outputs: {} });
    for (const [change, count] of [
      [(all: Results) => [...all].reverse(), 1], [(all: Results) => all.slice(1), 3], [(all: Results) => [without(all[0]), ...all.slice(1)], 3],
      [(all: Results) => all.map((some) => ({ ...some, period: { ...some.period, start: "2020-01-01" } })), 3], [(all: Results) => [all[0], all[0]], 3],
    ] as Array<[(all: Results) => Results, number]>) {
      vi.mocked(runCompiled).mockReset();
      vi.mocked(runCompiled).mockImplementation(changed(change));
      const found = await withQuickRuns(() => Promise.all([read(one, "snap_benefit"), read(two, "snap_benefit")]));
      expect(found.map(values), String(change)).toEqual([[{ snap_benefit: 100 }], [{ snap_benefit: 200 }]]);
      expect(runs(), String(change)).toHaveLength(count);
    }
  });

  it("go one by one where the run of several fails, so that an error stays with its own household", async () => {
    vi.mocked(runCompiled).mockImplementation(async (slug, request) => {
      if (request.dataset.inputs.some((input) => input.name.endsWith(`#input.${PAY}`) && Number(input.value.value) === 200)) throw new EngineError("axiom-engine 500");
      return pays(slug, request);
    });
    const [good, bad] = await withQuickRuns(() => Promise.allSettled([read(one, "snap_benefit"), read(two, "snap_benefit")]));
    expect(good).toMatchObject({ status: "fulfilled" });
    expect(bad).toMatchObject({ status: "rejected" });
    expect(runs()).toHaveLength(3);
  });
});

describe.skipIf(!engineAvailable())("on the compiled rules", () => {
  beforeEach(() => {
    vi.mocked(runCompiled).mockImplementation(runEngine);
  });
  const names = ["snap_monthly_allotment", "snap_eligible", "snap_net_income", "snap_total_gross_income"];
  const homes = [
    home({ [PAY]: 900, household_shelter_costs_incurred: 800 }, { member_age: 40 }),
    home({ [PAY]: 1900 }, { member_age: 34 }, { member_age: 8 }, { member_age: 5 }),
    home({ retirement_disability_payments: 1200, household_shelter_costs_incurred: 975.5 }, { member_age: 75, snap_member_is_elderly_or_disabled: true }),
    home({}, { member_age: 30 }, { member_age: 31, member_is_us_citizen: false }),
  ];

  it("several households in one run get the results that each gets alone", async () => {
    const alone = [];
    for (const one of homes) alone.push(values(await read(one, ...names)));
    vi.mocked(runCompiled).mockClear();
    const together = await withQuickRuns(() => Promise.all(homes.map((one) => read(one, ...names))));
    expect(runs()).toHaveLength(1);
    expect(together.map(values)).toEqual(alone);
    expect(new Set(alone.map((one) => JSON.stringify(one))).size).toBe(homes.length);
  }, 60_000);

  // An ordinary answer with an amount: the calculation, and at most two runs for its checks.
  const INCOME = { [CO]: PAY, "us-ca-snap": "snap_gross_monthly_earned_income", "us-ny-snap": "snap_gross_monthly_earned_income" };
  it.each(Object.entries(INCOME))("%s: an answer with an amount takes at most three runs, and none twice", async (program, pay) => {
    for (const ages of [[40], [38, 36, 9, 4]]) for (const facts of [{}, { [pay]: 1000 * ages.length ** 0.5 }] as Facts[]) {
      vi.mocked(runCompiled).mockClear();
      const args = {
        program, period: SNAP_TEST_PERIOD, members: ages.map((member_age) => ({ facts: { member_age } })),
        facts: { ...answers(program).facts, household_size: ages.length, household_shelter_costs_incurred: 800, ...(program === "us-ny-snap" && pay in facts && { household_has_earned_income_budgeted_for_snap: true }), ...facts },
      };
      const result = await createTools().compute.execute!(args, { toolCallId: "quick-runs-test", messages: [] });
      expect(result, JSON.stringify(facts)).toMatchObject({ primary_output: "snap_benefit" });
      expect(runs().length, `${ages.length} ${JSON.stringify(facts)}`).toBeLessThanOrEqual(3);
      expect(new Set(runs().map((request) => JSON.stringify(request))).size).toBe(runs().length);
    }
  }, 60_000);
});
