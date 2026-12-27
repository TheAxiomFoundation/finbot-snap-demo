import { convertArrayToReadableStream } from "ai/test";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { mockRun, passing } from "../../scripts/mock-engine";
import { answers, engineAvailable, SNAP_TEST_PERIOD } from "../../scripts/snap-scenarios";
import { CATALOG_OVERLAY } from "./catalog-overlay";
import { getProgram } from "./catalog";
import { describeProgramPayload } from "./describe";
import { runCompiled } from "./engine";
import { answerStream } from "./paused-answer";
import { computeProgram, type Facts } from "./request-builder";
import { givenLines, type Given } from "./snap-given";
import { createTools } from "./tools";

vi.mock("./engine", async (importOriginal) => {
  const engine = await importOriginal<typeof import("./engine")>();
  return { ...engine, runCompiled: vi.fn(engine.runCompiled) };
});
const { runCompiled: runEngine } = await vi.importActual<typeof import("./engine")>("./engine");

const tools = createTools();
const context = { toolCallId: "snap-cases-test", messages: [] };
type Result = { kind?: string; error?: string; hint?: string; taken_as_given?: Given; outputs?: Array<{ name: string; value: unknown }> };
const call = (program: string, facts: Facts, member: Facts = { member_age: 40 }) => ({ program, period: SNAP_TEST_PERIOD, facts: { ...answers(program).facts, ...facts }, members: [{ facts: member }] });
const compute = async (...args: Parameters<typeof call>) => (await tools.compute.execute!(call(...args), context)) as Result;
const lookup = async (output: string, ...args: Parameters<typeof call>) => (await tools.lookup_value.execute!({ ...call(...args), output }, context)) as Result;

const NY = "us-ny-snap";
const CO = "us-co-snap";
const OLD = { member_age: 70, snap_member_is_elderly_or_disabled: true };
const RETURNS = "temporary_absence_for_allowed_reason_with_intent_to_return";
const AID = { household_entitled_to_heap_or_liheaa_payment: true };
const METER = { household_in_central_meter_housing_charged_only_for_excess_heating_or_cooling: true };
const HEATING = { household_incurred_or_anticipated_heating_or_cooling_costs_separate_from_rent_or_mortgage: true };
const GIFT = { resource_transfer_by_counted_person_within_review_period: true, resource_transferred_knowingly_to_qualify_for_snap: true };
const SALE = { transferred_resources_sold_or_traded_at_or_near_fair_market_value: true };
const LAND = { real_property_actual_value_reported_by_county_assessor: true, real_property_county_assessor_actual_value: 2000 };
const LEFT = { all_household_members_experiencing_homelessness: true, homeless_household_free_shelter_all_month: true };
const RENT = { household_shelter_costs_incurred: 900 };
const bills = (amount: number) => ({ total_medical_expenses: amount });

/** Each with the reply in place of a result, and with facts beside it that change nothing. */
const INSTEAD: Array<[string, Facts, Facts[]]> = [
  ["its rules don't tell something given away from something sold", { ...GIFT, ...SALE }, [SALE, { resource_transfer_by_counted_person_within_review_period: true, ...SALE }]],
  ["its rules count only one piece of land", { ...LAND, real_property_current_assessed_valuation: 2000 }, [LAND, { real_property_current_assessed_valuation: 2000, real_property_assessment_percentage_rate: 1 }]],
  ["Did you leave the home that you pay for because of work, training, illness or a disaster, and do you plan to go back?", { ...LEFT, ...RENT }, [LEFT, RENT, { ...LEFT, ...RENT, [RETURNS]: false }]],
  ["somebody who pays for a home while staying elsewhere for free", { ...LEFT, ...RENT, [RETURNS]: true }, [{ ...RENT, [RETURNS]: true }, { ...LEFT, [RETURNS]: true }]],
];
/** Each with the sentence under the amount, and with facts beside it that don't bring it. */
const UNDER: Array<[string, string, Array<[Facts, Facts?]>, Array<[Facts, Facts?]>]> = [
  [NY, "New York's rules and federal law differ on the heating allowance for households that get energy aid (HEAP). Your SNAP office can tell you which one it uses.",
    [[AID], [{ ...AID, ...METER }], [{ ...AID, ...METER, ...HEATING }]], [[AID, OLD], [{ ...AID, ...METER }, OLD], [{ ...AID, ...HEATING }], [METER], [HEATING]]],
  [CO, "This doesn't count Colorado's standard medical deduction of $165, so the real amount may be higher. Your county office can tell you.",
    [[bills(36), OLD], [bills(165), OLD], [bills(199), OLD]], [[bills(35), OLD], [bills(200), OLD], [bills(100)], [{}, OLD]]],
];

beforeEach(() => {
  vi.mocked(runCompiled).mockReset();
  vi.mocked(runCompiled).mockImplementation(mockRun());
});

