import { convertArrayToReadableStream } from "ai/test";
import { describe, expect, it } from "vitest";

import { answers, engineAvailable, SNAP_TEST_PERIOD } from "../../scripts/snap-scenarios";
import { CATALOG_OVERLAY } from "./catalog-overlay";
import { getProgram } from "./catalog";
import { describeProgramPayload } from "./describe";
import { answerStream } from "./paused-answer";
import { computeProgram, type Facts } from "./request-builder";
import { givenLines, type Given } from "./snap-given";
import { UNDETERMINED } from "./snap-undetermined";
import { createTools } from "./tools";

const NY = "us-ny-snap";
const CO = "us-co-snap";
const HEAP = "New York's rules and federal law differ on the heating allowance for households that get energy aid (HEAP). Your SNAP office can tell you which one it uses.";
const LAND = "This counts one of the two land values. If they belong to two pieces of land, the answer may be different. Your county office can tell you.";
const HOME = "If you left a home that you pay for because of work, training, illness or a disaster and plan to go back, its costs may count. Your county office can tell you.";

describe.skipIf(!engineAvailable())("SNAP facts that the rules can't count yet, on the compiled rules", () => {
  const tools = createTools();
  const context = { toolCallId: "snap-cases-test", messages: [] };
  type Result = { kind?: string; error?: string; value?: unknown; taken_as_given?: Given; outputs?: Array<{ name: string; value: unknown }> };

  const INCOME = { other_gain_or_benefit_payments: 1000 };
  const SOLD = { transferred_resources_sold_or_traded_at_or_near_fair_market_value: true };
  const GIFT = { resource_transfer_by_counted_person_within_review_period: true, resource_transferred_knowingly_to_qualify_for_snap: true };
  const VALUES = { real_property_county_assessor_actual_value: 2000, real_property_current_assessed_valuation: 150 };
  const LEFT = { ...INCOME, all_household_members_experiencing_homelessness: true, homeless_household_free_shelter_all_month: true, household_shelter_costs_incurred: 900 };
  const BACK = "temporary_absence_for_allowed_reason_with_intent_to_return";
  const ENERGY = { household_entitled_to_heap_or_liheaa_payment: true, snap_total_monthly_unearned_income: 1000, household_shelter_costs_incurred: 400 };
  const OLD = { member_age: 70, snap_member_is_elderly_or_disabled: true };
  const NO_SSN = { member_refused_or_failed_to_provide_or_apply_for_ssn: true };

  /** Facts, the benefit, the sentences under it, and what looked-up results
   *  give: a value, and the sentences unless there are none. */
  type Row = [Facts, Facts, number, string[], Record<string, [unknown, string[]?]>];
  const CASES: Array<[string, string, Row[]]> = [
    [CO, "two values for land, one, and two for somebody who can't get SNAP", [
      [VALUES, {}, 298, [LAND], { snap_eligible: ["holds", [LAND]], snap_real_property_fair_market_value: [2000], snap_member_citizen_or_national_status_eligible: ["holds"] }],
      [{ real_property_county_assessor_actual_value: 2000 }, {}, 298, [], {}],
      [VALUES, NO_SSN, 0, [], { snap_eligible: ["not_holds"] }],
    ]],
    [CO, "a home left behind, and one with a word on going back", [
      [LEFT, {}, 60, [HOME], { snap_regular_month_allotment: [60, [HOME]], snap_member_citizen_or_national_status_eligible: ["holds"] }],
      [{ ...LEFT, [BACK]: false }, {}, 60, [], { snap_regular_month_allotment: [60] }],
      [{ ...LEFT, [BACK]: true }, {}, 60, [], { snap_eligible: ["holds"], snap_net_income: [791] }],
    ]],
    [CO, "both in one result", [[{ ...VALUES, ...LEFT }, {}, 60, [LAND, HOME], {}]]],
    [CO, "two values for land beside medical bills", [
      [{ ...VALUES, ...INCOME, total_medical_expenses: 100 }, OLD, 80, [LAND], { snap_regular_month_allotment: [110, [LAND]] }],
      [{ ...INCOME, total_medical_expenses: 100 }, OLD, 80, [], { snap_regular_month_allotment: [110] }],
    ]],
    [NY, "energy aid, and energy aid without a benefit", [
      [ENERGY, {}, 62, [HEAP], { snap_eligible: ["holds", [HEAP]] }],
      [{ ...ENERGY, snap_total_monthly_unearned_income: 3000 }, {}, 0, [], { snap_eligible: ["not_holds"] }],
    ]],
  ];
  const call = (program: string, facts: Facts, person: Facts) => ({ program, period: SNAP_TEST_PERIOD, facts: { ...answers(program).facts, ...facts }, members: [{ facts: { member_age: 40, ...person } }] });
  const compute = async (...args: Parameters<typeof call>) => (await tools.compute.execute!(call(...args), context)) as Result;
  const lookup = async (output: string, ...args: Parameters<typeof call>) => (await tools.lookup_value.execute!({ ...call(...args), output }, context)) as Result;

  it.each(CASES)("%s, %s: the result from before, with its sentences", async (program, _case, rows) => {
    for (const [facts, person, benefit, notes, others] of rows) {
      const result = await compute(program, facts, person);
      expect(result.outputs).toEqual((await computeProgram({ ...call(program, facts, person), program: getProgram(program)! })).outputs);
      expect([result.outputs?.find(({ name }) => name === "snap_benefit")?.value, result.taken_as_given?.printed_notes ?? []], JSON.stringify(facts)).toEqual([benefit, notes]);
      for (const [output, [value, under = []]] of Object.entries<[unknown, string[]?]>({ snap_benefit: [benefit, notes], ...others })) {
        const looked = await lookup(output, program, facts, person);
        expect([looked.value, looked.taken_as_given?.printed_notes ?? []], `${output} ${JSON.stringify(facts)}`).toEqual([value, under]);
      }
    }
  }, 60_000);

  it("something sold at its value, and something given away beside it, as the hint asks for it: the rules' answers", async () => {
    expect(CATALOG_OVERLAY[CO].hints!.transferred_resources_sold_or_traded_at_or_near_fair_market_value).toContain("If something was given away too, leave this out.");
    const [sold, gift] = [await compute(CO, { ...GIFT, ...SOLD }, {}), await compute(CO, GIFT, {})];
    expect(sold.outputs?.find(({ name }) => name === "snap_benefit")?.value).toBe(298);
    expect(gift).toMatchObject({ kind: "snap_not_determined", error: UNDETERMINED[CO] });
    expect((await lookup("snap_benefit", CO, { ...GIFT, ...SOLD }, {})).value).toBe(298);
    expect((await lookup("snap_benefit", CO, GIFT, {})).error).toBe(gift.error);
  }, 60_000);
});

