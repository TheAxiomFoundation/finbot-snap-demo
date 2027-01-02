import { convertArrayToReadableStream } from "ai/test";
import { describe, expect, it } from "vitest";

import { answers, engineAvailable, SNAP_TEST_PERIOD } from "../../scripts/snap-scenarios";
import { getProgram } from "./catalog";
import { BILL, HELP, PLACE_TO_STAY, readyAnswers, readyQuestion, WHICH_MONTH, type ReadyQuestion } from "./copy";
import { answerStream } from "./paused-answer";
import type { Facts } from "./request-builder";
import type { Given } from "./snap-given";
import { SNAP_QUESTION, STATE_QUESTION, type ChatTurn } from "./snap-household";
import { homeLabel } from "./snap-members";
import { readyAnswer, readyHistory, settle } from "./snap-questions";
import { createTools } from "./tools";

const [CA, CO, NY] = ["us-ca-snap", "us-co-snap", "us-ny-snap"];
const ASKED: ChatTurn[] = [{ role: "user", text: "SNAP? I have no savings and I'm not disabled." }, { role: "assistant", text: `${SNAP_QUESTION} ${STATE_QUESTION}` }, { role: "user", text: "No." }];
const PLACE = "Does your household pay anything for a place to stay in the month, or expect to? A motel, a shelter's fee or a share of somebody's rent counts.";
const MONTH = "Are you asking about a full month of SNAP, or about the month in which you apply?";
const [HOMELESS, FREE, COSTS, RENT] = ["all_household_members_experiencing_homelessness", "homeless_household_free_shelter_all_month", "homeless_household_has_shelter_costs", "household_shelter_costs_incurred"];
const HEATING = "household_incurred_or_anticipated_heating_or_cooling_costs_separate_from_rent_or_mortgage";
const [LEAP, PHONE] = ["household_received_leap_or_e_ebt_payment_within_previous_12_months", "household_pays_telephone_service_cost"];
const [FLAG, DATE, DAY] = ["initial_application_month", "application_date", "application_for_initial_month_benefits_day_of_month"];
const people = (program: string, facts: Facts, ...own: Facts[]) => ({ program, period: SNAP_TEST_PERIOD, facts: { ...answers(program).facts, household_size: own.length, ...facts }, members: own.map((one) => ({ facts: one })) });
/** The app's question on this call, and the visitor's reply. */
const reply = (args: ReturnType<typeof people>, form: ReadyQuestion, text: string): ChatTurn[] => [
  { role: "assistant", text: `${homeLabel(args)} — ${form.question}`, calls: [{ args, result: { kind: "fact_missing", error: form.question } }] }, { role: "user", text },
];

