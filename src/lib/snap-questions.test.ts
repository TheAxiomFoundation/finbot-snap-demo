import { convertArrayToReadableStream } from "ai/test";
import { describe, expect, it } from "vitest";

import { answers, engineAvailable, SNAP_TEST_PERIOD } from "../../scripts/snap-scenarios";
import { getProgram } from "./catalog";
import { BILL, CHOOSE, HELP, PLACE_TO_STAY, readyAnswers, readyQuestion, type ReadyQuestion } from "./copy";
import { answerStream } from "./paused-answer";
import type { Facts } from "./request-builder";
import type { Given } from "./snap-given";
import { SNAP_QUESTION, STATE_QUESTION, type ChatTurn } from "./snap-household";
import { homeLabel } from "./snap-members";
import { readyAnswer, readyHistory, settle, type ReadyHistory } from "./snap-questions";
import { createTools } from "./tools";

const [CA, CO, NY] = ["us-ca-snap", "us-co-snap", "us-ny-snap"];
const ASKED: ChatTurn[] = [{ role: "user", text: "SNAP? I have no savings and I'm not disabled." }, { role: "assistant", text: `${SNAP_QUESTION} ${STATE_QUESTION}` }, { role: "user", text: "No." }];
const PLACE = "Does your household pay anything for a place to stay in the month, or expect to? A motel, a shelter's fee or a share of somebody's rent counts.";
const [HOMELESS, FREE, COSTS, RENT] = ["all_household_members_experiencing_homelessness", "homeless_household_free_shelter_all_month", "homeless_household_has_shelter_costs", "household_shelter_costs_incurred"];
const HEATING = "household_incurred_or_anticipated_heating_or_cooling_costs_separate_from_rent_or_mortgage";
const [LEAP, PHONE] = ["household_received_leap_or_e_ebt_payment_within_previous_12_months", "household_pays_telephone_service_cost"];
const [FLAG, DATE, DAY] = ["initial_application_month", "application_date", "application_for_initial_month_benefits_day_of_month"];
const people = (program: string, facts: Facts, ...own: Facts[]) => ({ program, period: SNAP_TEST_PERIOD, facts: { ...answers(program).facts, household_size: own.length, ...facts }, members: own.map((one) => ({ facts: one })) });
/** The app's question on this call, and the visitor's reply. */
const reply = (args: ReturnType<typeof people>, form: ReadyQuestion, text: string): ChatTurn[] => [
  { role: "assistant", text: `${homeLabel(args)} — ${form.question}`, calls: [{ args, result: { kind: "fact_missing", error: form.question } }] }, { role: "user", text },
];

const said = ({ answers }: ReadyHistory) => answers.map(({ form, answer }) => [form, answer]);

