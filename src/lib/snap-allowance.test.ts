import { convertArrayToReadableStream } from "ai/test";
import { describe, expect, it } from "vitest";

import { answers, engineAvailable, SNAP_TEST_PERIOD } from "../../scripts/snap-scenarios";
import { getProgram } from "./catalog";
import { checkGrounding } from "./grounding";
import { answerStream } from "./paused-answer";
import { computeProgram, type Facts } from "./request-builder";
import { ENERGY_AID } from "./snap-added-facts";
import { ENERGY_AID_QUESTION, EXCESS_HEAT, LEAP_QUESTION, OWN_BILL_QUESTION, WITH_ENERGY_AID } from "./snap-allowance";
import type { Given } from "./snap-given";
import { SNAP_QUESTION, STATE_QUESTION, type ChatTurn } from "./snap-household";
import { createTools } from "./tools";

const [CA, CO, NY] = ["us-ca-snap", "us-co-snap", "us-ny-snap"];
const QUESTION =
  "This month or in the 12 months before, did LIHEAP, or a similar program that helps low-income households with heating or cooling, pay more than $20 to you or on your behalf? Your county may have put it on your EBT card. A discount on electricity for light and appliances doesn't count.";
const YES = "With that help California counts its full utility allowance, even if heat is in your rent. I can't calculate that yet, so I can't give you an amount. Your county can.";
const EXCESS =
  "This calculation counts no heating allowance for a household that pays only for excess heating or cooling. In public housing the allowance counts, so no amount is given here. Your local SNAP office can tell you the amount.";
const FIGURE_ASKS = `I leave out the figures that rest on one more answer, such as the shelter deduction. The amount of CalFresh is the same either way. ${QUESTION}`;
const FIGURE_YES = "With that help California counts its full utility allowance, even if heat is in your rent. I can't calculate that yet, so I leave out the figures that rest on it, such as the shelter deduction. The amount of CalFresh is the same either way.";
const FIGURE_EXCESS =
  "This calculation counts no heating allowance for a household that pays only for excess heating or cooling. In public housing the allowance counts, so the figures that rest on it, such as the shelter deduction, are left out here. The amount of SNAP is the same either way.";
const OWN_BILL =
  "Do you pay, or expect to pay, for heating or cooling apart from your rent or mortgage? I ask because an energy assistance payment of more than $20 a year, such as LEAP, brings Colorado's heating allowance by itself only if somebody in your household is 60 or over or disabled.";
const LEAP = "In the last 12 months, did LEAP or a similar program pay more than $20 toward your household's heating or cooling?";
const FIGURE_OWN_BILL = `I leave out the figures that change with one more answer. The amount of SNAP is the same either way. ${OWN_BILL}`;
const NO_AID = "no help with heating or cooling costs of more than $20 from a program such as LIHEAP this month or in the 12 months before";
const HEAT_CA = "household_has_heating_and_cooling_costs_separate_from_rent_or_mortgage";
const AID_CO = "household_received_leap_or_e_ebt_payment_within_previous_12_months";
/** The name in Colorado and New York. */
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
  it("are these, word for word", () => expect([ENERGY_AID_QUESTION, WITH_ENERGY_AID, EXCESS_HEAT, OWN_BILL_QUESTION, LEAP_QUESTION]).toEqual([QUESTION, YES, EXCESS, OWN_BILL, LEAP]));
});

