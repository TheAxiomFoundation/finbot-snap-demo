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
const MEDICAL = "This doesn't count Colorado's standard medical deduction of $165, so the real amount may be higher. Your county office can tell you.";
const AWAY = "Axiom can't calculate SNAP in Colorado yet for somebody who pays for a home while staying elsewhere for free. Your county office can tell you.";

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
  const bills = (total_medical_expenses: number | string) => ({ ...INCOME, total_medical_expenses });

  /** Facts, the benefit, the sentences under it, and what looked-up results
   *  give: a value, and the sentences unless there are none. */
  type Row = [Facts, Facts, number, string[], Record<string, [unknown, string[]?]>];
  const CASES: Array<[string, string, Row[]]> = [
    [CO, "two values for land, and one", [
      [VALUES, {}, 298, [LAND], { snap_eligible: ["holds", [LAND]], snap_real_property_fair_market_value: [2000], snap_member_citizen_or_national_status_eligible: ["holds"] }],
      [{ real_property_county_assessor_actual_value: 2000 }, {}, 298, [], {}],
    ]],
    [CO, "a home left behind, and one that nobody goes back to", [
      [LEFT, {}, 60, [HOME], { snap_regular_month_allotment: [60, [HOME]], snap_member_citizen_or_national_status_eligible: ["holds"] }],
      [{ ...LEFT, [BACK]: false }, {}, 60, [], { snap_regular_month_allotment: [60] }],
    ]],
    [CO, "medical bills over $35 and under $200, in whole dollars", [
      [bills(35), OLD, 60, [], {}],
      [bills(36), OLD, 61, [MEDICAL], { snap_allotment: [61, [MEDICAL]] }],
      [bills("199.4"), OLD, 109, [MEDICAL], {}],
      [bills("199.75"), OLD, 110, [], { snap_allotment: [110] }],
    ]],
    [CO, "medical bills, only where the amount leaves the deduction out and can be higher", [
      [bills(100), OLD, 80, [MEDICAL], { snap_allotment: [80, [MEDICAL]], snap_regular_month_allotment: [110], snap_eligible: ["holds"] }],
      [bills(100), {}, 60, [], {}],
      [{ total_medical_expenses: 100 }, OLD, 298, [], { snap_allotment: [298] }],
    ]],
    [CO, "two values for land and medical bills", [[{ ...VALUES, ...bills(100) }, OLD, 80, [LAND, MEDICAL], { snap_regular_month_allotment: [110, [LAND]] }]]],
    [NY, "energy aid", [[ENERGY, {}, 62, [HEAP], { snap_eligible: ["holds", [HEAP]] }]]],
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

  it("a home that somebody plans to go back to: the reply for the household's results, and no other", async () => {
    const facts = { ...LEFT, [BACK]: true };
    for (const result of [await compute(CO, facts, {}), await lookup("snap_benefit", CO, facts, {}), await lookup("snap_eligible", CO, facts, {}), await lookup("snap_net_income", CO, facts, {})]) {
      expect(result).toMatchObject({ kind: "snap_not_determined", error: AWAY });
      expect(result).not.toHaveProperty("outputs");
      expect(result).not.toHaveProperty("value");
    }
    const people = getProgram(CO)!.outputs.filter(({ entity, name }) => entity === "Person" && /^snap_member_.*eligible$/.test(name)).map(({ name }) => name);
    expect(people).toContain("snap_member_citizen_or_national_status_eligible");
    for (const name of people) expect((await lookup(name, CO, facts, {})).value, name).toBe((await lookup(name, CO, INCOME, {})).value);
    expect((await lookup("snap_maximum_allotment", CO, facts, {})).value).toBe(298);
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
  const [a, b, plain]: Given[] = [{ result: "$80", facts: "A", printed_notes: [MEDICAL] }, { result: "$99", facts: "B", printed_notes: [MEDICAL] }, { result: "Snap net income ($900)", facts: "A" }];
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
    expect(givenLines([a, plain, a])).toBe(`This takes as given: A. If one of these is wrong, tell me.\n\n${MEDICAL}`);
    expect(givenLines([{ ...a, printed_notes: [LAND, MEDICAL] }])).toBe(`This takes as given: A. If one of these is wrong, tell me.\n\n${LAND} ${MEDICAL}`);
    expect(givenLines([a, { ...b, printed_notes: undefined }])).toBe(`$80 takes as given: A. ${MEDICAL}\n\n$99 takes as given: B. If one of these is wrong, tell me.`);
    expect(givenLines([plain])).toBe("This takes as given: A. If one of these is wrong, tell me.");
  });

  it("stand once for one result, also in bold by the assistant, and for each of two", async () => {
    const bold = MEDICAL.replace("$165", "**$165**");
    expect(await answer("**$80.**", a)).toBe(`**$80.**\n\n${givenLines([a])}`);
    for (const words of [MEDICAL, bold]) expect(await answer(`**$80.** ${words}`, a)).toBe(`**$80.** ${words}\n\nThis takes as given: A. If one of these is wrong, tell me.`);
    expect(await answer(`**$80 or $99.** ${bold}`, a, b)).toBe(`**$80 or $99.** ${bold}\n\n${givenLines([a, b])}`);
    expect(givenLines([a, b]).split(MEDICAL)).toHaveLength(3);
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