describe("questions with ready answers", () => {
  it("are three, each with whole sentences that no other one has", () => {
    expect(PLACE_TO_STAY.question).toBe(PLACE);
    expect(readyAnswers(PLACE_TO_STAY)).toEqual(["Yes, we pay something for a place to stay in the month, or expect to.", "No, we don't pay or expect to pay for a place to stay in the month."]);
    expect(readyAnswers(BILL)).toEqual(["Yes, we pay or expect to pay for heating or cooling separately.", "No, we don't pay or expect to pay for heating or cooling separately."]);
    const all = [HELP, BILL, PLACE_TO_STAY];
    for (const form of all) {
      expect(readyQuestion(`Colorado, 1 person, age 40 — Axiom can't give an amount without this: ${form.question} If you don't know, ask.`)).toBe(form);
      for (const sentence of readyAnswers(form)) for (const other of all) expect(readyAnswer(other, sentence)).toBe(other === form ? sentence : undefined);
    }
    expect(readyQuestion("Here is your amount.")).toBeUndefined();
  });

  it.each([PLACE_TO_STAY, BILL])("$question stays open after every other reply", (form) => {
    const args = people(CO, {}, { member_age: 40 });
    const free = [
      "Yes.", "No.", "Yes", "no", "I don't know.", "We pay nothing.", "We pay $300 for a motel.", "I sleep in my car.", "My sister lets us stay for free.", "Someone else pays for us.", "I also get TANF.", "That was before income taxes.", "Sometimes.", "We expect to pay.", "Nothing, but my brother pays.",
      "This month.", "I apply on the 16th.", "February.", "Both.", "I already applied.", "No, we don't pay for a place to stay", "Yes, we pay for heating",
      ...readyAnswers(form).flatMap((sentence) => [`${sentence} But not always.`, `I think ${sentence}`, sentence.replace("we pay", "we do pay").replace("don't", "do not")]),
    ].filter((text) => readyAnswer(form, text) === undefined);
    expect(free.length).toBeGreaterThanOrEqual(25);
    for (const text of free) {
      const history = readyHistory(reply(args, form, text));
      expect([history.answers.length, history.pending?.form], text).toEqual([0, form]);
    }
    for (const sentence of readyAnswers(form)) for (const text of [sentence, sentence.slice(0, -1).toUpperCase(), ` ${sentence.replaceAll(" ", "  ")}\n`, sentence.replaceAll("'", "\u2019")]) {
      const history = readyHistory(reply(args, form, text));
      expect(said(history), text).toEqual([[form, sentence]]);
      expect(history.pending).toBeUndefined();
    }
  });

  it("counts how often the question stands in the chat, and keeps it until an answer or somebody else", () => {
    const args = people(CO, { [HOMELESS]: true }, { member_age: 40 });
    const chat: ChatTurn[] = reply(args, PLACE_TO_STAY, "How do I apply?");
    expect(readyHistory(chat).pending).toMatchObject({ form: PLACE_TO_STAY, call: args, shown: 1, text: `Colorado, 1 person, age 40 \u2014 ${CHOOSE} ${PLACE}` });
    const twice: ChatTurn[] = [...chat, { role: "assistant", text: `At your county.\n\n${readyHistory(chat).pending!.text}` }, { role: "user", text: "Thanks." }];
    expect(readyHistory(twice).pending).toMatchObject({ call: args, shown: 2 });
    const later: ChatTurn[] = [...twice, { role: "assistant", text: "You're welcome." }, { role: "user", text: "And?" }];
    expect(readyHistory(later).pending).toMatchObject({ call: args, shown: 2 });
    expect(said(readyHistory([...later, { role: "user", text: PLACE_TO_STAY.yes }]))).toEqual([[PLACE_TO_STAY, PLACE_TO_STAY.yes]]);
    for (const text of ["Now for my friend.", "A different household.", "And my sister? She's 40 too.", "My brother is also homeless."]) expect(readyHistory([...later, { role: "user", text }]).pending, text).toBeUndefined();
    for (const text of ["My sister lets us stay for free.", "I live with my friend and my son.", "I pay for my mother."]) expect(readyHistory([...later, { role: "user", text }]).pending, text).toBeDefined();
  });

  it("gives way to a later call that says something else, and to another home", () => {
    const own = { member_age: 40 }, call = (more: Facts) => people(CO, more, own);
    const history = (first: Facts, form: ReadyQuestion, answer: string, ...later: Facts[]) => readyHistory([...reply(call(first), form, answer), ...later.flatMap((more): ChatTurn[] => [{ role: "assistant", text: "$210", calls: [{ args: call(more), result: {} }] }, { role: "user", text: "And then?" }])]);
    const asks = (more: Facts, past: ReadyHistory) => settle({ ...call(more), program: getProgram(CO)! }, past).ready.map(({ says }) => says);
    const [paid, free] = [{ [LEAP]: true, [RENT]: 700, [HEATING]: true }, { [LEAP]: true, [RENT]: 700 }];
    // The reply to the question itself counts whatever the call says, and a call without a word on it leaves the answer as it is.
    for (const more of [paid, free]) expect(asks(more, history(free, BILL, BILL.no)), JSON.stringify(more)).toEqual([]);
    expect(asks(free, history(free, BILL, BILL.yes, free))).toEqual([]);
    // "We do pay a heating bill", or the heat is in the rent after all.
    for (const before of [free, { ...free, [HEATING]: false }]) expect(asks(paid, history(free, BILL, BILL.no, before))).toEqual([BILL.question]);
    expect(asks({ ...free, [HEATING]: false }, history(free, BILL, BILL.yes, paid))).toEqual([BILL.question]);
    // While that question is open, the same call again doesn't bring the old answer back.
    expect(asks(paid, history(free, BILL, BILL.no, free, paid))).toEqual([BILL.question]);
    // A call that says what it always said is nothing new.
    expect(asks(paid, history(paid, BILL, BILL.no, paid, paid))).toEqual([]);
    expect(asks(paid, history(paid, BILL, BILL.no, paid, free))).toEqual([BILL.question]);
    // Another home: what was paid for heating in the last one says nothing.
    expect(asks({ [LEAP]: true }, history(free, BILL, BILL.yes, free))).toEqual([BILL.question]);
    expect(asks({ [LEAP]: true }, history(free, BILL, BILL.no, free))).toEqual([]);
    // A motel, and nothing to pay any more.
    const homeless = { [HOMELESS]: true };
    for (const more of [{ [RENT]: 200 }, { [COSTS]: true }] as Facts[]) expect(asks({ ...homeless, ...more }, history(homeless, PLACE_TO_STAY, PLACE_TO_STAY.no, homeless))).toEqual([PLACE]);
    expect(asks({ ...homeless, [FREE]: true }, history(homeless, PLACE_TO_STAY, PLACE_TO_STAY.yes, homeless))).toEqual([PLACE]);
    expect(asks({ [HOMELESS]: false, [RENT]: 900 }, history(homeless, PLACE_TO_STAY, PLACE_TO_STAY.yes, homeless))).toEqual([]);
    // A table value says nothing of the household.
    const looked = [...reply(call(free), BILL, BILL.yes), { role: "assistant" as const, text: "$298", calls: [{ args: { ...call({}), output: "snap_maximum_allotment" }, result: {} }] }, { role: "user" as const, text: "And mine?" }];
    expect(asks(free, readyHistory(looked))).toEqual([]);
  });

  it("belongs to the household and the States that it's asked in", () => {
    const [one, two] = [people(CO, {}, { member_age: 40 }), people(CO, {}, { member_age: 40 }, { member_age: 5 })];
    const history = readyHistory([...reply(one, PLACE_TO_STAY, PLACE_TO_STAY.no), ...reply(two, PLACE_TO_STAY, PLACE_TO_STAY.yes)]);
    expect(said(history)).toEqual([[PLACE_TO_STAY, PLACE_TO_STAY.no], [PLACE_TO_STAY, PLACE_TO_STAY.yes]]);
    for (const [program, form, size] of [[NY, PLACE_TO_STAY, 1], [CA, PLACE_TO_STAY, 0], [NY, BILL, 0], [CO, BILL, 1]] as const) {
      expect(readyHistory(reply(people(program, {}, { member_age: 40 }), form, readyAnswers(form)[0])).answers.length, `${program} ${form.question}`).toBe(size);
    }
  });

  it("takes a call without everybody's age for the same household, and keeps the answers to two questions apart", () => {
    const args = people(CO, {}, { member_age: 40 }, { member_age: 5 });
    const history = readyHistory([...reply(args, PLACE_TO_STAY, PLACE_TO_STAY.no), ...reply(args, HELP, HELP.no)]);
    expect(said(history)).toEqual([[PLACE_TO_STAY, PLACE_TO_STAY.no], [HELP, HELP.no]]);
    const places = (...own: Facts[]) => settle({ ...people(CO, { [HOMELESS]: true }, ...own), program: getProgram(CO)! }, history).ready.map(({ says }) => says).includes(PLACE);
    expect([places({ member_age: 5 }, { member_age: 40 }), places({ member_age: 40 }, {}), places({}, {})]).toEqual([false, false, false]);
    expect([places({ member_age: 41 }, {}), places({ member_age: 40 }, { member_age: 40 }), places({}, {}, {})]).toEqual([true, true, true]);
    // Without the size, or with one of the two people only.
    for (const facts of [{ [HOMELESS]: true }, { [HOMELESS]: true, household_size: 2, member_age: 40 }] as Facts[]) expect(settle({ program: getProgram(CO)!, facts }, history).ready.map(({ says }) => says), JSON.stringify(facts)).not.toContain(PLACE);
  });
});

