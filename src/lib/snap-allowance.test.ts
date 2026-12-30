import { convertArrayToReadableStream } from "ai/test";
import { describe, expect, it } from "vitest";

import { answers, engineAvailable, SNAP_TEST_PERIOD } from "../../scripts/snap-scenarios";
import { getProgram } from "./catalog";
import { checkGrounding } from "./grounding";
import { answerStream } from "./paused-answer";
import { computeProgram, type Facts } from "./request-builder";
import { ENERGY_AID } from "./snap-added-facts";
import { ENERGY_AID_QUESTION, EXCESS_HEAT, WITH_ENERGY_AID } from "./snap-allowance";
import type { Given } from "./snap-given";
import type { ChatTurn } from "./snap-household";
import { createTools } from "./tools";

const [CA, NY] = ["us-ca-snap", "us-ny-snap"];
const QUESTION =
  "This month or in the 12 months before, did LIHEAP, or a similar program that helps low-income households with heating or cooling, pay more than $20 to you or on your behalf? Your county may have put it on your EBT card. A discount on electricity for light and appliances doesn't count.";
const YES = "With that help California counts its full utility allowance, even if heat is in your rent. I can't calculate that yet, so I can't give you an amount. Your county can.";
const EXCESS =
  "This calculation counts no heating allowance for a household that pays only for excess heating or cooling. In public housing the allowance counts, so no amount is given here. Your local SNAP office can tell you the amount.";
const FIGURE_ASKS = `I leave out the figures that rest on one more answer, such as the shelter deduction. The amount of CalFresh is the same either way. ${QUESTION}`;
const FIGURE_YES = "With that help California counts its full utility allowance, even if heat is in your rent. I can't calculate that yet, so I leave out the figures that rest on it, such as the shelter deduction. The amount of CalFresh is the same either way.";
const FIGURE_EXCESS =
  "This calculation counts no heating allowance for a household that pays only for excess heating or cooling. In public housing the allowance counts, so the figures that rest on it, such as the shelter deduction, are left out here. The amount of SNAP is the same either way.";
const NO_AID = "no help with heating or cooling costs of more than $20 from a program such as LIHEAP this month or in the 12 months before";
const HEAT_CA = "household_has_heating_and_cooling_costs_separate_from_rent_or_mortgage";
const HEAT_NY = "household_incurred_or_anticipated_heating_or_cooling_costs_separate_from_rent_or_mortgage";
const EXCESS_NY = "household_in_central_meter_housing_charged_only_for_excess_heating_or_cooling";

const old = { member_age: 70, snap_member_is_elderly_or_disabled: true };
const ill = { member_age: 40, snap_member_is_elderly_or_disabled: true };
const adult = { member_age: 40 };
const RENT = { snap_total_monthly_unearned_income: 1200, household_shelter_costs_incurred: 800 };
const RENT_NY = { snap_total_monthly_unearned_income: 1100, household_shelter_costs_incurred: 500 };
const SAID: ChatTurn[] = [{ role: "user", text: "CalFresh? I'm older than 60 and have no savings." }];
const ASKED: ChatTurn[] = [...SAID, { role: "assistant", text: QUESTION }, { role: "user", text: "No." }];

describe("the sentences on heating allowances", () => {
  it("are these, word for word", () => expect([ENERGY_AID_QUESTION, WITH_ENERGY_AID, EXCESS_HEAT]).toEqual([QUESTION, YES, EXCESS]));
});