describe.skipIf(!engineAvailable())("results that turn on a heating allowance, on the compiled rules", () => {
  type Result = { kind?: string; error?: string; hint?: string; value?: unknown; taken_as_given?: Given; applied: { notes: string[]; added_allowances?: unknown[] }; citations?: Array<{ id: string }>; outputs?: Array<{ name: string; value: unknown }>; extra_outputs_errors?: Array<{ name: string; error: string }> };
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

  const RENT_CO = { other_gain_or_benefit_payments: 1009, household_shelter_costs_incurred: 450 };
  const ASKED_CO: ChatTurn[] = [{ role: "user", text: "SNAP? I have no savings and I'm not disabled. I got LEAP." }, { role: "assistant", text: `${SNAP_QUESTION} ${STATE_QUESTION}` }, { role: "user", text: "Colorado, nobody." }];
  const PLAIN_CO: ChatTurn[] = [{ role: "user", text: "SNAP? I have no savings and I'm not disabled." }, ...ASKED_CO.slice(1)];
  const answered = (reply: string): ChatTurn[] => [...ASKED_CO, { role: "assistant", text: OWN_BILL }, { role: "user", text: reply }];
  const ANSWERED_CO = answered("No.");

  /** The benefit without the help, and the benefit or the kind of what stands in its place with it. */
  const CASES_CO: Array<[string, Facts, Facts[], unknown[]]> = [
    ["nobody older or disabled, heat in the rent", RENT_CO, [adult], [73, ASK]],
    ["two people", { ...RENT_CO, other_gain_or_benefit_payments: 1500 }, [adult, adult], [158, ASK]],
    ["a phone bill", { ...RENT_CO, household_pays_telephone_service_cost: true }, [adult], [102, ASK]],
    ["70", RENT_CO, [old], [73, 251]],
    ["40 with a disability", RENT_CO, [ill], [73, 251]],
    ["70 and 40", { ...RENT_CO, other_gain_or_benefit_payments: 1500 }, [adult, old], [158, 278]],
    ["a bill of their own", { ...RENT_CO, [HEAT_NY]: true }, [adult], [251, 251]],
    ["the most either way", {}, [adult], [298, 298]],
  ];
  it.each(CASES_CO)("Colorado, %s: help with energy costs", async (_case, facts, people, wanted) => {
    const found = [await compute(call(CO, facts, ...people), createTools(undefined, PLAIN_CO)), await compute(call(CO, { ...facts, [AID_CO]: true }, ...people), createTools(undefined, ASKED_CO))];
    if (found[1].kind) expect(found[1].error).toBe(OWN_BILL);
    expect(found.map((result) => result.kind ?? benefit(result))).toEqual(wanted);
  }, 60_000);

  const aid = (more: Facts = {}, own: Facts = adult) => call(CO, { ...RENT_CO, [AID_CO]: true, ...more }, own);
  /** The ways in which a call can put what the visitor has said: the help stated, left out or denied, and a "no" to a bill or nothing on it. */
  const CALLS = ([{ [AID_CO]: true }, {}, { [AID_CO]: false }] as Facts[]).flatMap((help): Facts[] => [{ ...help, [HEAT_NY]: false }, help]).map((more) => call(CO, { ...RENT_CO, ...more }, adult));

  it("Colorado: calculates once the visitor has answered", async () => {
    const waiting = createTools(undefined, ASKED_CO);
    // Before the question a "no" to a bill isn't the visitor's. Within one answer it stands, whatever the next call says.
    for (const args of [aid({ [HEAT_NY]: false }), aid(), call(CO, RENT_CO, adult), aid({ [HEAT_NY]: true })]) expect(await compute(args, waiting)).toMatchObject({ kind: ASK, error: OWN_BILL });
    for (const output of ["snap_benefit", "snap_excess_shelter_deduction", "snap_standard_utility_allowance"]) expect(await lookup(output, aid(), createTools(undefined, ASKED_CO)), output).toMatchObject({ kind: ASK, error: OWN_BILL });
    for (const [args, amount] of [...CALLS.map((one) => [one, 73] as const), [aid({ [HEAT_NY]: true }), 251], [aid({}, ill), 251], [aid({ [HEAT_NY]: false }, ill), 251]] as const) {
      expect(benefit(await compute(args, createTools(undefined, ANSWERED_CO))), JSON.stringify(args)).toBe(amount);
      expect((await lookup("snap_benefit", args, createTools(undefined, ANSWERED_CO))).value).toBe(amount);
    }
    // Without a chat the call's own word counts.
    expect((await compute(aid())).error).toBe(OWN_BILL);
    expect(benefit(await compute(aid({ [HEAT_NY]: false })))).toBe(73);
  }, 60_000);

  it("Colorado: only the visitor's own no settles the bill, however a call puts it", async () => {
    const AGAIN = `Axiom can't give an amount without this: ${OWN_BILL} If you don't know, your State's SNAP office can work it out.`;
    for (const reply of ["I don't know.", "I don\u2019t know", "Not sure.", "No idea.", "I have to ask my landlord.", "What about Medicaid?", "How much would it be if I earned $200 more?", "Heat isn't included in my rent.", "Yes, but I don't know how much."]) {
      for (const args of CALLS) expect(await compute(args, createTools(undefined, answered(reply))), `${reply} ${JSON.stringify(args.facts)}`).toMatchObject({ kind: ASK, error: AGAIN });
    }
    for (const reply of ["No", "nope, all in the rent", "No, nobody.", "Heat is in my rent.", "We don\u2019t pay for that separately, the bills go to the owner.", "It's included.", "The landlord pays that.", "Just rent and a phone.", "I never pay for heat."]) {
      expect(benefit(await compute(CALLS[0], createTools(undefined, answered(reply)))), reply).toBe(73);
    }
    const { hint } = await compute(aid(), createTools(undefined, ASKED_CO));
    expect(hint).toContain(`with ${AID_CO} as the user said it`);
    expect(hint).not.toContain(`leave ${AID_CO} out`);
  }, 120_000);

  it("Colorado: a no to both heating and cooling counts unasked, and a part of it doesn't", async () => {
    const told = (text: string) => createTools(undefined, [{ role: "user", text: `SNAP in Colorado? I have no savings and nobody is disabled. ${text}` }]);
    for (const text of ["I got LEAP. Heating and cooling are in my rent.", "I got LEAP and all heating and cooling are included in rent, how much would I get?", "I got LEAP. All utilities are included.", "LEAP paid, but I don't pay for heating or cooling."]) {
      for (const args of CALLS) expect(benefit(await compute(args, told(text))), text).toBe(73);
    }
    for (const text of ["I got LEAP. Heat is in my rent.", "I got LEAP. Heating and cooling aren't included in my rent.", "I got LEAP. I'm not sure whether heating and cooling are included.", "I got LEAP. Utilities are $90."]) {
      expect(await compute(aid({ [HEAT_NY]: false }), told(text)), text).toMatchObject({ kind: ASK, error: OWN_BILL });
    }
  }, 120_000);

  it("Colorado: asks where the visitor has spoken of the help and the call leaves it out", async () => {
    const told = (text: string) => createTools(undefined, [{ role: "user", text: `SNAP in Colorado? I have no savings. ${text}` }]);
    for (const text of ["Nobody is disabled. I got LEAP.", "nobody is disabled, and leap paid some of it", "Nobody is disabled. I get energy assistance.", "Nobody is disabled. LIHEAP helped me."]) {
      expect(await compute(call(CO, RENT_CO, adult), told(text)), text).toMatchObject({ kind: ASK, error: OWN_BILL });
      // For somebody older the help decides by itself.
      for (const more of [{}, { [HEAT_NY]: false }] as Facts[]) expect(await compute(call(CO, { ...RENT_CO, ...more }, old), told(text)), text).toMatchObject({ kind: ASK, error: LEAP });
    }
    for (const [help, amount] of [[true, 251], [false, 73]] as const) expect(benefit(await compute(call(CO, { ...RENT_CO, [AID_CO]: help }, old), told("I'm 70 and disabled. I got LEAP.")))).toBe(amount);
    for (const [args, amount] of [[call(CO, RENT_CO, adult), 73], [call(CO, RENT_CO, old), 73], [call(CO, { ...RENT_CO, [HEAT_NY]: true }, old), 251]] as const) expect(benefit(await compute(args, told("Nobody else is disabled. It was a leap year.")))).toBe(amount);
  }, 60_000);

  it("Colorado: tells no allowance that hangs on the answer, and no source of a figure that is left out", async () => {
    const [ALLOWANCE, NAME] = ["snap_standard_utility_allowance", "snap_excess_shelter_deduction"];
    const seen: Array<Record<string, unknown>> = [];
    const run = (facts: Facts, chat = ASKED_CO) => {
      const tools = createTools((event) => seen.push(event.provenance), chat);
      const args = call(CO, { household_shelter_costs_incurred: 300, ...facts }, adult);
      return Promise.all([compute({ ...args, extra_outputs: [ALLOWANCE, NAME, "snap_net_income"] }, tools), compute(args, tools), lookup("snap_benefit", args, tools), lookup("snap_net_income", args, tools)]);
    };
    const paid = await run({ [HEAT_NY]: true, [AID_CO]: true });
    const amount = valueOf(ALLOWANCE, paid[0]) as number;
    expect(amount).toBeGreaterThan(300);
    for (const result of paid) expect(result.applied.added_allowances).toEqual([expect.objectContaining({ added: [{ rule: ALLOWANCE, amount }] })]);
    const sources = ({ citations }: Result) => (citations ?? []).map(({ id }) => id);
    // The four calls run at once, so their sources come in any order.
    expect(seen.some((provenance) => [ALLOWANCE, NAME].every((name) => name in provenance))).toBe(true);
    seen.length = 0;
    for (const facts of [{ [AID_CO]: true }, { [AID_CO]: true, [HEAT_NY]: false }] as Facts[]) {
      const open = await run(facts);
      expect([benefit(open[0]), benefit(open[1]), open[2].value, open[3].value]).toEqual([298, 298, 298, 0]);
      for (const result of open) {
        expect(result.applied.added_allowances).toBeUndefined();
        expect(JSON.stringify(result)).not.toMatch(new RegExp(`\\b${amount}\\b`));
        expect(result.applied.notes.join(" ")).not.toContain("the rules added");
      }
      expect(open[0].extra_outputs_errors!.map(({ name }) => name).sort()).toEqual([NAME, ALLOWANCE].sort());
      expect(sources(open[0]).length).toBeLessThan(sources(paid[0]).length);
    }
    for (const provenance of seen) for (const name of [ALLOWANCE, NAME]) expect(Object.keys(provenance)).not.toContain(name);
    // With the answer there's nothing to leave out.
    expect(valueOf(ALLOWANCE, (await run({ [AID_CO]: true }, ANSWERED_CO))[0])).toBe(0);
  }, 60_000);

  it("leaves out a figure that differs behind a benefit that doesn't, and only that one", async () => {
    const figure = "snap_excess_shelter_deduction";
    const households: Array<[string, Facts, Facts, string, ChatTurn[]?]> = [
      [CA, { household_shelter_costs_incurred: 300 }, old, FIGURE_ASKS], [CA, { household_shelter_costs_incurred: 300 }, old, `${FIGURE_ASKS} If you don't know, your State's SNAP office can work it out.`, ASKED],
      [CA, { household_shelter_costs_incurred: 300, [ENERGY_AID]: true }, old, FIGURE_YES], [NY, { household_shelter_costs_incurred: 300, [EXCESS_NY]: true }, adult, FIGURE_EXCESS],
      [CO, { household_shelter_costs_incurred: 300, [AID_CO]: true }, adult, FIGURE_OWN_BILL, ASKED_CO],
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