describe("what a call says without a ready answer", () => {
  const facts = (args: ReturnType<typeof people>, chat?: ChatTurn[]) => {
    const { options, ready } = settle({ ...args, program: getProgram(args.program)! }, chat && readyHistory(chat));
    return [options.facts![HOMELESS], options.facts![COSTS], options.facts![FREE], ready.map(({ says }) => says)];
  };
  const one = (more: Facts) => people(CO, more, { member_age: 40 });

  it("settles nothing in a chat, and counts in a script", () => {
    for (const said of [{ [COSTS]: true }, { [COSTS]: false }, { [FREE]: true, [COSTS]: true }, { [RENT]: 300 }] as Facts[]) {
      // The calculation goes by the call until then.
      const pays = said[COSTS] === true && !said[FREE];
      expect(facts(one({ [HOMELESS]: true, ...said }), ASKED)).toEqual([true, pays, pays ? false : said[FREE], [PLACE]]);
      expect(facts(one({ [HOMELESS]: true, ...said }))).toEqual([true, said[COSTS], said[FREE], []]);
    }
    // Free shelter shuts out the standard amount whatever else the call says, so the phone isn't counted.
    expect(facts(one({ [HOMELESS]: true, [COSTS]: true, [FREE]: true, [PHONE]: true }))[3]).toHaveLength(2);
    expect(facts(one({ [HOMELESS]: true, [COSTS]: true, [PHONE]: true }))[3]).toEqual([]);
    // A first month, or its day, is left out: the calculation is for a full month.
    for (const said of [{ [FLAG]: true }, { [FLAG]: false, [DATE]: "2026-01-16" }, { [DAY]: 16 }, { [FLAG]: true, [DAY]: 1 }] as Facts[]) expect(settle({ ...one(said), program: getProgram(CO)! }, readyHistory(ASKED)), JSON.stringify(said)).toMatchObject({ options: { facts: one({}).facts }, ready: [], named: true });
    for (const said of [{}, { [FLAG]: false }] as Facts[]) expect(settle({ ...one(said), program: getProgram(CO)! }, readyHistory(ASKED))).toMatchObject({ ready: [], named: false });
  });

  it("gives way to the ready answer, also if it says the opposite or leaves the fact out", () => {
    for (const said of [{ [HOMELESS]: true, [COSTS]: true }, { [HOMELESS]: true, [COSTS]: false, [FREE]: true }, { [HOMELESS]: true }, {}] as Facts[]) {
      const args = one(said);
      expect(facts(args, [...ASKED, ...reply(args, PLACE_TO_STAY, PLACE_TO_STAY.yes)])).toEqual([true, true, false, []]);
      expect(facts(args, [...ASKED, ...reply(args, PLACE_TO_STAY, PLACE_TO_STAY.no)])).toEqual([true, false, said[FREE], []]);
    }
    // A rent in the call goes with the answer that nothing is paid.
    const rented = one({ [HOMELESS]: true, [RENT]: 300 });
    for (const [form, rent] of [[PLACE_TO_STAY.yes, 300], [PLACE_TO_STAY.no, 0]] as const) {
      expect(settle({ ...rented, program: getProgram(CO)! }, readyHistory([...ASKED, ...reply(rented, PLACE_TO_STAY, form)])).options.facts![RENT], form).toBe(rent);
    }
    // A friend with the same age must be able to give a different answer.
    const later = [...ASKED, ...reply(one({}), PLACE_TO_STAY, PLACE_TO_STAY.yes), { role: "assistant" as const, text: "$270" }, { role: "user" as const, text: "And for my friend?" }];
    expect(facts(one({}), later)).toEqual([undefined, undefined, undefined, []]);
    expect(facts(one({ [HOMELESS]: true }), later)).toEqual([true, false, undefined, [PLACE]]);
    // Who isn't homeless has no such costs.
    const housed = one({ [HOMELESS]: false });
    expect(facts(housed, [...ASKED, ...reply(housed, PLACE_TO_STAY, PLACE_TO_STAY.yes)])).toEqual([false, undefined, undefined, []]);
  });
});