describe("questions with ready answers", () => {
  it("are four, each with whole sentences that no other one has", () => {
    expect([PLACE_TO_STAY.question, WHICH_MONTH.question]).toEqual([PLACE, MONTH]);
    expect(readyAnswers(PLACE_TO_STAY)).toEqual(["Yes, we pay something for a place to stay in the month, or expect to.", "No, we pay nothing for a place to stay in the month."]);
    expect(readyAnswers(WHICH_MONTH)).toEqual(["I'm asking about a full month of SNAP.", "I'm asking about the month in which I apply for SNAP.", "I'm asking about the month in which I apply for SNAP, and I apply on its first day."]);
    const all = [HELP, BILL, PLACE_TO_STAY, WHICH_MONTH];
    for (const form of all) {
      expect(readyQuestion(`Colorado, 1 person, age 40 — Axiom can't give an amount without this: ${form.question} If you don't know, ask.`)).toBe(form);
      for (const sentence of readyAnswers(form)) for (const other of all) expect(readyAnswer(other, sentence)).toBe(other === form ? sentence : undefined);
    }
    expect(readyQuestion("Here is your amount.")).toBeUndefined();
  });

  it.each([PLACE_TO_STAY, WHICH_MONTH])("$question stays open after every other reply", (form) => {
    const args = people(CO, {}, { member_age: 40 });
    const free = [
      "Yes.", "No.", "Yes", "no", "I don't know.", "We pay nothing.", "We pay $300 for a motel.", "I sleep in my car.", "My sister lets us stay for free.", "Sometimes.", "We expect to pay.", "Nothing, but my brother pays.",
      "A full month.", "This month.", "I apply on the 16th.", "The month in which I apply.", "On the first day.", "February.", "Both.", "I already applied.", "No, we pay nothing for a place to stay", "I'm asking about a full month",
      ...readyAnswers(form).flatMap((sentence) => [`${sentence} But not always.`, `I think ${sentence}`, sentence.replace("I'm", "I am").replace("we pay", "we do pay").replace("nothing", "not a thing")]),
    ].filter((text) => readyAnswer(form, text) === undefined);
    expect(free.length).toBeGreaterThanOrEqual(25);
    for (const text of free) {
      const history = readyHistory(reply(args, form, text));
      expect([history.answers.size, history.pending?.form], text).toEqual([0, form]);
    }
    for (const sentence of readyAnswers(form)) for (const text of [sentence, sentence.slice(0, -1).toUpperCase(), ` ${sentence.replaceAll(" ", "  ")}\n`, sentence.replaceAll("'", "\u2019")]) {
      const history = readyHistory(reply(args, form, text));
      expect([...history.answers.values()].map((own) => own.get(form)), text).toEqual([sentence]);
      expect(history.pending).toBeUndefined();
    }
  });

  it("belongs to the household and the States that it's asked in", () => {
    const [one, two] = [people(CO, {}, { member_age: 40 }), people(CO, {}, { member_age: 40 }, { member_age: 5 })];
    const history = readyHistory([...reply(one, PLACE_TO_STAY, PLACE_TO_STAY.no), ...reply(two, PLACE_TO_STAY, PLACE_TO_STAY.yes)]);
    expect([...history.answers.values()].map((own) => own.get(PLACE_TO_STAY))).toEqual([PLACE_TO_STAY.no, PLACE_TO_STAY.yes]);
    for (const [program, form, size] of [[NY, PLACE_TO_STAY, 1], [CA, PLACE_TO_STAY, 0], [NY, WHICH_MONTH, 0], [CO, WHICH_MONTH, 1]] as const) {
      expect(readyHistory(reply(people(program, {}, { member_age: 40 }), form, readyAnswers(form)[0])).answers.size, `${program} ${form.question}`).toBe(size);
    }
  });

  it("asks for the month anew once the visitor speaks of one, and keeps the other answers", () => {
    const args = people(CO, {}, { member_age: 40 });
    const chat = [...reply(args, PLACE_TO_STAY, PLACE_TO_STAY.no), ...reply(args, WHICH_MONTH, WHICH_MONTH.full), { role: "assistant" as const, text: "$210", calls: [{ args, result: {} }] }];
    const own = (text: string) => [...readyHistory([...chat, { role: "user", text }]).answers.values()].map((one) => [one.get(PLACE_TO_STAY), one.get(WHICH_MONTH)]);
    for (const text of ["And for the month when I apply?", "What do I get this month?", "I'm applying on the 16th.", "And my first month?"]) expect(own(text), text).toEqual([[PLACE_TO_STAY.no, undefined]]);
    expect(own("What if my income was $600?")).toEqual([[PLACE_TO_STAY.no, WHICH_MONTH.full]]);
    // Another ready answer isn't a question on a month.
    expect(HELP.no).toContain("this month");
    const [both] = readyHistory([...reply(args, WHICH_MONTH, WHICH_MONTH.full), ...reply(args, HELP, HELP.no)]).answers.values();
    expect([both.get(WHICH_MONTH), both.get(HELP)]).toEqual([WHICH_MONTH.full, HELP.no]);
  });
});

