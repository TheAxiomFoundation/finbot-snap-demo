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
import { SNAP_QUESTION, STATE_QUESTION, type ChatTurn } from "./snap-household";
import { BILL, HELP, PLACE_TO_STAY } from "./copy";
import { mentionsAid } from "./snap-allowance";
import { readyAnswer, readyHistory, settle, WITHOUT_AGES } from "./snap-questions";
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
const OWN_BILL = BILL.question;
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

const people = (...ages: number[]) => ({ program: CO, facts: { household_size: ages.length }, members: ages.map((member_age) => ({ facts: { member_age } })) });
const reply = (args: object, form: typeof BILL, text: string): ChatTurn[] => [
  { role: "assistant", text: form.question, calls: [{ args, result: { kind: "fact_missing", error: form.question } }] }, { role: "user", text },
];

describe("Colorado's two questions", () => {
  // All three tables from the reading, including duplicates, followed by the conversations.
  const free = [
    "No", "Nope", "Nah", "Neither", "I don't",
    "Not separately", "No bills", "No separate bills", "I don't pay for either", "Both are included",
    "All utilities are included", "Heating and cooling are in my rent", "My landlord handles both heating and cooling", "Heat and air are included", "Heat/AC included",
    "I don't pay for heating or cooling",
    "Heat is in my rent", "I never pay for heat", "No heat bill", "My landlord pays the heating bill", "The heat comes with the apartment",
    "I have no AC", "Cooling is in my rent", "AC is included",
    "Yes", "I do", "I pay for both", "I pay for the AC", "I pay my own heat",
    "Only cooling", "I pay extra for AC", "I pay for heat but not AC", "Heat is in my rent but I pay for cooling", "No, but I pay for the AC",
    "I don't know", "Not sure", "Maybe", "I have to ask my landlord", "No idea",
    "My prescriptions are covered", "No, nobody is disabled", "I pay the electric bill",
    "My rent includes heat and AC costs extra", "I pay gas for heat and AC is included", "I pay for heat and my cooling is included", "Heating and cooling are included in a separate utility bill",
    "$0", "No, I pay $0", "I pay gas for cooking only", "I pay Xcel for lights", "Just my $50 phone bill",
    "None, I pay $80 for cable",
    "I pay for neither", "We pay neither", "I pay heat in winter", "I pay for AC in summer", "I only pay rent",
    "I pay for heating and have no AC",
    "Heat included but AC is extra", "Heat is in my rent and AC is on me",
    "Yes", "Yep", "Yeah", "They did", "They paid $100",
    "$21", "$20.01", "$100 total", "About $400", "LEAP gave us $100",
    "I got $100 in Energy EBT", "At least $21",
    "No", "Nope", "They didn't", "It didn't", "I did not",
    "No, never", "I never got LEAP", "LEAP turned me down", "No Energy EBT", "Only $15",
    "Just $19", "It was $20", "LEAP paid $20", "It was under $20", "No, I only get food stamps",
    "I didn't get any help",
    "I don't know", "Not sure", "I have to check", "I can't remember", "No idea",
    "Maybe", "I have an EBT card", "My EBT was for food",
    "Over $20", "Yes, more than $20", "It was a little more than $20", "A lot more than $20", "$10 a month all year",
    "I got $15 twice", "Two payments of $15",
    "They paid nothing", "They paid zero", "I got nothing", "I got denied", "I got 15",
    "No, I applied for LEAP", "No, my bill was $100", "No, I got $75 in food stamps", "They paid $100 two years ago", "I got LEAP two years ago",
    "I applied for LEAP", "Maybe $50", "I'm not sure, maybe $100", "Less than $25",
    "I was denied", "Never", "Not a penny",
    "$930", "I make $930", "I earn $930 a month", "About $930 before taxes", "Around $930 gross",
    "My paycheck is $930", "I get paid $930", "Not much, about $430 a month", "I get $930, no business", "$930, no other pay",
    "I'm paid $930 before taxes", "Closer to $930 gross", "$930, that's it", "I make $930. No other income", "$930 at work. None from my business.",
    "I work 20 hours", "I work part-time", "I don't know my earnings", "I don't know what I'll earn", "Not sure, $930 maybe",
    "About $930 a month take home", "That's $930 after tax", "About $930 if I get enough hours",
    "I don't work", "We have no income", "No income", "I have no earnings", "I earn nothing",
    "No", "No, I don't know what I'll earn", "No, I don't know what I'll make",
    "No. About $930 a month.", "No, about $930 a month", "No, I make $930", "No heating or cooling. $930", "$930, I don't pay for heat or AC",
    "Both are included. I make $930",
    "Yes, and about $930 a month", "Yes. $930", "I pay $50 for heat. I earn $930.", "I pay heating but have no AC. I make $930.",
    "Heat is included. I make $930", "Yes, heat's included. $930",
    "My pay is $930. I have no AC.",
    "I make $930. No, I don't run a business", "I get $930. No, it doesn't vary.", "I make $930. No, I don't own a farm", "$930 from work. No, I have no other income.", "None, I'm out of work",
    "None, the job ended",
    "I do about $930 a month", "I do earn $930", "I do make $930 a month", "I do deliveries for $930", "I do gig work for $930",
    "We do cleaning, around $930 a month",
    "$930, no", "About $930, yes", "Heat and AC included, $930 gross",
    "$930 a month. I don't know about utilities.",
    "I pay gas for heat and AC is included,", "I pay for heat and my cooling is included,", "Heating and cooling are included in a separate utility bill.", "I get $930. No, it doesn't vary", "Yes.",
    "Over $20,", "A lot more than $20,", "I only got $15 from LEAP,", "I applied for LEAP but haven't heard,", "I got LEAP three years ago.",
    "I got $100 for heating on my EBT card,", "My EBT card got $100 for heat,", "I got a $100 heating credit on EBT.", "Correction: AC is extra,", "Actually, I pay for the window unit,",
    "Sorry, I was wrong. I have to check", "Your son gets $180 a week.", "Your son gets $180 compared with $100 for you.", "For you, SNAP is 80 a month.", "Your son's SNAP is $180. Yours is $209.",
    "Food assistance is $80", "You: $80 per month.", "I pay heat in winter,", "I pay for neither,", "We pay neither,",
    "SNAP maximum allotment for household size.", "The deduction is $209 a year", "I never pay for heat,", "No,", "Nope,",
    "How many utilities?", "How many days?", "What's the proration factor?", "What's the asset limit?", "You'd get $100,",
    "You'd get $1,000", "You'd get $209", "Energy EBT,", "e-EBT,", "EEBT,",
    "E EBT,", "energy-ebt", "Energy E-EBT", "What's my standard allowance?", "What's my limited allowance?",
    "What if I pay only electricity?", "What's the utility allowance with LEAP?", "My rent includes heat and AC costs extra.", "I make $930. No, I don't run a business.", "I'm 70. I got LEAP.",
    "Yes, more than $20.", "I'm 70. I received $20 in Energy EBT. Heating and cooling are in my rent.", "I'm 70. They put $100 for heat on my EBT.", "I'm 40. I got LEAP.", "I'm 70. I never got LEAP.",
    "What about my daughter, who's 22? She got LEAP.", "No.", "Back to my case.", "Sorry, AC is extra.", "I'm 70. I got $100 from LEAP. Heating and cooling are in my rent. What's my heating allowance?",
    "I'm 80, get $1,000 a month and have $100 medical expenses. My son gets $600.", "What are my SNAP benefits and payroll tax?", "How many utilities do I pay for? And how much SNAP could my son get?", "I'm 70, get $1,000 and pay $100 in medical costs. What's my SNAP, what's the amount above $35, and what would my 40-year-old son get on $600?", "I pay for AC in summer.",
    "While you can't calculate my benefit, what's the maximum for one person and for five?",
    "I don't know.", "No.", "Yes.", BILL.yes + " But only sometimes.", HELP.no + ".", BILL.no.replace(",", ""),
  ];
  it.each([BILL, HELP])("keeps $question open after every free reply", (form) => {
    expect(free.length).toBeGreaterThanOrEqual(180);
    // These go on with somebody else, or back from there.
    const others = ["What about my daughter, who's 22? She got LEAP.", "Back to my case.", "How many utilities do I pay for? And how much SNAP could my son get?"];
    for (const text of free) {
      expect(readyAnswer(form, text), text).toBeUndefined();
      const { answers, pending } = readyHistory(reply(people(40), form, text));
      expect([answers.length, pending?.form], text).toEqual([0, others.includes(text) ? undefined : form]);
    }
    for (const sentence of [form.no, form.yes]) {
      expect(readyAnswer(form, sentence)).toBe(sentence);
      expect(readyAnswer(form, "  " + sentence.slice(0, -1).toUpperCase().replaceAll(" ", " \n  "))).toBe(sentence);
      expect(readyAnswer(form === BILL ? HELP : BILL, sentence)).toBeUndefined();
      expect(readyHistory([{ role: "user", text: sentence }]).answers.length).toBe(0);
    }
  });

  it("raises a question without deciding it, even for denials and EBT in either order", () => {
    for (const words of [
      "I applied for LEAP", "No LEAP", "L.E.A.P.", "LI-HEAP", "liheap", "No heating assistance", "help with my fuel bill",
      "Energy EBT", "e-EBT", "EEBT", "E EBT", "energy-ebt", "Energy E-EBT", "They put $100 for heat on my EBT.",
      "I got $100 for heating on my EBT card", "My EBT card got $100 for heat", "I got a $100 heating credit on EBT",
      "I only got $15 from LEAP", "I got LEAP three years ago", "I received $20 in Energy EBT",
    ]) expect(mentionsAid(words), words).toBe(true);
    for (const words of ["It's a leap year.", "I get food on EBT", "I pay for heat.", "I pay $40 for electricity", "SNAP benefits? I pay heating separately."]) expect(mentionsAid(words)).toBe(false);
    // Help with food, and a heating bill beside it.
    for (const words of [
      "Can you help me figure out food stamps in Colorado? I'm 34 with two kids, 8 and 5. $500 a week, rent $1,200, and I pay the heating bill.",
      "I need help buying food. Denver, me and two kids, 8 and 5. I make $500 a week, rent $1,200 plus gas and electric.",
      "Am I eligible for food assistance in Colorado? $500 a week, $1,200 rent, heating is extra.",
      "I applied for SNAP in Colorado. $500 a week, $1,200 rent, we pay Xcel ourselves.",
      "Colorado, two kids. I make $500 a week and get no child support. Rent $1,200, I pay gas heat.",
      "What would the SNAP program pay us? Colorado, $500 a week, $1,200 rent, utilities separate.",
      "Hi! Please help. Single mom in Colorado, $500 a week, rent $1,200, heat included.",
      "My rent in Colorado is $1,200 with heat and power included. Could I get some help with groceries?",
      "I got laid off and applied for unemployment, but now I make $500 a week again. Rent $1,200, we heat with gas.",
    ]) expect(mentionsAid(words), words).toBe(false);
  });

  it("binds only the displayed call, with exact size and ages including repeats and gaps", () => {
    const args = people(40, 5, 5);
    const chat = reply(args, BILL, BILL.no);
    chat[0].calls = [{ args: people(22), result: { outputs: [] } }, ...chat[0].calls!];
    const history = readyHistory(chat);
    const open = (call: ReturnType<typeof people>) => settle({ ...call, program: getProgram(CO)! }, history).ready[0]?.says;
    expect(open(people(5, 40, 5))).toBeUndefined();
    for (const call of [people(22), people(40, 5), people(40, 40, 5)]) expect(open(call)).toBe(BILL.question);
    // So is a call that leaves out an age, but not one without any.
    expect(open(people(40, 5, undefined as never))).toBeUndefined();
    expect(open({ ...args, members: [] })).toBe(BILL.question);
    expect(readyHistory(reply({ ...args, program: NY }, BILL, BILL.no)).answers.length).toBe(0);
  });

  it("asks again once a later call says something else, and never takes its word", () => {
    const args = people(40);
    const paid = { ...args, facts: { ...args.facts, household_incurred_or_anticipated_heating_or_cooling_costs_separate_from_rent_or_mortgage: true } };
    for (const text of ["Sorry, AC is extra.", "I checked, we do pay a heating bill of $60 in winter.", "My window unit costs $40."]) {
      const history = readyHistory([...reply(args, BILL, BILL.no), { role: "assistant", text: "$73", calls: [{ args, result: { outputs: [] } }] }, { role: "user", text }]);
      const ready = (call: typeof args) => settle({ ...call, program: getProgram(CO)! }, { ...history, raised: true }).ready.map(({ says }) => says);
      expect([ready(args), ready(paid)], text).toEqual([[], [BILL.question]]);
    }
  });

  it("preserves the reasons", () => expect([ENERGY_AID_QUESTION, WITH_ENERGY_AID, EXCESS_HEAT]).toEqual([QUESTION, YES, EXCESS]));
});