describe.skipIf(!engineAvailable())("on the compiled rules", () => {
  type Result = { kind?: string; error?: string; hint?: string; value?: unknown; taken_as_given?: Given; outputs?: Array<{ name: string; value: unknown }>; extra_outputs_errors?: Array<{ name: string; error: string }> };
  const context = { toolCallId: "snap-questions-test", messages: [] };
  const adult: Facts = { member_age: 40, member_is_us_citizen: true };
  const older: Facts = { member_age: 70, member_is_us_citizen: true, snap_member_is_elderly_or_disabled: true };
  const income = (slug: string) => (slug === CO ? "other_gain_or_benefit_payments" : "snap_total_monthly_unearned_income");
  type Args = ReturnType<typeof people> & { extra_outputs?: string[] };
  const compute = async (args: Args, chat = ASKED) => (await createTools(undefined, chat).compute.execute!(args, context)) as Result;
  const lookup = async (output: string, args: Args, chat = ASKED) => (await createTools(undefined, chat).lookup_value.execute!({ ...args, output }, context)) as Result;
  const after = (args: Args, form: ReadyQuestion, text: string, chat = ASKED) => [...chat, ...reply(args, form, text)];
  const valueOf = (name: string, result: Result) => result.outputs?.find((one) => one.name === name)?.value;
  const said = (result: Result) => result.kind ?? valueOf("snap_benefit", result);
  /** What the visitor reads after this result if the assistant adds only this. */
  const read = async (args: object, result: object, text: string) => {
    const parts = [{ type: "tool-result", toolName: "compute", args, result }, { type: "step-finish", finishReason: "tool-calls" }, { type: "text-delta", textDelta: text }, { type: "step-finish", finishReason: "stop" }];
    const stream = answerStream([{ role: "user", text: "How much SNAP?" }])({ tools: {}, stopStream() {} } as never) as unknown as TransformStream<object, { type: string; textDelta?: string }>;
    let all = "";
    for await (const part of convertArrayToReadableStream<object>(parts).pipeThrough(stream) as unknown as AsyncIterable<{ type: string; textDelta?: string }>) if (part.type === "text-delta") all += part.textDelta;
    return all;
  };

  describe("a homeless household", () => {
    const home = (slug: string, amount: number, more: Facts = {}, own: Facts = adult) => people(slug, { [income(slug)]: amount, [HOMELESS]: true, ...more }, own);
    const no = (args: Args, chat = ASKED) => compute(args, after(args, PLACE_TO_STAY, PLACE_TO_STAY.no, chat));
    const UTILITIES = (office: string) => `This calculation leaves out the utilities of a homeless household that pays nothing for a place to stay, so no amount is given here. Your ${office} can tell you the amount.`;

    // The fixed deduction comes off whole. New York's engine puts it in the excess shelter step instead.
    // Colorado has $92 left and a $28 contribution. Without costs both have $291 left and an $88 contribution.
    it.each([[CO, 270, "Colorado"], [NY, "member_cannot_get_snap", "New York"]] as const)("%s: asks whether the household pays for a place to stay and uses only a supported result", async (slug, paying, state) => {
      for (const more of [{}, { [FREE]: true }, { [COSTS]: true }, { [COSTS]: false, [FREE]: false }, { [RENT]: 300 }] as Facts[]) {
        const args = home(slug, 500, more);
        const asked = await compute(args);
        expect(asked, JSON.stringify(more)).toMatchObject({ kind: "fact_missing", error: PLACE, hint: expect.stringContaining("The app reads the chosen answer.") });
        expect(await read(args, asked, "You'd get $210.")).toBe(`${state}, 1 person, age 40 — ${PLACE}`);
        expect(await lookup("snap_benefit", args)).toMatchObject({ error: PLACE });
        for (const [form, amount] of [[PLACE_TO_STAY.yes, paying], [PLACE_TO_STAY.no, 210], ["We pay $300.", "fact_missing"]] as const) expect(said(await compute(args, after(args, PLACE_TO_STAY, form))), form).toBe(amount);
      }
      // By hand: $300 less $209 is $91. With $199 or a heating allowance nothing is left and it's the whole $298. Without them it's $298 less $28.
      expect((await compute(home(slug, 300, { [COSTS]: true, [HEATING]: true }))).error).toBe(PLACE);
      // With heating costs the answer matters also where the standard amount is too small to count: with $1,009 less $209 half is $400.
      const heated = home(slug, 1009, { [HEATING]: true });
      if (slug === NY) expect((await compute(heated)).error).toBe(PLACE);
      const paid = await compute(home(slug, 1009), after(home(slug, 1009), PLACE_TO_STAY, PLACE_TO_STAY.yes));
      expect(said(paid)).toBe(slug === CO ? 117 : "member_cannot_get_snap");
      if (slug === CO) expect(JSON.stringify(paid.taken_as_given)).toContain("This calculation counts the fixed one.");
      else expect(paid.error).toContain("local SNAP office");
      expect((await compute(home(slug, 500), after(home(slug, 500), PLACE_TO_STAY, "I don't know."))).error).toBe(`${CHOOSE} ${PLACE} If you don't know, your State's SNAP office can work it out.`);
    }, 120_000);

    it.each([CO, NY])("%s: isn't asked where the answer changes nothing", async (slug) => {
      // $298 is the most. Who isn't homeless has no such question.
      expect(said(await compute(home(slug, 100)))).toBe(298);
      expect(said(await compute(people(slug, { [income(slug)]: 500 }, adult)))).toBe(210);
      // A low engine amount in New York can agree only because it skipped the fixed deduction.
      if (slug === NY) for (const more of [{ [COSTS]: true }, {}]) expect((await compute(home(NY, 1200, more, older))).error).toBe(PLACE);
      const most = await compute({ ...home(slug, 100), extra_outputs: ["snap_excess_shelter_deduction"] });
      if (slug === NY) expect(most.extra_outputs_errors![0].error).toBe(`I leave out the figures that change with one more answer. The amount of SNAP is the same either way. ${PLACE}`);
      expect((await lookup("snap_maximum_allotment", home(slug, 500))).value).toBe(298);
    }, 60_000);

    it("repeats the shelter question after an omitted fact and asks a same-aged friend separately", async () => {
      const args = home(CO, 500);
      const bare = people(CO, { [income(CO)]: 500 }, adult);
      const pending = after(args, PLACE_TO_STAY, "I don't know.");
      expect((await compute(bare, pending)).error).toContain(PLACE);
      expect((await lookup("snap_benefit", bare, pending)).error).toContain(PLACE);
      const mine = after(args, PLACE_TO_STAY, PLACE_TO_STAY.yes);
      expect(said(await compute(bare, mine))).toBe(270);
      const friend: ChatTurn[] = [...mine, { role: "assistant", text: "$270" }, { role: "user", text: "And for my friend?" }];
      expect((await compute(args, friend)).error).toBe(PLACE);
      expect(said(await no(args, friend))).toBe(210);
      const back: ChatTurn[] = [...after(args, PLACE_TO_STAY, PLACE_TO_STAY.no, friend), { role: "user", text: "Back to the other household." }];
      expect((await compute(args, back)).error).toBe(PLACE);
    }, 60_000);

    it("keeps opposite answers of two households", async () => {
      const [one, two] = [home(CO, 500), home(CO, 500, {}, { ...adult, member_age: 30 })];
      const chat = [...after(one, PLACE_TO_STAY, PLACE_TO_STAY.yes), ...reply(two, PLACE_TO_STAY, PLACE_TO_STAY.no)];
      for (const [args, amount] of [[one, 270], [two, 210], [one, 270]] as const) expect(said(await compute(args, chat))).toBe(amount);
      expect((await compute(home(CO, 500, {}, { ...adult, member_age: 50 }), chat)).error).toBe(PLACE);
    }, 60_000);

    it("New York holds the fixed deduction, including when the two engine amounts agree", async () => {
      for (const income of [500, 1009]) {
        const args = home(NY, income);
        expect((await compute(args)).error).toBe(PLACE);
        const chat = after(args, PLACE_TO_STAY, PLACE_TO_STAY.yes);
        const held = await compute({ ...args, extra_outputs: ["snap_monthly_allotment", "snap_standard_deduction"] }, chat);
        expect(held.error).toContain("Axiom can't work out New York's standard shelter deduction");
        expect((await lookup("snap_eligible", args, chat)).value).toBe("holds");
        expect(await read(args, held, "$226")).toContain("$209");
        expect(await read(args, held, "$226")).not.toMatch(/\$(226|58)\b/);
        for (const name of ["snap_benefit", "snap_monthly_allotment", "snap_excess_shelter_deduction"]) expect((await lookup(name, args, chat)).error).toBe(held.error);
      }
    }, 60_000);

    it("New York: an income over the limit is $0 without a question, unless the net income decides", async () => {
      // One person's limit is 130 percent of the poverty line, $1,696.50. No deduction counts for it.
      for (const chat of [ASKED, [...ASKED, ...reply(home(NY, 2000), PLACE_TO_STAY, PLACE_TO_STAY.yes)]]) {
        const over = await compute(home(NY, 2000), chat);
        expect(over.outputs).toEqual(expect.arrayContaining([expect.objectContaining({ name: "snap_benefit", value: 0 }), expect.objectContaining({ name: "snap_eligible", value: "not_holds" })]));
        expect((await lookup("snap_monthly_allotment", home(NY, 2000), chat)).error).toBeDefined();
      }
      // At 60 or over the net income decides above 200 percent, and the deduction counts for that.
      expect((await compute(home(NY, 2700, {}, older))).error).toBe(PLACE);
    }, 60_000);

    it("New York: counts verified higher costs, and holds the verdict for three people unless they get the most", async () => {
      // By hand: $500 less $209 is $291. $300 less half of it is $154.50, $136.50 is left, and $298 less $41 is $257.
      const higher = home(NY, 500, { verified_higher_homeless_shelter_costs: true, [RENT]: 300 });
      expect(said(await compute(higher, after(higher, PLACE_TO_STAY, PLACE_TO_STAY.yes)))).toBe(257);
      const three = (amount: number) => people(NY, { [income(NY)]: amount, [HOMELESS]: true }, adult, { member_age: 8 }, { member_age: 5 });
      expect(await compute(three(100))).toMatchObject({ outputs: expect.arrayContaining([expect.objectContaining({ name: "snap_benefit", value: 785 }), expect.objectContaining({ name: "snap_eligible", value: "holds" })]) });
      expect((await lookup("snap_eligible", three(1500), after(three(1500), PLACE_TO_STAY, PLACE_TO_STAY.yes))).error).toContain("local SNAP office");
    }, 60_000);

    it("New York: gets no amount with utilities and nothing paid for a place to stay", async () => {
      for (const args of [home(NY, 1009, { [HEATING]: true }), home(NY, 1009, { [FREE]: true, [HEATING]: true })]) {
        const held = await no(args);
        expect(held, JSON.stringify(args)).toMatchObject({ kind: "member_cannot_get_snap", error: UTILITIES("local SNAP office") });
        expect(await read(args, held, "You'd get $58.")).toBe(UTILITIES("local SNAP office"));
        expect(await lookup("snap_excess_shelter_deduction", args, after(args, PLACE_TO_STAY, PLACE_TO_STAY.no))).toMatchObject({ error: UTILITIES("local SNAP office") });
      }
      // By hand: $1,009 less $209 is $800, and $298 less $240.
      expect(said(await no(home(NY, 1009)))).toBe(58);
      // The most either way.
      const most = await no({ ...home(NY, 100, { [HEATING]: true }), extra_outputs: ["snap_excess_shelter_deduction"] });
      expect([said(most), valueOf("snap_excess_shelter_deduction", most)]).toEqual([298, undefined]);
      expect(most.extra_outputs_errors![0].error).toBe("This calculation leaves out the utilities of a homeless household that pays nothing for a place to stay, so the figures that rest on them, such as the shelter deduction, are left out here. The amount of SNAP is the same either way.");
    }, 60_000);

    it("Colorado: is asked on energy costs next if they matter, and gets no amount with utilities of its own", async () => {
      const [LEFT_OUT, chat] = [UTILITIES("county"), (args: Args) => after(args, PLACE_TO_STAY, PLACE_TO_STAY.no)];
      for (const args of [home(CO, 1009, { [LEAP]: true }, older), home(CO, 1009, { [LEAP]: false }, older)]) {
        expect((await compute(args)).error).toBe(PLACE);
        expect((await no(args)).error).toBe(HELP.question);
        expect((await compute(args, after(args, HELP, HELP.yes, chat(args)))).error).toBe(LEFT_OUT);
        const denied = after(args, HELP, HELP.no, chat(args));
        expect((await compute(args, denied)).error).toBe(BILL.question);
        expect((await compute(args, after(args, BILL, BILL.yes, denied))).error).toBe(LEFT_OUT);
        expect(said(await compute(args, after(args, BILL, BILL.no, denied)))).toBe(58);
      }
      // A table value says that it was looked at with the question on energy costs, which another one doesn't bring.
      const table = (args: Args) => lookup("snap_maximum_allotment", args);
      expect(await table(home(CO, 500, { [LEAP]: true }, older))).toMatchObject({ value: 298, compared_energy: true });
      expect(await table(home(CO, 500))).not.toHaveProperty("compared_energy");
      // Nobody has spoken of energy costs: a heating bill and a phone count as the call says. Free shelter all month shuts out the standard amount.
      for (const more of [{ [HEATING]: true }, { [PHONE]: true }] as Facts[]) expect((await no(home(CO, 1009, more))).error, JSON.stringify(more)).toBe(LEFT_OUT);
      for (const more of [{}, { [FREE]: true, [PHONE]: true }] as Facts[]) expect(said(await no(home(CO, 1009, more))), JSON.stringify(more)).toBe(58);
    }, 120_000);

    it("Colorado: is asked too where the answer decides on a limit on income", async () => {
      // By hand: $3,404 less $120.80, $209 and $1,665 is $1,409.20, which is more than $1,305. With $199 less it's $1,210.20, and one person gets $24.
      const args = home(CO, 2800, { snap_countable_earned_income: 604, total_medical_expenses: 1700 }, older);
      expect((await compute(args)).error).toBe(PLACE);
      expect((await lookup("snap_monthly_allotment", args)).error).toBe(PLACE);
      expect(said(await compute(args, after(args, PLACE_TO_STAY, PLACE_TO_STAY.yes)))).toBe(24);
      expect(said(await no(args))).toBe("snap_not_determined");
      // Above it either way nobody can tell.
      expect(said(await compute(home(CO, 3400, { snap_countable_earned_income: 604, total_medical_expenses: 1700 }, older)))).toBe("snap_not_determined");
    }, 60_000);

    it("isn't asked in California, which has the deduction as an amount", async () => {
      expect(said(await compute(people(CA, { snap_total_monthly_unearned_income: 501, snap_claimed_homeless_shelter_deduction: 199 }, adult)))).toBe(270);
    }, 60_000);
  });

  describe("the month of the application in Colorado", () => {
    const applying = (more: Facts) => people(CO, { [income(CO)]: 500, ...more }, adult);
    const FULL = "This is the amount for a full month. Your first payment can be smaller, or $0. Ask your county SNAP office what you get for the month you apply.";
    const NAMED = " Axiom can't work out the part for that month yet.";

    it("gets the amount for a full month at once, with a word on the month that the call names", async () => {
      for (const call of [{ [DATE]: "2026-01-16" }, { [DAY]: 16 }, { [FLAG]: true }, { [FLAG]: false, [DAY]: 31 }, { [DAY]: 1 }] as Facts[]) {
        const args = applying(call);
        const result = await compute(args);
        expect([said(result), said(await compute(args, [...ASKED, { role: "user", text: "And February?" }]))], JSON.stringify(call)).toEqual([210, 210]);
        expect((await lookup("snap_benefit", args)).value).toBe(210);
        const words = await read(args, result, "You'd get $210.");
        expect(words.startsWith("You'd get $210.")).toBe(true);
        expect(words.split(FULL + NAMED).length - 1).toBe(1);
        expect(words).not.toMatch(/application date|day of month|initial application/i);
      }
      for (const call of [{}, { [FLAG]: false }] as Facts[]) expect((await read(applying(call), await compute(applying(call)), "You'd get $210.")).endsWith(FULL)).toBe(true);
      expect(said(await compute(people(CO, { [income(CO)]: 500, [DATE]: "2026-01-16" }, { ...adult, member_is_us_citizen: false })))).toBe(0);
    }, 60_000);
  });

  it("says under each amount of SNAP, and nowhere else, that it's for a full month", async () => {
    for (const [slug, office] of [[CA, "county CalFresh office"], [CO, "county SNAP office"], [NY, "local SNAP office"]]) {
      const FULL = `This is the amount for a full month. Your first payment can be smaller, or $0. Ask your ${office} what you get for the month you apply.`;
      const args = (facts: Facts) => people(slug, { [income(slug)]: 500, ...facts }, adult);
      const times = async (call: Args, result: Result, words = "Here it is.") => (await read(call, result, words)).split(FULL).length - 1;
      const extra = { ...args({}), extra_outputs: ["snap_monthly_allotment", "snap_maximum_allotment"] };
      expect([await times(extra, await compute(extra)), await times(extra, await compute(extra), FULL)], slug).toEqual([1, 1]);
      for (const name of ["snap_benefit", "snap_monthly_allotment"]) expect(await times(args({}), await lookup(name, args({}))), `${slug} ${name}`).toBe(1);
      for (const name of ["snap_maximum_allotment", "snap_eligible", "snap_total_gross_income"]) expect(await times(args({}), await lookup(name, args({}))), `${slug} ${name}`).toBe(0);
      for (const name of ["snap_calculated_monthly_allotment_before_minimums", "snap_allotment_before_minimum"]) {
        const low = args({ [income(slug)]: 1159 });
        expect(await times(low, await lookup(name, low)), name).toBe(0);
      }
      // A call that names the first month gets the full month's amount too.
      const named = args({ [slug === CO ? FLAG : "household_initial_month"]: true });
      for (const name of ["snap_benefit", "snap_monthly_allotment"]) expect(await times(named, await lookup(name, named)), `${slug} ${name}`).toBe(1);
      const none = people(slug, {}, { ...adult, member_is_us_citizen: false });
      expect(await times(none, await compute(none)), slug).toBe(0);
      // A first month's own amount, with the share that somebody states.
      const first = args({ household_initial_month: true, snap_initial_month_prorated_allotment: 105 });
      if (slug !== CO) expect([said(await compute(first)), await times(first, await compute(first))], slug).toEqual([105, 0]);
    }
  }, 120_000);

  it("Colorado: medical costs with cents are no figure here, and the amount stands", async () => {
    const MEDICAL = "I take medical costs in whole dollars, so I can't give this figure to the cent. Your county SNAP office can check it.";
    const costs = (amount: number) => people(CO, { [income(CO)]: 1000, total_medical_expenses: amount }, older);
    for (const amount of [100.5, 200.5, 240.01]) for (const name of ["snap_total_medical_expenses", "medical_excess"]) expect((await lookup(name, costs(amount))).error, `${name} ${amount}`).toBe(MEDICAL);
    expect((await lookup("medical_excess", costs(240))).value).toBe(205);
    // By hand: $1,000 less $209 and $205 is $586, and 30% of it is $175.80: $298 less $176.
    expect(said(await compute(costs(240.01)))).toBe(122);
  }, 60_000);
});