describe("what a call says without a ready answer", () => {
  const facts = (args: ReturnType<typeof people>, chat?: ChatTurn[]) => {
    const { options, ready } = settle({ ...args, program: getProgram(args.program)! }, chat && readyHistory(chat));
    return [options.facts![HOMELESS], options.facts![COSTS], options.facts![FREE], options.facts![FLAG], ready.map(({ says }) => says)];
  };
  const one = (more: Facts) => people(CO, more, { member_age: 40 });

  it("settles nothing in a chat, and counts in a script", () => {
    for (const said of [{ [COSTS]: true }, { [COSTS]: false }, { [FREE]: true, [COSTS]: true }, { [RENT]: 300 }] as Facts[]) {
      // The calculation goes by the call until then.
      const pays = said[COSTS] === true && !said[FREE];
      expect(facts(one({ [HOMELESS]: true, ...said }), ASKED)).toEqual([true, pays, pays ? false : said[FREE], undefined, [PLACE]]);
      expect(facts(one({ [HOMELESS]: true, ...said }))).toEqual([true, said[COSTS], said[FREE], undefined, []]);
    }
    // Free shelter shuts out the standard amount whatever else the call says, so the phone isn't counted.
    expect(facts(one({ [HOMELESS]: true, [COSTS]: true, [FREE]: true, [PHONE]: true }))[4]).toHaveLength(2);
    expect(facts(one({ [HOMELESS]: true, [COSTS]: true, [PHONE]: true }))[4]).toEqual([]);
    for (const said of [{ [FLAG]: true }, { [FLAG]: false, [DATE]: "2026-01-16" }, { [DAY]: 16 }, { [FLAG]: true, [DAY]: 1 }] as Facts[]) expect(facts(one(said), ASKED)).toEqual([undefined, undefined, undefined, false, [MONTH]]);
    for (const said of [{}, { [DATE]: "2026-01-01" }, { [DAY]: 1 }, { [FLAG]: false }] as Facts[]) expect(facts(one(said), ASKED)[4]).toEqual([]);
  });

  it("gives way to the ready answer, also if it says the opposite or leaves the fact out", () => {
    for (const said of [{ [HOMELESS]: true, [COSTS]: true }, { [HOMELESS]: true, [COSTS]: false, [FREE]: true }, { [HOMELESS]: true }, {}] as Facts[]) {
      const args = one(said);
      expect(facts(args, [...ASKED, ...reply(args, PLACE_TO_STAY, PLACE_TO_STAY.yes)])).toEqual([true, true, false, undefined, []]);
      expect(facts(args, [...ASKED, ...reply(args, PLACE_TO_STAY, PLACE_TO_STAY.no)])).toEqual([true, false, said[FREE], undefined, []]);
    }
    // A rent in the call goes with the answer that nothing is paid.
    const rented = one({ [HOMELESS]: true, [RENT]: 300 });
    for (const [form, rent] of [[PLACE_TO_STAY.yes, 300], [PLACE_TO_STAY.no, 0]] as const) {
      expect(settle({ ...rented, program: getProgram(CO)! }, readyHistory([...ASKED, ...reply(rented, PLACE_TO_STAY, form)])).options.facts![RENT], form).toBe(rent);
    }
    // Later on only a call that says what raised the question gets its answer.
    const later = [...ASKED, ...reply(one({}), PLACE_TO_STAY, PLACE_TO_STAY.yes), { role: "assistant" as const, text: "$270" }, { role: "user" as const, text: "And for my friend?" }];
    expect(facts(one({}), later)).toEqual([undefined, undefined, undefined, undefined, []]);
    expect(facts(one({ [HOMELESS]: true }), later)).toEqual([true, true, false, undefined, []]);
    // Who isn't homeless has no such costs.
    const housed = one({ [HOMELESS]: false });
    expect(facts(housed, [...ASKED, ...reply(housed, PLACE_TO_STAY, PLACE_TO_STAY.yes)])).toEqual([false, undefined, undefined, undefined, []]);
    for (const [form, flag] of [[WHICH_MONTH.full, false], [WHICH_MONTH.applying, true], [WHICH_MONTH.first, true]] as const) for (const said of [{ [DAY]: 16 }, { [FLAG]: !flag, [DATE]: "2026-01-16" }, {}] as Facts[]) {
      const args = one(said);
      expect(facts(args, [...ASKED, ...reply(args, WHICH_MONTH, form)]), form).toEqual([undefined, undefined, undefined, flag, []]);
    }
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

    // By hand: $500 less $209 is $291. $199 less half of that is $53.50, and 30% of the rest is $71.25: $298 less $72. In Colorado the
    // $199 come off whole: $92, and 30% of it is $27.60: $298 less $28. Without costs it's 30% of $291, $87.30: $298 less $88.
    it.each([[CO, 270, "Colorado"], [NY, 226, "New York"]] as const)("%s: is asked whether it pays for a place to stay, whatever the call says, and gets its amount after the ready answer", async (slug, paying, state) => {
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
      expect(said(paid)).toBe(slug === CO ? 117 : 58);
      expect(JSON.stringify(paid.taken_as_given)).toContain(slug === CO ? "This calculation counts the fixed one." : "This calculation may leave out both.");
      expect((await compute(home(slug, 500), after(home(slug, 500), PLACE_TO_STAY, "I don't know."))).error).toBe(`Axiom can't give an amount without this: ${PLACE} If you don't know, your State's SNAP office can work it out.`);
    }, 120_000);

    it.each([CO, NY])("%s: isn't asked where the answer changes nothing", async (slug) => {
      // $298 is the most. Who isn't homeless has no such question.
      expect(said(await compute(home(slug, 100)))).toBe(298);
      expect(said(await compute(people(slug, { [income(slug)]: 500 }, adult)))).toBe(210);
      // With the same amount either way the line goes by what the visitor has said.
      const line = async (more: Facts) => (await compute(home(slug, slug === CO ? 1100 : 1200, more, older))).taken_as_given?.sentences?.join(" ") ?? "";
      if (slug === NY) expect([(await line({ [COSTS]: true })).includes("actual shelter costs"), (await line({})).includes("actual shelter costs")]).toEqual([true, false]);
      const most = await compute({ ...home(slug, 100), extra_outputs: ["snap_excess_shelter_deduction"] });
      if (slug === NY) expect(most.extra_outputs_errors![0].error).toBe(`I leave out the figures that change with one more answer. The amount of SNAP is the same either way. ${PLACE}`);
      expect((await lookup("snap_maximum_allotment", home(slug, 500))).value).toBe(298);
    }, 60_000);

    it("keeps opposite answers of two households", async () => {
      const [one, two] = [home(CO, 500), home(CO, 500, {}, { ...adult, member_age: 30 })];
      const chat = [...after(one, PLACE_TO_STAY, PLACE_TO_STAY.yes), ...reply(two, PLACE_TO_STAY, PLACE_TO_STAY.no)];
      for (const [args, amount] of [[one, 270], [two, 210], [one, 270]] as const) expect(said(await compute(args, chat))).toBe(amount);
      expect((await compute(home(CO, 500, {}, { ...adult, member_age: 50 }), chat)).error).toBe(PLACE);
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
    const OFFICE = "Axiom can't calculate the part of the first month yet. Your State's SNAP office can tell you what you get for the first month.";
    const FULL = "This is the amount for a full month.";

    it("brings the question which month is meant, and each ready answer its reply", async () => {
      for (const call of [{ [DATE]: "2026-01-16" }, { [DAY]: 16 }, { [FLAG]: true }, { [FLAG]: false, [DAY]: 31 }] as Facts[]) {
        const args = applying(call);
        const asked = await compute(args);
        expect(asked, JSON.stringify(call)).toMatchObject({ kind: "fact_missing", error: MONTH });
        expect(await read(args, asked, "You'd get $210.")).toBe(`Colorado, 1 person, age 40 — ${MONTH}`);
        expect(await lookup("snap_benefit", args)).toMatchObject({ error: MONTH });
        expect(said(await compute(args, after(args, WHICH_MONTH, "For the 16th.")))).toBe("fact_missing");
        for (const sent of [args, applying({}), applying({ [FLAG]: true, [DAY]: 1 })]) {
          const full = await compute(sent, after(args, WHICH_MONTH, WHICH_MONTH.full));
          expect(said(full)).toBe(210);
          expect(await read(args, full, "You'd get $210.")).toContain(FULL);
          const first = await compute(sent, after(args, WHICH_MONTH, WHICH_MONTH.applying));
          expect(said(first)).toBe(null);
          const words = await read(args, first, "You'd get $210.");
          expect(words).toContain(OFFICE);
          expect(words).not.toContain("$");
          const whole = await compute(sent, after(args, WHICH_MONTH, WHICH_MONTH.first));
          expect(said(whole)).toBe(210);
          expect(await read(args, whole, "You'd get $210.")).not.toContain(FULL);
        }
      }
    }, 120_000);

    it("keeps to the month for an income at which only the minimum is left, and leaves no day of the call in the answer", async () => {
      // By hand: $977 and four fifths of $600 less $209 is $1,248, and 30% of it is more than $298. One person gets $24.
      const args = people(CO, { snap_countable_earned_income: 600, [income(CO)]: 977, [FLAG]: true, [DATE]: "2026-01-16" }, adult);
      const [full, first] = [await compute(args, after(args, WHICH_MONTH, WHICH_MONTH.full)), await compute(args, after(args, WHICH_MONTH, WHICH_MONTH.applying))];
      expect([said(full), said(first)]).toEqual([24, null]);
      expect(await read(args, first, "You'd get $24.")).toBe(`${OFFICE}\n\nColorado, 1 person, age 40 (${SNAP_TEST_PERIOD}) \u2014 SNAP eligible is yes.`);
      expect(full.taken_as_given?.facts).not.toContain("month: ");
      expect(JSON.stringify(full.taken_as_given)).not.toMatch(/application date|day of month/);
    }, 60_000);

    it("brings none without an amount, on the first day alone, or for a figure that holds for any month", async () => {
      for (const day of [{ [DATE]: "2026-01-01" }, { [DAY]: 1 }, {}] as Facts[]) {
        const result = await compute(applying(day));
        expect([said(result), (await read(applying(day), result, "You'd get $210.")).includes(FULL)], JSON.stringify(day)).toEqual([210, Object.keys(day).length === 0]);
      }
      expect(said(await compute(people(CO, { [income(CO)]: 500, [DATE]: "2026-01-16" }, { ...adult, member_is_us_citizen: false })))).toBe(0);
      expect((await lookup("snap_net_income_before_shelter", applying({ [DATE]: "2026-01-16" }))).value).toBe(291);
    }, 60_000);

    it("goes before the place to stay, and both before a question on earnings", async () => {
      const args = people(CO, { [HOMELESS]: true, [income(CO)]: 500, [FLAG]: true }, { ...adult, member_weekly_wages: 100 });
      expect((await compute(args)).error).toBe(MONTH);
      const month = after(args, WHICH_MONTH, WHICH_MONTH.full);
      // A question that is new to the visitor comes without a word on the one before it.
      const plain = people(CO, { [HOMELESS]: true, [income(CO)]: 500 }, adult);
      expect((await compute(plain, after(plain, WHICH_MONTH, "I don't know."))).error).toBe(PLACE);
      expect((await compute(args, month)).error).toBe(PLACE);
      expect((await compute(args, after(args, PLACE_TO_STAY, PLACE_TO_STAY.yes, month))).error).toContain("How much does your household earn in a month in all");
    }, 60_000);
  });

  it("says under each amount of SNAP, and nowhere else, that it's for a full month", async () => {
    const FULL = "This is the amount for a full month. In the month you apply, you get a part of it, counted from the day the office gets your application.";
    for (const slug of [CA, CO, NY]) {
      const args = (facts: Facts) => people(slug, { [income(slug)]: 500, ...facts }, adult);
      const times = async (call: Args, result: Result, words = "Here it is.") => (await read(call, result, words)).split(FULL).length - 1;
      const extra = { ...args({}), extra_outputs: ["snap_monthly_allotment", "snap_maximum_allotment"] };
      expect([await times(extra, await compute(extra)), await times(extra, await compute(extra), FULL)], slug).toEqual([1, 1]);
      for (const name of ["snap_benefit", "snap_monthly_allotment"]) expect(await times(args({}), await lookup(name, args({}))), `${slug} ${name}`).toBe(1);
      for (const name of ["snap_maximum_allotment", "snap_eligible", "snap_total_gross_income"]) expect(await times(args({}), await lookup(name, args({}))), `${slug} ${name}`).toBe(0);
      // A month's allotment by its name is a full month's in the first one too.
      const named = args({ [slug === CO ? FLAG : "household_initial_month"]: true });
      expect(await times(named, await lookup("snap_monthly_allotment", named, after(named, WHICH_MONTH, WHICH_MONTH.applying))), slug).toBe(1);
      const none = people(slug, {}, { ...adult, member_is_us_citizen: false });
      expect(await times(none, await compute(none)), slug).toBe(0);
      const first = args(slug === CO ? { [FLAG]: true, [DAY]: 1 } : slug === CA ? { application_date_day_of_month: 1 } : { household_initial_month: true, snap_initial_month_prorated_allotment: 105 });
      const result = await compute(first, after(first, WHICH_MONTH, WHICH_MONTH.first));
      expect([said(result), await times(first, result)], slug).toEqual([slug === NY ? 105 : 210, 0]);
    }
  }, 120_000);

  it("Colorado: medical costs with cents are no figure here, and the amount stands", async () => {
    const MEDICAL = "I take medical costs in whole dollars, so I can't give this figure to the cent.";
    const costs = (amount: number) => people(CO, { [income(CO)]: 1000, total_medical_expenses: amount }, older);
    for (const amount of [100.5, 200.5, 240.01]) for (const name of ["snap_total_medical_expenses", "medical_excess"]) expect((await lookup(name, costs(amount))).error, `${name} ${amount}`).toBe(MEDICAL);
    expect((await lookup("medical_excess", costs(240))).value).toBe(205);
    // By hand: $1,000 less $209 and $205 is $586, and 30% of it is $175.80: $298 less $176.
    expect(said(await compute(costs(240.01)))).toBe(122);
  }, 60_000);
});