describe("the sentences under a result", () => {
  const [a, b, plain]: Given[] = [{ result: "$80", facts: "A", printed_notes: [LAND] }, { result: "$99", facts: "B", printed_notes: [LAND] }, { result: "Snap net income ($900)", facts: "A" }];
  const answer = async (words: string, ...given: Given[]) => {
    const parts = [
      ...given.flatMap((taken_as_given) => [{ type: "tool-result", toolName: "compute", args: { program: CO }, result: { outputs: [], taken_as_given } }]),
      { type: "step-finish", finishReason: "tool-calls" }, { type: "text-delta", textDelta: words }, { type: "step-finish", finishReason: "stop" }, { type: "finish" },
    ];
    const stream = answerStream([{ role: "user", text: "SNAP in Colorado?" }])({ tools: {}, stopStream() {} } as never) as unknown as TransformStream<object, { type: string; textDelta?: string }>;
    const reader = convertArrayToReadableStream<object>(parts).pipeThrough(stream).getReader();
    let all = "";
    for (let next = await reader.read(); !next.done; next = await reader.read()) if (next.value.type === "text-delta") all += next.value.textDelta;
    return all;
  };

  it("come last with one line of facts, and each beside its line with several", () => {
    expect(givenLines([a, plain, a])).toBe(`This takes as given: A. If one of these is wrong, tell me.\n\n${LAND}`);
    expect(givenLines([{ ...a, printed_notes: [LAND, HOME] }])).toBe(`This takes as given: A. If one of these is wrong, tell me.\n\n${LAND} ${HOME}`);
    expect(givenLines([a, { ...b, printed_notes: undefined }])).toBe(`$80 takes as given: A. ${LAND}\n\n$99 takes as given: B. If one of these is wrong, tell me.`);
    expect(givenLines([plain])).toBe("This takes as given: A. If one of these is wrong, tell me.");
  });

  it("stand once for one result, also in bold by the assistant, and for each of two", async () => {
    const bold = LAND.replace("one of the two", "**one of the two**").replace("answer may", "answer\n\nmay");
    expect(await answer("**$80.**", a)).toBe(`**$80.**\n\n${givenLines([a])}`);
    for (const words of [LAND, bold]) expect(await answer(`**$80.** ${words}`, a)).toBe(`**$80.** ${words}\n\nThis takes as given: A. If one of these is wrong, tell me.`);
    expect(await answer(`**$80 or $99.** ${bold}`, a, b)).toBe(`**$80 or $99.** ${bold}\n\n${givenLines([a, b])}`);
    expect(givenLines([a, b]).split(LAND)).toHaveLength(3);
  });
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