describe.skipIf(!engineAvailable())("results that turn on a heating allowance, on the compiled rules", () => {
  type Result = { kind?: string; error?: string; hint?: string; value?: unknown; taken_as_given?: Given; applied: { notes: string[]; added_allowances?: unknown[]; facts_applied?: Facts }; citations?: Array<{ id: string }>; outputs?: Array<{ name: string; value: unknown }>; extra_outputs_errors?: Array<{ name: string; error: string }> };
  const context = { toolCallId: "snap-allowance-test", messages: [] };
  const call = (program: string, facts: Facts, ...people: Facts[]) => ({
    program, period: SNAP_TEST_PERIOD, facts: { ...answers(program).facts, household_size: people.length, ...facts }, members: people.map((own) => ({ facts: own })),
  });
  const compute = async (args: ReturnType<typeof call> & { extra_outputs?: string[] }, tools = createTools()) => (await tools.compute.execute!(args, context)) as Result;
  const lookup = async (output: string, args: ReturnType<typeof call>, tools = createTools()) => (await tools.lookup_value.execute!({ ...args, output }, context)) as Result;
  const valueOf = (name: string, { outputs }: Result) => outputs?.find((one) => one.name === name)?.value;
  const benefit = (result: Result) => valueOf("snap_benefit", result);
  /** What the visitor reads after these calls if the assistant writes this. */
  const shown = async (calls: Array<{ toolName: string; args: object; result: object }>, text: string) => {
    const parts = [...calls.map((one) => ({ type: "tool-result", ...one })), { type: "step-finish", finishReason: "tool-calls" }, { type: "text-delta", textDelta: text }, { type: "step-finish", finishReason: "stop" }, { type: "finish" }];
    const stream = answerStream(SAID)({ tools: {}, stopStream() {} } as never) as unknown as TransformStream<object, { type: string; textDelta?: string }>;
    const reader = convertArrayToReadableStream<object>(parts).pipeThrough(stream).getReader();
    let all = "";
    for (let next = await reader.read(); !next.done; next = await reader.read()) if (next.value.type === "text-delta") all += next.value.textDelta;
    return all;
  };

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
  const aid = (more: Facts = {}, own: Facts = adult) => call(CO, { ...RENT_CO, [AID_CO]: true, ...more }, own);
  const answered = (text: string): ChatTurn[] => [...ASKED_CO, ...reply(aid(), BILL, text)];
  const ANSWERED_CO = answered(BILL.no);

  it.each([
    [CA, RENT, HEAT_CA, 92, 223], [CO, RENT_CO, HEAT_NY, 73, 251], [NY, RENT_NY, HEAT_NY, 47, 253],
  ] as Array<[string, Facts, string, number, number]>)("%s without assistance keeps the service call and answer", async (slug, rent, slot, no, yes) => {
    for (const pays of [false, true]) {
      const args = call(slug, { ...rent, ...(pays && { [slot]: true }) }, adult);
      const direct = await computeProgram({ ...args, program: getProgram(slug)! });
      const result = await compute(args, createTools(undefined, PLAIN_CO));
      expect(result.outputs).toEqual(direct.outputs);
      expect(result.applied.facts_applied).toEqual(direct.applied.facts_applied);
      expect(benefit(result)).toBe(pays ? yes : no);
    }
  }, 60_000);

  it("uses only the ready facts, including when the call omits or contradicts them", async () => {
    for (const [who, form] of [[adult, BILL], [old, HELP], [ill, HELP]] as const) {
      for (const value of [false, true]) {
        const args = aid({ [AID_CO]: value, [HEAT_NY]: true }, who);
        expect(await compute(args, createTools(undefined, PLAIN_CO))).toMatchObject({ kind: ASK, error: form.question, hint: expect.stringContaining(`Send the same as \`${form === HELP ? AID_CO : HEAT_NY}\``) });
        expect(await compute(call(CO, RENT_CO, who), createTools(undefined, ASKED_CO))).toMatchObject({ kind: ASK, error: form.question });
        const chat = [...PLAIN_CO, ...reply(args, form, value ? form.no : form.yes)];
        if (form === HELP && value) {
          expect(await compute(args, createTools(undefined, chat))).toMatchObject({ kind: ASK, error: BILL.question });
          chat.push(...reply(args, BILL, BILL.no));
        }
        // A call that names no age gives neither an amount nor a question, and the next one that does gives the amount: after the answer, and after something else.
        const leap = { ...RENT_CO, [AID_CO]: form === HELP && !value };
        for (const since of [chat, [...chat, { role: "assistant" as const, text: "$251", calls: [{ args: call(CO, leap, who), result: {} }] }, { role: "user" as const, text: "And in February?" }]]) for (const members of [undefined, [{ facts: {} }]]) {
          const tools = createTools(undefined, since), bare = await compute({ ...call(CO, leap, who), members } as ReturnType<typeof call>, tools);
          expect(bare).toMatchObject({ kind: "household_facts_missing", error: WITHOUT_AGES });
          expect(benefit(await compute(call(CO, leap, who), tools))).toBe(value ? 73 : 251);
        }
        // Without the rent and the income the call counts as it stands.
        expect(benefit(await compute(call(CO, {}, who), createTools(undefined, chat)))).toBe(298);
        for (const facts of [{ [HEAT_NY]: value, [AID_CO]: value }, {}] as Facts[]) {
          const sent = call(CO, { ...RENT_CO, ...facts }, who);
          const tools = createTools(undefined, chat);
          expect(benefit(await compute(sent, tools))).toBe(value ? 73 : 251);
          expect((await lookup("snap_benefit", sent, tools)).value).toBe(value ? 73 : 251);
        }
      }
    }
    expect(benefit(await compute(call(CO, {}, adult), createTools(undefined, ASKED_CO)))).toBe(298);
  }, 120_000);

  it("Colorado: a call without an age brings no amount for somebody older with LEAP, and the next one the right one", async () => {
    // By hand: $1,400 less $209 is $1,191. Rent and the heating allowance are more than half of that by enough for $150, and with $20 less for $159.
    const sent = (pension: number) => call(CO, { retirement_disability_payments: pension, household_shelter_costs_incurred: 700, [AID_CO]: true }, old);
    const start: ChatTurn[] = [{ role: "user", text: "I'm 70, alone in Pueblo, $1,400 pension, rent $700 with heat, I got LEAP, $300 in the bank, over 60. How much SNAP?" }];
    const clicked = [...start, ...reply(sent(1400), HELP, HELP.yes)];
    const typed: ChatTurn[] = [...clicked, { role: "assistant", text: "$150", calls: [{ args: sent(1400), result: {} }] }, { role: "user", text: "And with $1,380?" }];
    for (const [chat, pension, amount] of [[start, 1400, HELP.question], [clicked, 1400, 150], [typed, 1380, 159]] as const) {
      for (const members of [undefined, [{ facts: {} }]]) {
        const tools = createTools(undefined, chat);
        // However often the age is missing.
        for (const step of [1, 1, 3, 5]) expect(await tools.compute.execute!({ ...sent(pension), members }, { ...context, messages: Array(step) })).toMatchObject({ kind: "household_facts_missing", error: WITHOUT_AGES });
        const result = await compute(sent(pension), tools);
        expect(result.error ?? benefit(result)).toBe(amount);
      }
    }
  }, 60_000);

  it("Colorado: asks on energy costs before it refuses for medical costs, and refuses only where that still matters", async () => {
    const MEDICAL = "For verified medical costs of this size, of somebody who is 60 or over or disabled, Colorado has a standard medical deduction. I can't count it in the benefit yet, so I can't give you an amount. Your county SNAP office can.";
    // By hand: $1,010 less $209 and $15 is $786. With the heating allowance half of that is under the shelter costs by more than is left.
    const args = call(CO, { retirement_disability_payments: 1010, household_shelter_costs_incurred: 975, [AID_CO]: true, total_medical_expenses: 50 }, { ...old, member_age: 75 });
    expect(await compute(args, createTools(undefined, ASKED_CO))).toMatchObject({ kind: ASK, error: HELP.question });
    expect(benefit(await compute(args, createTools(undefined, [...ASKED_CO, ...reply(args, HELP, HELP.yes)])))).toBe(298);
    const none = [...ASKED_CO, ...reply(args, HELP, HELP.no)];
    expect(await compute(args, createTools(undefined, none))).toMatchObject({ kind: ASK, error: BILL.question });
    expect(await compute(args, createTools(undefined, [...none, ...reply(args, BILL, BILL.no)]))).toMatchObject({ kind: "member_cannot_get_snap", error: MEDICAL });
    // Somebody homeless with $400 has the whole $298 if they pay for a place to stay, so that question goes first. With $1,010 the costs matter either way.
    const homeless = (pension: number) => call(CO, { retirement_disability_payments: pension, all_household_members_experiencing_homelessness: true, total_medical_expenses: 50 }, { ...old, member_age: 66 });
    expect(await compute(homeless(400), createTools(undefined, PLAIN_CO))).toMatchObject({ kind: "fact_missing", error: PLACE_TO_STAY.question });
    expect(benefit(await compute(homeless(400), createTools(undefined, [...PLAIN_CO, ...reply(homeless(400), PLACE_TO_STAY, PLACE_TO_STAY.yes)])))).toBe(298);
    expect(await compute(homeless(1010), createTools(undefined, PLAIN_CO))).toMatchObject({ kind: "member_cannot_get_snap", error: MEDICAL });
  }, 60_000);

  it("keeps opposite answers for both households, in either direction", async () => {
    for (const form of [BILL, HELP]) {
      const who = (member_age: number) => aid({}, { ...(form === HELP ? old : adult), member_age });
      const [one, two] = form === HELP ? [who(70), who(80)] : [who(40), who(22)];
      const chat = [...ASKED_CO, ...reply(one, form, form.no)];
      if (form === HELP) chat.push(...reply(one, BILL, BILL.no));
      chat.push({ role: "assistant", text: "Done.", calls: [{ args: one, result: await compute(one, createTools(undefined, chat)) }] }, { role: "user", text: "And for the other one?" });
      expect(await compute(two, createTools(undefined, chat))).toMatchObject({ kind: ASK, error: form.question });
      chat.push(...reply(two, form, form.yes));
      // The calls after the answers say what was answered.
      const [none, paid] = [aid({ [AID_CO]: form === BILL }, one.members[0].facts), aid({ [HEAT_NY]: form === BILL }, two.members[0].facts)];
      for (const args of [none, paid, none, paid]) {
        const result = await compute(args, createTools(undefined, chat));
        expect(benefit(result)).toBe(args === none ? 73 : 251);
        chat.push({ role: "assistant", text: "Done.", calls: [{ args, result }] }, { role: "user", text: "Back to the other household." });
      }
    }
  }, 60_000);

  it("Colorado: tells no allowance that hangs on the answer, and no source of a figure that is left out", async () => {
    const [ALLOWANCE, NAME] = ["snap_standard_utility_allowance", "snap_excess_shelter_deduction"];
    const seen: Array<Record<string, unknown>> = [];
    const run = (facts: Facts, chat = ASKED_CO) => {
      const tools = createTools((event) => seen.push(event.provenance), chat);
      const args = call(CO, { household_shelter_costs_incurred: 300, ...facts }, adult);
      return Promise.all([compute({ ...args, extra_outputs: [ALLOWANCE, NAME, "snap_net_income"] }, tools), compute(args, tools), lookup("snap_benefit", args, tools), lookup("snap_net_income", args, tools)]);
    };
    const paid = await run({ [HEAT_NY]: true, [AID_CO]: true }, answered(BILL.yes));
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

  it("checks conditional allowances but leaves the table available", async () => {
    for (const slug of [CO, CA, NY]) {
      for (const kind of ["standard", "limited", "individual"]) {
        const name = `snap_${kind}_utility_allowance_state_option`;
        const conditional = getProgram(slug)!.outputs.find((o) => o.name === name)!.zero_unless?.length;
        const args = call(slug, {}, { member_age: 70 });
        const result = await lookup(name, args, createTools(undefined, ASKED_CO));
        if (conditional) expect(result).toMatchObject({ kind: "age_contradicts_answer" });
        else expect(result.value).toEqual(expect.any(Number));
        if (slug !== CO) continue;
        const costs = { household_pays_electricity_utility_cost: kind !== "standard", household_pays_water_utility_cost: kind === "limited" };
        const tools = createTools(undefined, ASKED_CO);
        expect(await lookup(name, aid(costs), tools)).toMatchObject({ kind: ASK, error: OWN_BILL });
        expect((await lookup("snap_maximum_allotment", aid(), tools)).value).toBe(298);
        const value = (await lookup(name, aid(costs), createTools(undefined, ANSWERED_CO))).value;
        expect(value === 0).toBe(kind === "standard");
      }
    }
  }, 120_000);

  it("asks for the bill and earnings in separate turns", async () => {
    const person = { ...adult, member_weekly_wages: 200 };
    const args = call(CO, { household_shelter_costs_incurred: 450, [AID_CO]: true }, person);
    expect(await compute(args, createTools(undefined, ASKED_CO))).toMatchObject({ kind: ASK, error: OWN_BILL });
    const after = (text: string) => createTools(undefined, [...ASKED_CO, ...reply(args, BILL, text)]);
    const earnings = await compute(args, after(BILL.no));
    expect(earnings.error).toMatch(/^How much does your household earn/);
    expect(earnings.error).not.toContain(OWN_BILL);
    const paid = { ...args, facts: { ...args.facts, snap_countable_earned_income: 930, [HEAT_NY]: true } };
    expect((await compute(paid, after("I make $930. No, I don't own a farm."))).error).toContain(OWN_BILL);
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
    const all = await shown([amount, question].map((result) => ({ toolName: "compute", args: { program: CA }, result })), "About $291 a month.");
    expect(all).toBe(QUESTION);
    expect(checkGrounding(all, [question], "")).toMatchObject({ stated: [20], invented: [], grounded: true });
  }, 60_000);
});