describe.skipIf(!engineAvailable())("results that turn on a heating allowance, on the compiled rules", () => {
  type Result = { kind?: string; error?: string; value?: unknown; taken_as_given?: Given; outputs?: Array<{ name: string; value: unknown }>; extra_outputs_errors?: Array<{ name: string; error: string }> };
  const context = { toolCallId: "snap-allowance-test", messages: [] };
  const call = (program: string, facts: Facts, ...people: Facts[]) => ({
    program, period: SNAP_TEST_PERIOD, facts: { ...answers(program).facts, household_size: people.length, ...facts }, members: people.map((own) => ({ facts: own })),
  });
  const compute = async (args: ReturnType<typeof call> & { extra_outputs?: string[] }, tools = createTools()) => (await tools.compute.execute!(args, context)) as Result;
  const lookup = async (output: string, args: ReturnType<typeof call>, tools = createTools()) => (await tools.lookup_value.execute!({ ...args, output }, context)) as Result;
  const valueOf = (name: string, { outputs }: Result) => outputs?.find((one) => one.name === name)?.value;
  const benefit = (result: Result) => valueOf("snap_benefit", result);

  /** The benefit, or the kind of what stands in its place: without a word on energy assistance, with a yes and with a no. */
  const [ASK, HELD] = ["energy_aid_missing", "member_cannot_get_snap"];
  const CASES: Array<[string, Facts, Facts[], unknown[]]> = [
    ["70, heat in the rent", RENT, [old], [ASK, HELD, 92]],
    ["40 with a disability", RENT, [ill], [ASK, HELD, 92]],
    ["70 and 40", RENT, [old, adult], [ASK, HELD, 340]],
    ["heat paid separately", { ...RENT, [HEAT_CA]: true }, [old], [291, 291, 291]],
    ["nobody older or disabled", RENT, [adult], [92, 92, 92]],
    ["the most either way", {}, [old], [298, 298, 298]],
    ["the most either way, with no separate heat said of the person too", { [HEAT_CA]: false }, [{ ...old, [HEAT_CA]: false }], [298, 298, 298]],
    ["the homeless deduction", { ...RENT, snap_claimed_homeless_shelter_deduction: 198 }, [old], [60, 60, 60]],
    ["$0 either way", { ...RENT, snap_total_monthly_unearned_income: 9000 }, [old, adult], [0, 0, 0]],
  ];
  it.each(CASES)("California, %s", async (_case, facts, people, wanted) => {
    const found: unknown[] = [];
    for (const aid of [{}, { [ENERGY_AID]: true }, { [ENERGY_AID]: false }] as Facts[]) {
      const result = await compute(call(CA, { ...facts, ...aid }, ...people));
      if (result.kind) expect(result.error).toBe(result.kind === ASK ? QUESTION : YES);
      found.push(result.kind ?? benefit(result));
    }
    expect(found).toEqual(wanted);
  }, 60_000);

  it("California: a no gives the rules' amount, names it as given, and keeps the sentence on energy assistance", async () => {
    const args = call(CA, { ...RENT, [ENERGY_AID]: false }, old);
    const result = await compute(args);
    expect(result.outputs).toEqual((await computeProgram({ ...args, program: getProgram(CA)! })).outputs);
    expect(result.taken_as_given?.not_asked).toContain(NO_AID);
    expect(result.taken_as_given?.sentences?.join(" ")).toContain("ask your county about energy assistance");
    for (const [facts, person] of [[{ ...RENT, [ENERGY_AID]: false }, adult], [{ ...RENT, [HEAT_CA]: true, [ENERGY_AID]: false }, old], [{ ...RENT, snap_claimed_homeless_shelter_deduction: 198, [ENERGY_AID]: false }, old], [{ [ENERGY_AID]: false }, old]] as Facts[][]) {
      expect((await compute(call(CA, facts, person))).taken_as_given?.not_asked).not.toContain("LIHEAP");
    }
  }, 60_000);

  it("New York: excess heat takes away what the allowance would change, and nothing else", async () => {
    const excess = call(NY, { ...RENT_NY, [EXCESS_NY]: true }, adult);
    expect(await compute(excess)).toMatchObject({ kind: HELD, error: EXCESS });
    for (const output of ["snap_benefit", "snap_excess_shelter_deduction"]) expect(await lookup(output, excess), output).toMatchObject({ kind: HELD, error: EXCESS });
    expect((await lookup("snap_eligible", excess)).value).toBe("holds");
    expect(benefit(await compute(call(NY, RENT_NY, adult)))).toBe(47);
    expect(benefit(await compute(call(NY, { ...RENT_NY, [HEAT_NY]: true }, adult)))).toBe(253);
    expect(benefit(await compute(call(NY, { ...RENT_NY, [EXCESS_NY]: false }, adult)))).toBe(47);
    // The most for one person either way.
    expect(benefit(await compute(call(NY, { [EXCESS_NY]: true }, adult)))).toBe(298);
  }, 60_000);

  it("leaves out a figure that differs behind a benefit that doesn't, and only that one", async () => {
    const figure = "snap_excess_shelter_deduction";
    const households: Array<[string, Facts, Facts, string, ChatTurn[]?]> = [
      [CA, { household_shelter_costs_incurred: 300 }, old, FIGURE_ASKS], [CA, { household_shelter_costs_incurred: 300 }, old, `${FIGURE_ASKS} If you don't know, your State's SNAP office can work it out.`, ASKED],
      [CA, { household_shelter_costs_incurred: 300, [ENERGY_AID]: true }, old, FIGURE_YES], [NY, { household_shelter_costs_incurred: 300, [EXCESS_NY]: true }, adult, FIGURE_EXCESS],
    ];
    for (const [program, facts, person, sentence, chat = SAID] of households) {
      const tools = createTools(undefined, chat);
      const args = call(program, facts, person);
      const result = await compute({ ...args, extra_outputs: [figure, "snap_net_income"] }, tools);
      expect([benefit(result), valueOf(figure, result), valueOf("snap_net_income", result)]).toEqual([298, undefined, 0]);
      expect(result.extra_outputs_errors).toEqual([expect.objectContaining({ name: figure, error: sentence })]);
      const looked = await lookup(figure, args, tools);
      expect([looked.error, looked.kind]).toEqual([sentence, undefined]);
      // The benefit goes on.
      expect(benefit(await compute(args, tools))).toBe(298);
    }
  }, 60_000);

  it("in a chat the question stays until the visitor has answered, and a yes holds for the rest of the answer", async () => {
    const [plain, yes, no] = ([{}, { [ENERGY_AID]: true }, { [ENERGY_AID]: false }] as Facts[]).map((aid) => call(CA, { ...RENT, ...aid }, old));
    const waiting = createTools(undefined, SAID);
    for (const args of [plain, no, yes]) expect(await compute(args, waiting)).toMatchObject({ kind: ASK, error: QUESTION });
    expect(await lookup("snap_net_income", no, waiting)).toMatchObject({ kind: ASK });
    expect((await lookup("snap_maximum_allotment", no, waiting)).value).toBe(298);
    const barred = createTools(undefined, ASKED);
    for (const args of [yes, plain, no]) expect(await compute(args, barred)).toMatchObject({ kind: HELD, error: YES });
  }, 60_000);

  it("in a chat a no counts once the app has asked, or the visitor has spoken of such help", async () => {
    const no = call(CA, { ...RENT, [ENERGY_AID]: false }, old);
    const words = (text: string): ChatTurn[] => [{ role: "user", text: `I'm older than 60 and have no savings. ${text}` }];
    for (const chat of [ASKED, words("I never got LIHEAP."), words("No energy assistance."), words("I don't get HEAP."), words("I get no utility assistance."), words("No low-income energy program has ever paid my bills."), words("None of those heating programs pays for me.")]) {
      expect(benefit(await compute(no, createTools(undefined, chat))), chat.at(-1)!.text).toBe(92);
    }
    for (const chat of [SAID, words("Heat is in the rent."), words("My son helped to pay for the gas."), words("Nobody helps with my heating bills."), words("My utility payments are in the rent."), words("I need help with my food bills."), words("Can you help? I pay for utilities."), words("I've got a heap of bills."), words("I pay $800 rent and get $1,200."), [...words("OK?"), { role: "assistant" as const, text: "Heating assistance may help." }]]) {
      expect((await compute(no, createTools(undefined, chat))).kind, chat.at(-1)!.text).toBe(ASK);
    }
  }, 60_000);

  it("in a chat the line under an amount names a no only if it's the visitor's", async () => {
    const no = call(CA, { [ENERGY_AID]: false, snap_total_monthly_unearned_income: 3300 }, old, old);
    for (const [chat, named] of [[SAID, false], [ASKED, true], [undefined, true]] as const) {
      for (const result of [await compute(no, createTools(undefined, chat)), await lookup("snap_benefit", no, createTools(undefined, chat))]) {
        // The least that two people get, with and without the allowance.
        expect(result.value ?? benefit(result)).toBe(24);
        expect(result.taken_as_given!.not_asked!.includes(NO_AID)).toBe(named);
      }
    }
  }, 60_000);

  it("the question stands alone in the answer, also after an amount", async () => {
    const amount = await compute(call(CA, { ...RENT, [HEAT_CA]: true }, old));
    const question = await compute(call(CA, RENT, old));
    const parts = [
      ...[amount, question].map((result) => ({ type: "tool-result", toolName: "compute", args: { program: CA }, result })),
      { type: "step-finish", finishReason: "tool-calls" }, { type: "text-delta", textDelta: "About $291 a month." }, { type: "step-finish", finishReason: "stop" }, { type: "finish" },
    ];
    const stream = answerStream(SAID)({ tools: {}, stopStream() {} } as never) as unknown as TransformStream<object, { type: string; textDelta?: string }>;
    const reader = convertArrayToReadableStream<object>(parts).pipeThrough(stream).getReader();
    let all = "";
    for (let next = await reader.read(); !next.done; next = await reader.read()) if (next.value.type === "text-delta") all += next.value.textDelta;
    expect(all).toBe(QUESTION);
    expect(checkGrounding(all, [question], "")).toMatchObject({ stated: [20], invented: [], grounded: true });
  }, 60_000);
});