describe("SNAP facts that the rules can't count yet", () => {
  it("get the reply in place of a result, computed or looked up, and not a rule about a person or a table value", async () => {
    for (const [words, facts, around] of INSTEAD) {
      for (const result of [await compute(CO, facts), await lookup("snap_benefit", CO, facts), await lookup("snap_net_income", CO, facts)]) {
        expect(result, words).toMatchObject({ kind: "snap_not_determined", error: expect.stringContaining(words) });
        expect(result).not.toHaveProperty("outputs");
        expect(result).not.toHaveProperty("value");
      }
      for (const output of ["snap_member_citizenship_or_alien_status_eligible", "snap_maximum_allotment"]) expect((await lookup(output, CO, facts)).kind, output).toBeUndefined();
      for (const others of around) expect((await compute(CO, others)).kind, JSON.stringify(others)).toBeUndefined();
      expect((await compute(NY, Object.fromEntries(Object.entries(facts).filter(([name]) => getProgram(NY)!.inputs.Household.some((slot) => slot.name === name))))).kind).toBeUndefined();
    }
    expect((await compute(CO, { ...LEFT, ...RENT })).hint).toContain(RETURNS);
  });

  it("keep the amount and bring one sentence under the benefit", async () => {
    for (const [program, words, those, others] of UNDER) {
      for (const [facts, member] of those) {
        expect((await compute(program, facts, member)).taken_as_given?.printed_note, JSON.stringify(facts)).toBe(words);
        expect((await lookup("snap_benefit", program, facts, member)).taken_as_given?.printed_note).toBe(words);
        expect((await lookup("snap_net_income", program, facts, member)).taken_as_given).toEqual({ result: expect.any(String), facts: expect.any(String) });
      }
      for (const [facts, member] of others) expect((await compute(program, facts, member)).taken_as_given, JSON.stringify(facts)).not.toHaveProperty("printed_note");
    }
  });

  it("have the sentence last with one line of facts, and beside its own line with several", () => {
    const [a, b, plain] = [{ result: "$24", facts: "A", printed_note: "Note." }, { result: "$39", facts: "B" }, { result: "Snap net income ($900)", facts: "A" }];
    expect(givenLines([a, plain, a])).toBe("This takes as given: A. If one of these is wrong, tell me.\n\nNote.");
    expect(givenLines([a, b])).toBe("$24 takes as given: A. Note.\n\n$39 takes as given: B. If one of these is wrong, tell me.");
    expect(givenLines([b])).toBe("This takes as given: B. If one of these is wrong, tell me.");
  });

  it("have the sentence once in the answer, also when the assistant writes it", async () => {
    const [program, words, [[facts, member]]] = UNDER[1];
    const result = await compute(program, facts, member);
    const answer = async (text: string) => {
      const parts = [{ type: "tool-result", toolName: "compute", args: { program }, result }, { type: "step-finish", finishReason: "tool-calls" }, { type: "text-delta", textDelta: text }, { type: "step-finish", finishReason: "stop" }, { type: "finish" }];
      const stream = answerStream([{ role: "user", text: "SNAP in Colorado?" }])({ tools: {}, stopStream() {} } as never) as unknown as TransformStream<object, { type: string; textDelta?: string }>;
      const reader = convertArrayToReadableStream<object>(parts).pipeThrough(stream).getReader();
      let all = "";
      for (let next = await reader.read(); !next.done; next = await reader.read()) if (next.value.type === "text-delta") all += next.value.textDelta;
      return all;
    };
    expect((await answer("**Done.**")).endsWith(`If one of these is wrong, tell me.\n\n${words}`)).toBe(true);
    expect((await answer(`**Done.** ${words}`)).split(words)).toHaveLength(2);
    expect(result.taken_as_given?.printed_note).toBe(words);
  });

  it.skipIf(!engineAvailable())("change no calculation: the result is the one from before, or the reply", async () => {
    vi.mocked(runCompiled).mockImplementation(runEngine);
    const cases: Array<[string, Facts, Facts?]> = [
      ...INSTEAD.flatMap(([, facts, around]) => [facts, ...around].map((one): [string, Facts] => [CO, { other_gain_or_benefit_payments: 1000, ...one }])),
      ...UNDER.flatMap(([program, , those, others]) => [...those, ...others].map(([facts, member]): [string, Facts, Facts?] => [program, { household_shelter_costs_incurred: 300, ...facts }, member])),
    ];
    for (const one of cases) {
      const { program, ...options } = call(...one);
      const { provenance: _provenance, stamps: _stamps, ...before } = await computeProgram({ program: getProgram(program)!, ...options });
      const { _ms, taken_as_given: _given, ...now } = (await compute(...one)) as Result & { _ms: number };
      if (now.kind === undefined) expect(now, JSON.stringify(one)).toEqual(before);
      else expect(now, JSON.stringify(one)).toMatchObject({ kind: "snap_not_determined" });
    }
  }, 120_000);
});

describe("the hints at the inputs", () => {
  it("belong to inputs that the assistant is shown, and come with those only", () => {
    for (const program of [NY, CO]) {
      const hints = CATALOG_OVERLAY[program].hints!;
      const shown = Object.values(getProgram(program)!.inputs).flat().filter((slot) => !slot.aux).map((slot) => slot.name);
      expect(shown, program).toEqual(expect.arrayContaining(Object.keys(hints)));
      expect(describeProgramPayload(getProgram(program)!)).toMatchObject({ input_hints: hints });
    }
    expect(describeProgramPayload(getProgram(CO)!, "sewer")).toMatchObject({ input_hints: { household_pays_sewer_utility_cost: "A septic tank counts like sewer." } });
    expect(Object.keys((describeProgramPayload(getProgram(CO)!, "sewer") as { input_hints: object }).input_hints)).toHaveLength(1);
    for (const slug of ["us-ca-snap", "us-fiit"]) expect(describeProgramPayload(getProgram(slug)!)).not.toHaveProperty("input_hints");
  });
});
