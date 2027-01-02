import { convertArrayToReadableStream } from "ai/test";
import { describe, expect, it } from "vitest";

import { answers, engineAvailable, SNAP_TEST_PERIOD } from "../../scripts/snap-scenarios";
import { answerStream } from "./paused-answer";
import { checkGrounding } from "./grounding";
import { fullMonthNotice } from "./missing-number";
import { buildSystemPrompt } from "./prompts";
import type { Facts } from "./request-builder";
import { ENERGY_AID } from "./snap-added-facts";
import { ENERGY_AID_QUESTION } from "./snap-allowance";
import type { Given } from "./snap-given";
import { PAY_TO_MONTH } from "./snap-needs";
import { SNAP_QUESTION, STATE_QUESTION, type ChatTurn } from "./snap-household";
import { createTools } from "./tools";

const [CA, CO, NY] = ["us-ca-snap", "us-co-snap", "us-ny-snap"];
const [RENT, COSTS, MANAGING] = ["rental_property_gross_income", "rental_property_business_costs", "average_rental_property_management_hours_per_week"];
const EARNED = "snap_countable_earned_income";
const ASKED: ChatTurn[] = [{ role: "user", text: "SNAP? I have no savings and I'm not disabled." }, { role: "assistant", text: `${SNAP_QUESTION} ${STATE_QUESTION}` }, { role: "user", text: "No." }];
const MONTHS_EARNINGS = "How much does your household earn in a month in all: from jobs before taxes and payroll deductions, and from a business after its costs (0 if it makes a loss, but say so if it's a farm that takes in $1,000 or more a year)? If it varies, an average month is enough. If a job begins or ends in that month, give what you expect for it.";
const WEEKS_PAY = "How much does this person earn in a week, before taxes and payroll deductions? If it varies, an average week is enough.";
const GAVE_UP = "member_voluntarily_quit_or_reduced_work_below_30_hours_without_good_cause";
const RENT_HOURS = "How many hours a week do you spend managing the rented-out property? If several of you do it, give the hours of whoever does the most. If it varies, an average week is enough.";
const MANAGED =
  "In Colorado, rent from a property that somebody in the household manages for 20 hours a week or more counts as earnings, after its costs, and this calculation doesn't include that. The county can work out the amount.";

describe("a month's pay", () => {
  const NUMBERS: Array<[string, string, string, string]> = [[CO, "Colorado", "4.3", "2.15"], [CA, "California", "4.33", "2.167"], [NY, "New York", "4.333333", "2.166666"]];

  it("is worked out with the State's own number of weeks", () => {
    expect(PAY_TO_MONTH).toEqual(Object.fromEntries(NUMBERS.map(([slug, , week, twoWeeks]) => [slug, [week, twoWeeks]])));
    for (const [, state, week, twoWeeks] of NUMBERS) expect(buildSystemPrompt()).toContain(`in ${state} times ${week}, or ${twoWeeks}`);
    expect(buildSystemPrompt()).toContain("unless the user says that the job starts or ends in that month");
    for (const [state, weekly, biweekly] of [["Colorado", "$2,150", "$2,150"], ["California", "$2,165", "$2,167"], ["New York", "$2,166.67", "$2,166.67"]]) {
      const check = (claim: string, pay: string) => checkGrounding(claim, [], `In ${state} I make ${pay}.`).grounded;
      expect(check(weekly, "$500 a week"), state).toBe(true);
      expect(check(biweekly, "$1,000 every two weeks"), state).toBe(true);
      expect(check(weekly, "$500 every two weeks"), state).toBe(false);
      expect(check(biweekly, "$1,000 weekly"), state).toBe(false);
      expect(check(weekly, "$500 a month"), state).toBe(false);
      expect(check("$500", "$500 a month"), state).toBe(true);
      expect(check(weekly, "$500 weekly but expect only one check this month"), state).toBe(false);
      expect(check(state === "Colorado" ? "$2,165" : "$2,150", "$500 a week"), state).toBe(false);
    }
    expect(checkGrounding("$2,167", [], "In California I make $500 weekly.").invented).toEqual([2167]);
    expect(checkGrounding("$2,166.67", [], "In California I make $1,000 biweekly.").grounded).toBe(false);
    expect(checkGrounding("$2,078", [], "California, $16/hr for 30 hours a week.").grounded).toBe(true);
    expect(checkGrounding("$2,080", [], "California, $16/hr for 30 hours a week.").grounded).toBe(false);
  });

  it("sets the application-month facts for a 60th birthday and an excluded pupil's 18th birthday", () => {
    const prompt = buildSystemPrompt();
    expect(prompt).toContain("turns 60 by the end of the application month, set \`snap_member_is_elderly_or_disabled\` true");
    expect(prompt).toContain("If an excluded pupil turns 18 this month, leave out the pupil's pay through this month. Count it starting next month.");
  });
});

describe.skipIf(!engineAvailable())("facts that count only together with another one, on the compiled rules", () => {
  type Result = { kind?: string; error?: string; value?: unknown; hint?: string; taken_as_given?: Given; outputs?: Array<{ name: string; value: unknown }> };
  const context = { toolCallId: "snap-needs-test", messages: [] };
  const call = (program: string, facts: Facts, ...people: Facts[]) => ({
    program, period: SNAP_TEST_PERIOD, facts: { ...answers(program).facts, household_size: people.length, ...facts }, members: people.map((own) => ({ facts: own })),
  });
  const january = (...args: Parameters<typeof call>) => ({ ...call(...args), period: "2026-01" });
  const unanswered = (question: string): ChatTurn[] => [...ASKED, { role: "assistant", text: question }, { role: "user", text: "I don't know." }];
  const missing = (question: string) => `Axiom can't give an amount without this: ${question}`;
  const office = "If you don't know, your State's SNAP office can work it out.";
  const compute = async (args: ReturnType<typeof call>, tools = createTools()) => (await tools.compute.execute!(args, context)) as Result;
  const lookup = async (output: string, args: ReturnType<typeof call>, tools = createTools()) => (await tools.lookup_value.execute!({ ...args, output }, context)) as Result;
  /** The benefit, or the kind of what stands in its place. */
  const said = (result: Result) => result.kind ?? result.outputs?.find(({ name }) => name === "snap_benefit")?.value;
  /** What the visitor reads after these results if the assistant adds only this. */
  const read = async (results: Array<{ args: object; result: object }>, text = "Here is the result.", visitor = "How much SNAP?") => {
    const parts = [...results.map((one) => ({ type: "tool-result", toolName: "compute", ...one })), { type: "step-finish", finishReason: "tool-calls" }, { type: "text-delta", textDelta: text }, { type: "step-finish", finishReason: "stop" }, { type: "finish" }];
    const stream = answerStream([{ role: "user", text: visitor }])({ tools: {}, stopStream() {} } as never) as unknown as TransformStream<object, { type: string; textDelta?: string }>;
    let all = "";
    for await (const part of convertArrayToReadableStream<object>(parts).pipeThrough(stream) as unknown as AsyncIterable<{ type: string; textDelta?: string }>) if (part.type === "text-delta") all += part.textDelta;
    return all;
  };

  describe("rent in Colorado", () => {
    const owner: Facts = { member_age: 40, member_is_us_citizen: true };
    const rent = (gross: number, costs: number, hours: number, more: Facts = {}): Facts => ({ [RENT]: gross, [COSTS]: costs, [MANAGING]: hours, ...more });
    const MONTHS = "snap_abawd_countable_months_in_three_year_period";

    it("stops the calculation from 20 hours of managing on, whatever else is stated", async () => {
      for (const more of [{}, { [EARNED]: 600 }, { [EARNED]: 5000 }, { [EARNED]: 0 }] as Facts[]) for (const own of [owner, { ...owner, [GAVE_UP]: true }, { ...owner, [MONTHS]: 5 }, { ...owner, member_weekly_wages: 200 }, { ...owner, member_is_us_citizen: false }] as Facts[]) {
        const args = call(CO, rent(1000, 400, 20, more), own);
        const stopped = await compute(args, createTools(undefined, ASKED));
        expect(stopped, JSON.stringify([more, own])).toMatchObject({ kind: "member_cannot_get_snap", error: MANAGED, hint: expect.stringContaining("Don't ask for a total") });
        expect(await read([{ args, result: stopped }], "You'd get $216.")).toBe(MANAGED);
        for (const name of ["snap_benefit", "snap_eligible", "snap_net_income"]) expect(await lookup(name, args, createTools(undefined, ASKED)), name).toMatchObject({ error: MANAGED });
      }
      expect(await compute(call(CO, rent(1000, 400, 24), owner, owner))).toMatchObject({ kind: "member_cannot_get_snap", error: MANAGED });
      // Also for the rest of the answer.
      const tools = createTools(undefined, ASKED);
      expect(await compute(call(CO, rent(1000, 400, 20), owner), tools)).toMatchObject({ error: MANAGED });
      for (const facts of [{ [RENT]: 1000, [COSTS]: 400, [EARNED]: 600 }, { [EARNED]: 600 }, rent(1000, 400, 10)]) expect(said(await compute(call(CO, facts, owner), tools)), JSON.stringify(facts)).toBe("member_cannot_get_snap");
      expect((await lookup("snap_maximum_allotment", call(CO, rent(1000, 400, 22), owner))).value).toBe(298);
    }, 60_000);

    it("is other income under 20 hours", async () => {
      // By hand: $600 less $209 is $391, $298 less $118.
      for (const [facts, amount] of [[rent(1000, 400, 0), 180], [rent(1000, 400, 19), 180], [rent(1000, 400, 19.5), 180], [rent(1000, 400, 19.99), 180], [{ [MANAGING]: 22 }, 298]] as Array<[Facts, number]>) {
        expect(said(await compute(call(CO, facts, owner), createTools(undefined, ASKED))), JSON.stringify(facts)).toBe(amount);
      }
    }, 60_000);

    it("asks for the hours where they aren't stated", async () => {
      for (const [facts, own] of [[{ [COSTS]: 400 }, {}], [{}, {}], [{ [COSTS]: 400, [EARNED]: 600 }, {}], [{ [MANAGING]: "" }, {}], [{}, { [GAVE_UP]: true }], [{}, { [MONTHS]: 5 }]] as Array<[Facts, Facts]>) {
        const args = call(CO, { [RENT]: 1000, ...facts }, { ...owner, ...own });
        const tools = createTools(undefined, ASKED);
        const asked = await compute(args, tools);
        expect(asked, JSON.stringify([facts, own])).toMatchObject({ kind: "fact_missing", error: RENT_HOURS });
        expect(asked.hint).toContain(MANAGING);
        expect(await read([{ args, result: asked }], "You'd get $180.")).toBe(RENT_HOURS);
        expect(said(await compute(call(CO, { ...args.facts, [MANAGING]: 0 }, { ...owner, ...own }), tools))).toBe("fact_missing");
      }
      const working = { ...owner, member_weekly_wages: 200 };
      expect(await compute(call(CO, { [RENT]: 1000 }, working))).toMatchObject({ error: MONTHS_EARNINGS });
      expect(await compute(call(CO, { [RENT]: 1000, [COSTS]: 400, [EARNED]: 600 }, working))).toMatchObject({ error: RENT_HOURS });
      // Where they change nothing, nobody is asked: $200 of rent leaves $298 either way.
      expect(said(await compute(call(CO, { [RENT]: 200 }, owner), createTools(undefined, ASKED)))).toBe(298);
      expect(said(await compute(call(CO, { [RENT]: 1000 }, { ...owner, member_is_us_citizen: false }), createTools(undefined, ASKED)))).toBe(0);
    }, 60_000);
  });

  describe("medical costs in Colorado", () => {
    const older: Facts = { member_age: 70, member_is_us_citizen: true, snap_member_is_elderly_or_disabled: true };
    const younger: Facts = { member_age: 40, member_is_us_citizen: true };
    const bills = (amount: number, more: Facts = {}): Facts => ({ other_gain_or_benefit_payments: 1000, total_medical_expenses: amount, ...more });
    const COSTS_LIKE_THESE = "For verified medical costs of this size, of somebody who is 60 or over or disabled, Colorado has a standard medical deduction. I can't count it in the benefit yet, so ";
    const STANDARD = `${COSTS_LIKE_THESE}I can't give you an amount. Your county SNAP office can.`;
    const FIGURE = `${COSTS_LIKE_THESE}I leave out the figures that change with it. The amount of SNAP is the same either way.`;

    it("gives no amount where the State's standard deduction would change it", async () => {
      // By hand, without shelter costs: $1,000 less $209 is $791, and less the costs over $35 from $200 on; $298 less 30 percent of it.
      for (const [facts, people, wanted] of [
        [bills(0), [older], 60], [bills(35), [older], 60], [bills(36), [older], null], [bills(100), [older], null], [bills(165), [older], null], [bills(199), [older], null], [bills(200), [older], 110],
        // The rules read whole dollars. From the first cent above $35 on the State's deduction counts; $199.99 is $200 for them, and a cent above $200 changes nothing.
        [bills(34.99), [older], 60], [bills(35.01), [older], null], [bills(199.49), [older], null], [bills(199.99), [older], 110], [bills(200.01), [older], 110],
        [bills(400), [older], 170],
        [bills(100), [younger], 60], [bills(100), [younger, older], null], [bills(100, { other_gain_or_benefit_payments: 200 }), [older], 298],
      ] as Array<[Facts, Facts[], number | null]>) {
        const args = call(CO, facts, ...people);
        const result = await compute(args, createTools(undefined, ASKED));
        expect(said(result), JSON.stringify([facts, people.length])).toBe(wanted ?? "member_cannot_get_snap");
        if (wanted !== null) continue;
        expect(result.error).toBe(STANDARD);
        expect(await read([{ args, result }], "You'd get $80.")).toBe(STANDARD);
      }
    }, 60_000);

    it("gives no figure in its place, and the State's deduction itself", async () => {
      for (const facts of [bills(100), bills(100, { household_shelter_costs_incurred: 700 })]) {
        const args = call(CO, facts, older);
        for (const name of ["snap_benefit", "snap_monthly_allotment", "snap_regular_month_allotment", "snap_allotment_before_minimum", "snap_net_income", "snap_net_income_pre_shelter", "snap_net_income_for_allotment", "snap_household_food_contribution", "snap_net_monthly_income", "snap_excess_medical_deduction_for_net_income"]) {
          expect(await lookup(name, args, createTools(undefined, ASKED)), name).toMatchObject({ kind: "member_cannot_get_snap", error: STANDARD });
        }
        // The household's own costs, and what of them goes beyond $35.
        for (const [name, value] of [["medical_deduction", 165], ["snap_total_medical_expenses", 100], ["medical_excess", 65]] as const) expect((await lookup(name, args, createTools(undefined, ASKED))).value, name).toBe(value);
      }
      // The most for one person either way: only what rests on the costs is left out.
      const most = call(CO, bills(100, { other_gain_or_benefit_payments: 200 }), older);
      const figure = await lookup("snap_excess_medical_deduction_for_net_income", most, createTools(undefined, ASKED));
      expect([figure.error, figure.kind]).toEqual([FIGURE, undefined]);
      expect(said(await compute(most, createTools(undefined, ASKED)))).toBe(298);
      expect((await lookup("snap_regular_month_allotment", most, createTools(undefined, ASKED))).value).toBe(298);
    }, 60_000);

    it("waits for the hours of managing where it matters only with them", async () => {
      // By hand: $1,350 less $209 is $1,141, and 30 percent of that is more than $298, with and without the costs. So it's the least, $24, unless the rent counts as earnings.
      const renting = (more: Facts) => call(CO, { [RENT]: 1350, total_medical_expenses: 100, ...more }, older);
      expect(await compute(renting({}), createTools(undefined, ASKED))).toMatchObject({ kind: "fact_missing", error: RENT_HOURS });
      expect(said(await compute(renting({ [MANAGING]: 0 }), createTools(undefined, ASKED)))).toBe(24);
      // With less rent the costs matter whatever the hours are.
      expect(await compute(renting({ [RENT]: 900 }), createTools(undefined, ASKED))).toMatchObject({ kind: "member_cannot_get_snap", error: STANDARD });
    }, 60_000);

    it("stands beside two values for land", async () => {
      const land: Facts = { real_property_county_assessor_actual_value: 2000, real_property_current_assessed_valuation: 150 };
      expect(await compute(call(CO, bills(100, land), older), createTools(undefined, ASKED))).toMatchObject({ kind: "member_cannot_get_snap", error: STANDARD });
      expect(said(await compute(call(CO, bills(300, land), older), createTools(undefined, ASKED)))).toBe(140);
    }, 60_000);

    it("keeps independent results on the same tools in sequence and in parallel", async () => {
      const args = call(CO, bills(100, { household_pays_electricity_utility_cost: true, household_pays_water_utility_cost: true }), older);
      const son = call(CO, { other_gain_or_benefit_payments: 600 }, younger);
      for (const parallel of [false, true]) {
        const tools = createTools(undefined, ASKED);
        const first = compute(args, tools);
        if (!parallel) await first;
        const look = async (output: string) => ({ toolName: "lookup_value", args: { ...args, output }, result: await lookup(output, args, tools) });
        const [refused, another, table, excess, count] = await Promise.all([
          first, compute(son, tools), look("snap_standard_deduction"), look("medical_excess"), look("snap_non_heating_cooling_utility_expense_count"),
        ]);
        expect([refused.error, said(another), table.result.value, excess.result.value, count.result.value]).toEqual([STANDARD, 180, 209, 65, 2]);
        const mixed = await read([{ args, result: refused }, { args: son, result: another }, table, excess, count], "You both get $180. You'd get $80.");
        const label = "Colorado, 1 person, age 70 (2026-10) — ";
        const warning = (another as { applied?: { disclosures: string[] } }).applied?.disclosures.find((text) => text.includes("FY2026 standards"));
        expect(warning).toContain("FY2027");
        expect(mixed.split("\n\n").sort()).toEqual([
          STANDARD, "Colorado, 1 person, age 40 (2026-10) — SNAP benefit is $180 a month.", "Colorado, 1 person, age 40 (2026-10) — SNAP eligible is yes.",
          label + "SNAP standard deduction is $209 a month.", label + "Medical excess is $65 a month.", label + "SNAP non heating cooling utility expense count is 2.", warning, fullMonthNotice(CO),
        ].sort());
      }
    }, 60_000);

    it("holds for the rest of the answer, and goes before a question", async () => {
      const tools = createTools(undefined, ASKED);
      for (const facts of [bills(100), bills(0), bills(400), { other_gain_or_benefit_payments: 1000 }]) expect(await compute(call(CO, facts, older), tools)).toMatchObject({ kind: "member_cannot_get_snap", error: STANDARD });
      expect(await compute(call(CO, { other_gain_or_benefit_payments: 1000, total_medical_expenses: 100 }, older, { ...younger, member_weekly_wages: 200 }))).toMatchObject({ error: STANDARD });
    }, 60_000);
  });

  describe("a week's pay without the month's earnings", () => {
    const adult: Facts = { member_age: 30, member_is_us_citizen: true };
    const WEEKLY = ["member_weekly_wages", "student_self_employment_weekly_earnings"];
    const earned = (slug: string) => (slug === CO ? EARNED : "snap_gross_monthly_earned_income");

    it.each([CA, CO, NY])("asks for them in %s, for one person and for two", async (slug) => {
      const pay = { member_weekly_wages: 280 };
      for (const people of [[{ ...adult, ...pay }], [adult, { ...adult, ...pay }]]) {
        const tools = createTools(undefined, ASKED);
        const asked = await compute(call(slug, {}, ...people), tools);
        expect(asked).toMatchObject({ kind: "fact_missing", error: MONTHS_EARNINGS });
        expect(asked.hint).toContain(earned(slug));
        expect(asked.hint).toContain("unless the user says that the job starts or ends in that month: then send the pay that they expect in it.");
        expect(asked.hint).toContain("Count it starting next month.");
        expect(asked.hint).toContain(`by the week counts times ${PAY_TO_MONTH[slug][0]}, and pay every two weeks times ${PAY_TO_MONTH[slug][1]}.`);
        expect(asked.hint).toContain("0 if it makes a loss, except for a farm that takes in $1,000 or more a year. Then say");
        // It stands until the visitor answers.
        expect(said(await compute(call(slug, { [earned(slug)]: 1204 }, ...people), tools))).toBe("fact_missing");
        expect(await read([{ args: call(slug, {}, ...people), result: asked }], "You'd get $298.")).toBe(MONTHS_EARNINGS);
        expect(await lookup("snap_benefit", call(slug, {}, ...people))).toMatchObject({ error: MONTHS_EARNINGS });
      }
      // Stated for the household, it's the same.
      expect(said(await compute(call(slug, pay, adult)))).toBe("fact_missing");
    }, 60_000);

    it.each([CA, CO, NY])("gives the amount in %s once they're stated, 0 too, and says so", async (slug) => {
      const [with280, pupil] = [{ ...adult, member_weekly_wages: 280 }, { member_age: 16, member_is_us_citizen: true, member_weekly_wages: 90 }];
      // By hand: $1,204 less 20% and $209 is $754.20, and 30% of it is $226.26: $298 less $227.
      const right = await compute(call(slug, { [earned(slug)]: 1204 }, with280));
      expect(said(right)).toBe(71);
      expect(right.taken_as_given!.facts).toContain("$1,204 a month in earnings");
      const none = await compute(call(slug, { [earned(slug)]: 0 }, adult, pupil));
      expect(said(none)).toBe(546);
      expect(none.taken_as_given!.facts).toContain("none of the weekly pay counted as income");
      expect(none.taken_as_given!.facts).not.toMatch(/no [^,]*earnings/);
      expect((await compute(call(slug, {}, adult))).taken_as_given!.facts).toMatch(/no earnings/);
    }, 60_000);

    it("comes after what the rules can't settle, and that doesn't stay for the rest of the answer", async () => {
      const own = { ...adult, member_weekly_wages: 100, snap_abawd_countable_months_in_three_year_period: 3 };
      const tools = createTools(undefined, ASKED);
      expect(await compute(call(NY, {}, own), tools)).toMatchObject({ kind: "snap_not_determined" });
      // By hand: $433 less 20% and $209 is $137.40, $298 less $42.
      expect(said(await compute(call(NY, { [earned(NY)]: 433 }, { ...own, snap_abawd_countable_months_in_three_year_period: 2 }), tools))).toBe(256);
    }, 60_000);

    it("uses the engine with the facts for both application-month birthdays", async () => {
      const older = { ...adult, member_age: 59, snap_member_is_elderly_or_disabled: true };
      expect((await lookup("snap_household_has_elderly_or_disabled_member", january(NY, {}, older))).value).toBe("holds");
      // A pupil turns 18 in January. Only the parent's $1,000 counts until February.
      const pupil = { ...adult, member_age: 18 };
      const wages = (pay: number) => ({ [earned(NY)]: pay });
      expect(said(await compute(january(NY, wages(1000), adult, pupil)))).toBe(368);
      expect(said(await compute({ ...call(NY, wages(1500), adult, pupil), period: "2026-02" }))).toBe(248);
    }, 60_000);

    it("asks where earnings of any size bring New York's higher income limit", async () => {
      // 7 U.S.C. 2014(c); $1,750 of other income is over 130% of the poverty line and under 150%.
      const other = { snap_total_monthly_unearned_income: 1750 };
      for (const pay of WEEKLY) expect(await compute(call(NY, other, { ...adult, [pay]: 40 })), pay).toMatchObject({ error: MONTHS_EARNINGS });
      expect(said(await compute(call(NY, { ...other, [earned(NY)]: 173 }, { ...adult, member_weekly_wages: 40 })))).toBe(24);
      expect(said(await compute(call(NY, other, adult)))).toBe(0);
    }, 60_000);

    it("asks in New York where only small earnings bring an amount", async () => {
      // $2,350 is over the limit without earnings, and so is $2,350 with all of the pay. With the parent's $173 alone it isn't.
      const [other, parent, pupil] = [{ snap_total_monthly_unearned_income: 2350 }, { ...adult, member_weekly_wages: 40 }, { member_age: 16, member_is_us_citizen: true, member_weekly_wages: 100 }];
      for (const month of [undefined, 607]) expect(said(await compute(call(NY, { ...other, ...(month && { [earned(NY)]: month }) }, parent, pupil)))).toBe(month ? 0 : "fact_missing");
      expect(said(await compute(call(NY, { ...other, [earned(NY)]: 0 }, parent, pupil)))).toBe(0);
      expect(said(await compute(call(NY, { ...other, [earned(NY)]: 173 }, parent, pupil)))).toBe(24);
    }, 60_000);

    it.each([CA, CO, NY])("adds up what two people earn, and asks about a pupil's pay too, in %s", async (slug) => {
      const pupil = { member_age: 16, member_is_us_citizen: true, member_weekly_wages: 90 };
      // For two people $546 falls once $209 and 20% leave something: neither $50 a week does it alone.
      const each = { ...adult, member_weekly_wages: 50 };
      expect(said(await compute(call(slug, {}, each, adult)))).toBe(546);
      expect(said(await compute(call(slug, {}, each, each)))).toBe("fact_missing");
      // Among the household's facts it can be what each of them earns.
      expect(await compute(january(slug, { member_weekly_wages: 50 }, adult, adult))).toMatchObject({ kind: "fact_missing", error: MONTHS_EARNINGS });
      expect(await compute(call(slug, {}, adult, pupil))).toMatchObject({ kind: "fact_missing", error: MONTHS_EARNINGS });
      expect((await compute(call(slug, {}, adult, pupil))).hint).toContain("a pupil under 18");
    }, 60_000);

    it("asks separately from California's question on energy assistance", async () => {
      // With $1,100 of other income each of the two changes the amount by itself.
      const older = { member_age: 70, member_is_us_citizen: true, snap_member_is_elderly_or_disabled: true, member_weekly_wages: 100 };
      const facts = { household_shelter_costs_incurred: 700, snap_total_monthly_unearned_income: 1100 };
      const asked = await compute(call(CA, facts, older));
      expect(asked).toMatchObject({ kind: "energy_aid_missing", error: ENERGY_AID_QUESTION });
      expect(asked.hint).toContain("household_received_energy_assistance_payment_over_20_dollars");
      expect((await compute(call(CA, { ...facts, household_has_heating_and_cooling_costs_separate_from_rent_or_mortgage: true }, older))).error).toBe(MONTHS_EARNINGS);
    }, 60_000);

    it("marks only the unanswered questions and names the office once", async () => {
      const older = { ...adult, member_age: 70, snap_member_is_elderly_or_disabled: true };
      const facts = { household_shelter_costs_incurred: 700, snap_total_monthly_unearned_income: 1100 };
      const first = await compute(january(CA, facts, older), createTools(undefined, ASKED));
      expect(first).toMatchObject({ kind: "energy_aid_missing", error: ENERGY_AID_QUESTION });
      const chat = unanswered(first.error!);
      const args = january(CA, facts, { ...older, member_weekly_wages: 100 });
      const second = await compute(args, createTools(undefined, chat));
      expect(second.error).toBe(`${missing(ENERGY_AID_QUESTION)} ${office}`);
      expect(await read([{ args, result: second }])).toBe(second.error!);
      const third = await compute(args, createTools(undefined, [...chat, { role: "assistant", text: second.error! }, { role: "user", text: "Still unsure." }]));
      expect(third.error).toBe(`${missing(ENERGY_AID_QUESTION)} ${office}`);
    }, 60_000);

    it("recognizes a user's no to energy assistance, including a fuel program", async () => {
      const args = january(CA, { household_shelter_costs_incurred: 800, snap_total_monthly_unearned_income: 1200, [ENERGY_AID]: false }, { member_age: 70, snap_member_is_elderly_or_disabled: true });
      expect((await compute(args, createTools(undefined, ASKED))).error).toBe(ENERGY_AID_QUESTION);
      for (const words of ["LIHEAP", "energy assistance", "a heating program", "a fuel program"]) {
        const tools = createTools(undefined, [...ASKED, { role: "user", text: `I get no help from ${words}.` }]);
        expect(said(await compute(args, tools)), words).toBe(92);
      }
    }, 60_000);

    it("uses the State's multiplier in the weekly comparison", async () => {
      // $60.50 gives $260.15 in Colorado, $261.97 in California and $262.17 in New York.
      // Only Colorado has nothing left after the deductions. At $61 all three have something left.
      for (const slug of [CA, CO, NY]) for (const [pay, wanted] of [[60, 298], [60.25, 298], [60.5, slug === CO ? 298 : "fact_missing"], [61, "fact_missing"]] as Array<[number, unknown]>) expect(said(await compute(call(slug, {}, { ...adult, student_self_employment_weekly_earnings: pay }))), `${slug} ${pay}`).toBe(wanted);
    }, 60_000);

    it("asks nothing where they'd change nothing", async () => {
      for (const slug of [CA, CO, NY]) {
        expect(said(await compute(call(slug, {}, { ...adult, member_weekly_wages: 40 })))).toBe(298);
        expect((await lookup("snap_maximum_allotment", call(slug, {}, { ...adult, member_weekly_wages: 280 }))).value).toBe(298);
      }
    }, 60_000);

    it("asks at once for what matters only beside them", async () => {
      // California's heating allowance decides nothing without an income.
      const older = { member_age: 70, member_is_us_citizen: true, snap_member_is_elderly_or_disabled: true, member_weekly_wages: 280 };
      expect((await compute(call(CA, { household_shelter_costs_incurred: 700 }, older))).error).toBe(ENERGY_AID_QUESTION);
      expect((await compute(call(NY, { household_shelter_costs_incurred: 700 }, older))).error).toBe(MONTHS_EARNINGS);
    }, 60_000);

    it("counts a student's own business", async () => {
      const student = { ...adult, enrolled_in_college_or_university_degree_program: true, enrolled_at_least_half_time: true, student_self_employment_hours_per_week: 25, student_self_employment_weekly_earnings: 300 };
      for (const slug of [CA, CO, NY]) expect(await compute(call(slug, {}, student))).toMatchObject({ error: MONTHS_EARNINGS });
    }, 60_000);
  });

  describe("somebody who gave up a job", () => {
    const quit: Facts = { member_age: 40, member_is_us_citizen: true, [GAVE_UP]: true };
    const month = (slug: string, pay: number): Facts => ({ [slug === CO ? EARNED : "snap_gross_monthly_earned_income"]: pay });
    const MONTHS = "snap_abawd_countable_months_in_three_year_period";

    it.each([CA, CO, NY])("is asked for a week's pay in %s from $870 a month on", async (slug) => {
      for (const pay of [1200, 900, 870]) for (const own of [quit, { ...quit, member_weekly_wages: "" }, { ...quit, [MONTHS]: 5 }, { ...quit, member_weekly_work_hours: 25 }] as Facts[]) {
        const tools = createTools(undefined, ASKED);
        const args = call(slug, month(slug, pay), own);
        const asked = await compute(args, tools);
        expect(asked, `${pay} ${JSON.stringify(own)}`).toMatchObject({ kind: "fact_missing", error: WEEKS_PAY });
        for (const name of ["snap_benefit", "snap_member_general_work_requirement_eligible"]) expect(await lookup(name, args), name).toMatchObject({ kind: "fact_missing", error: WEEKS_PAY });
        expect(await read([{ args, result: asked }], "You'd get $0.")).toBe(WEEKS_PAY);
      }
      // Of the one person, among the household's facts.
      const { members: _members, ...alone } = call(slug, { ...month(slug, 1200), ...quit });
      expect(said(await compute({ ...alone, facts: { ...alone.facts, household_size: 1 } } as never))).toBe("fact_missing");
      // What the week's pay doesn't touch stays, and the rule is met with it.
      expect((await lookup("snap_student_enrollment_status_active", call(slug, month(slug, 1200), quit))).value).toBe("not_holds");
      expect((await lookup("snap_member_general_work_requirement_eligible", call(slug, month(slug, 1200), { ...quit, member_weekly_wages: 277 }))).value).toBe("holds");
      // By hand: $1,200 less 20% and $209 is $751, and 30% of it is $225.30: $298 less $226.
      expect(said(await compute(call(slug, month(slug, 1200), { ...quit, member_weekly_wages: 277 })))).toBe(72);
      expect(said(await compute(call(slug, month(slug, 1200), { ...quit, member_weekly_wages: 200 })))).toBe(0);
    }, 60_000);

    it("stays open in Colorado over the limits that the program holds, as for anybody else", async () => {
      // $1,696 is 130% of the poverty line for one person.
      const over = /Colorado has a higher income limit/;
      for (const facts of [month(CO, 1700), month(CO, 2600), { ...month(CO, 1200), liquid_resource_current_redemption_rate: 5000 }] as Facts[]) {
        for (const own of [quit, { ...quit, member_weekly_wages: 392 }]) expect(await compute(call(CO, facts, own)), JSON.stringify([facts, own])).toMatchObject({ kind: "snap_not_determined", error: expect.stringMatching(over) });
        expect(said(await compute(call(CO, facts, { ...quit, member_weekly_wages: 200 })))).toBe(0);
      }
      expect(said(await compute(call(CO, month(CO, 1696), quit)))).toBe("fact_missing");
      // Over Colorado's own limit too, $2,610 for one person, there's no amount either way.
      const { [GAVE_UP]: _quit, ...person } = quit;
      for (const own of [quit, { ...person, [MONTHS]: 5 }]) for (const [pay, wanted] of [[2610, "snap_not_determined"], [2611, 0], [5000, 0]] as Array<[number, unknown]>) expect(said(await compute(call(CO, month(CO, pay), own))), `${pay} ${JSON.stringify(own)}`).toBe(wanted);
      expect(said(await compute(call(CO, month(CO, 5000), person)))).toBe("snap_not_determined");
      // Somebody of 60 or over or disabled has no such limit (7 CFR 273.9(a)).
      const facts = { other_gain_or_benefit_payments: 2700, household_shelter_costs_incurred: 2200 };
      expect(said(await compute(call(CO, facts, { ...person, [MONTHS]: 5 })))).toBe(0);
      expect(said(await compute(call(CO, facts, { ...person, [MONTHS]: 5, snap_member_is_elderly_or_disabled: true })))).toBe("snap_not_determined");
      for (const slug of [CA, NY]) expect(said(await compute(call(slug, month(slug, 1700), quit))), slug).toBe("fact_missing");
    }, 60_000);

    it.each([CA, CO, NY])("gets the rules' answer in %s where a week's pay changes nothing", async (slug) => {
      for (const [pay, own, wanted] of [
        [869.99, quit, 0], [0, quit, 0], [1200, { ...quit, member_weekly_work_hours: 0 }, 0], [1200, { ...quit, member_weekly_work_hours: 30 }, 72], [1200, { ...quit, member_responsible_for_dependent_child_under_six_or_incapacitated_person: true }, 72],
        [1200, { ...quit, member_is_us_citizen: false }, 0], [1200, { ...quit, [GAVE_UP]: false }, 72],
      ] as Array<[number, Facts, number]>) expect(said(await compute(call(slug, month(slug, pay), own))), `${pay} ${JSON.stringify(own)}`).toBe(wanted);
      expect(said(await compute(call(slug, {}, quit)))).toBe(0);
      // The question belongs to a job that was given up, and to no other duty.
      const { [GAVE_UP]: _quit, ...person } = quit;
      for (const duty of ["member_accepted_bona_fide_suitable_employment_offer_if_offered", "member_registered_for_work_or_registered_by_state", "member_participated_in_snap_et_if_assigned"]) {
        expect(said(await compute(call(slug, month(slug, 1200), { ...person, [duty]: false }))), duty).toBe(0);
      }
      // Beside a second person the app gives no amount.
      expect(said(await compute(call(slug, month(slug, 1200), quit, { member_age: 40, member_is_us_citizen: true })))).toBe("member_cannot_get_snap");
    }, 60_000);
  });

  describe("one person's hours and pay", () => {
    const MONTHS = "snap_abawd_countable_months_in_three_year_period";
    const OWN = "student_self_employment_weekly_earnings";
    const HOURS_OF_WORK = "How many hours a week does this person work, and is that in a job or in a business of their own? If it varies, say how many hours it is in the whole month.";
    const adult: Facts = { member_age: 40, member_is_us_citizen: true, [MONTHS]: 5 };
    const student: Facts = { member_age: 21, member_is_us_citizen: true, enrolled_in_college_or_university_degree_program: true, enrolled_at_least_half_time: true };
    const month = (slug: string, pay: number): Facts => ({ [slug === CO ? EARNED : "snap_gross_monthly_earned_income"]: pay });

    it.each([CA, CO, NY])("%s leaves a student's exemption open after a quit", async (slug) => {
      for (const more of [{}, { student_self_employment_hours_per_week: 20 }] as Facts[]) {
        const args = january(slug, month(slug, 433), { ...student, [GAVE_UP]: true, ...more });
        expect(await compute(args)).toMatchObject({ kind: "snap_not_determined", error: expect.stringContaining("Axiom can't tell yet") });
      }
      // Also where every hour is stated. Whom the student rule leaves out gets the rules' $0.
      const quit = { ...student, [GAVE_UP]: true, member_weekly_work_hours: 25 };
      for (const [pay, more] of [[860, { student_self_employment_hours_per_week: 20, [OWN]: 200 }], [624, { student_paid_employment_hours_per_week: 20 }]] as Array<[number, Facts]>) {
        expect(await compute(january(slug, month(slug, pay), { ...quit, ...more })), JSON.stringify(more)).toMatchObject({ kind: "snap_not_determined", error: expect.stringContaining("students who gave up a job or cut their hours") });
      }
      expect(said(await compute(january(slug, month(slug, 433), { ...quit, member_weekly_work_hours: 10, student_paid_employment_hours_per_week: 10, student_self_employment_hours_per_week: 0 })))).toBe(0);
      // Where the month's earnings can mean $217.50 a week, the question on the week's pay comes first, and its answer counts.
      const paid = { ...quit, student_paid_employment_hours_per_week: 20 };
      expect(await compute(january(slug, month(slug, 1200), paid))).toMatchObject({ kind: "fact_missing", error: expect.stringContaining("earn in a week") });
      expect(said(await compute(january(slug, month(slug, 1200), { ...paid, member_weekly_wages: 277 })))).toBe(72);
    }, 60_000);

    it.each([CA, CO, NY])("%s counts only possible business hours beside stated job hours", async (slug) => {
      for (const job of [0, 10]) {
        const own = { ...student, student_paid_employment_hours_per_week: job };
        for (const facts of [{}, month(slug, 433)]) expect(said(await compute(january(slug, facts, { ...own, [OWN]: 100 })))).toBe(0);
        expect((await compute(january(slug, {}, { ...own, [OWN]: 145 }))).error).toBe(MONTHS_EARNINGS);
        expect((await compute(january(slug, month(slug, 624), { ...own, [OWN]: 145 }))).error).toBe(HOURS_OF_WORK);
        expect(said(await compute(january(slug, month(slug, 624), { ...own, member_weekly_work_hours: job + 19, [OWN]: 145 })))).toBe(0);
      }
    }, 60_000);

    it.each([CA, CO, NY])("%s distinguishes monthly earnings from a business's weekly pay after five months", async (slug) => {
      expect(said(await compute(january(slug, month(slug, 869), adult)))).toBe(0);
      expect(await compute(january(slug, month(slug, 870), adult))).toMatchObject({ kind: "fact_missing", error: WEEKS_PAY });
      expect((await compute(january(slug, month(slug, 869), { ...adult, [OWN]: 217.49 }))).error).toBe(HOURS_OF_WORK);
      // The pay of a job beside it counts too, and enough of it alone gets the rules' own answer.
      expect((await compute(january(slug, month(slug, 869), { ...adult, member_weekly_wages: 67.49, [OWN]: 150 }))).error).toBe(HOURS_OF_WORK);
      expect(said(await compute(january(slug, month(slug, 1591), { ...adult, member_weekly_wages: 217.50, [OWN]: 150 })))).toBe(24);
      for (const [pay, wages] of [[217.50], [250], [225, 0], [150, 67.50], [150, 100]] as Array<[number, number?]>) for (const more of [{}, { member_weekly_work_hours: 12 }, { member_weekly_work_hours: 0 }] as Facts[]) {
        for (const facts of [{}, month(slug, 943)]) {
          const result = await compute(january(slug, facts, { ...adult, [OWN]: pay, ...(wages !== undefined && { member_weekly_wages: wages }), ...more }));
          expect(result, JSON.stringify([pay, wages, more])).toMatchObject({ kind: "snap_not_determined", error: "Axiom can't tell yet whether this person can get SNAP: its rules on adults who earn $217.50 a week or more aren't complete. Your State's SNAP office can tell you." });
        }
      }
    }, 60_000);

    it("waits for the student's business pay after 'I don't know'", async () => {
      const own = { ...student, student_self_employment_hours_per_week: 20, federal_minimum_wage: 7.25 };
      const args = january(NY, month(NY, 433), own);
      const first = await compute(args, createTools(undefined, ASKED));
      const question = "How much does this person really earn in a week from the business, after its costs? If that varies, say how much it is in the whole month.";
      expect(first.error).toBe(question);
      const chat = unanswered(first.error!);
      const second = await lookup("snap_benefit", args, createTools(undefined, chat));
      expect(second).toMatchObject({ kind: "fact_missing", error: `${missing(question)} ${office}` });
      // The hint still names the fact, and leaves the answer to the visitor.
      expect(second.hint).toContain(`call again with it as \`${OWN}\``);
      expect(second.hint).toContain("If the user gives a whole month, send that divided by 4.3.");
      expect(second.hint).toContain("Don't answer it yourself");
      const answered = createTools(undefined, [...chat, { role: "assistant", text: second.error! }, { role: "user", text: "It's $145 a week." }]);
      expect(said(await compute(january(NY, month(NY, 433), { ...own, [OWN]: 145 }), answered))).toBe(256);
    }, 60_000);

    it.each([CA, CO, NY])("%s: the hours beside a business of one's own, after more than three months and for a student", async (slug) => {
      for (const own of [{ ...adult, [OWN]: 100 }, { ...student, [OWN]: 200 }] as Facts[]) {
        const facts = month(slug, 4.3 * Number(own[OWN]));
        expect(await compute(call(slug, facts, own)), JSON.stringify(own)).toMatchObject({ kind: "fact_missing", error: HOURS_OF_WORK });
        for (const name of ["snap_eligible", "snap_monthly_allotment", "snap_net_income"]) expect(await lookup(name, call(slug, facts, own)), name).toMatchObject({ kind: "fact_missing", error: HOURS_OF_WORK });
        // Once they're stated, the rules decide. By hand: $430 less 20% and $209 is $135, $298 less $41; $860 gives $479, $298 less $144.
        const hours = (n: number): Facts => ({ member_weekly_work_hours: n, student_self_employment_hours_per_week: n, student_paid_employment_hours_per_week: 0 });
        expect(said(await compute(call(slug, facts, { ...own, ...hours(20) })))).toBe(own[OWN] === 100 ? 257 : 154);
        expect(said(await compute(call(slug, facts, { ...own, ...hours(12) })))).toBe(0);
        // The month's earnings come first. The call with earnings above asks for hours.
        if (own[OWN] === 200) expect((await compute(call(slug, {}, own))).error).toBe(MONTHS_EARNINGS);
      }
      // With three months used the rules themselves leave it open, as without such pay.
      for (const own of [{ ...adult, [OWN]: 20, [MONTHS]: 3 }, { ...adult, [MONTHS]: 3 }] as Facts[]) expect(said(await compute(call(slug, {}, own))), JSON.stringify(own)).toBe("snap_not_determined");
      // Up to three months, without such pay, or with another exemption there's nothing to ask.
      const pay = month(slug, 430);
      for (const own of [{ ...adult, [OWN]: 100, [MONTHS]: 2 }, { ...adult, [OWN]: 100, member_is_pregnant: true }] as Facts[]) expect(said(await compute(call(slug, pay, own))), JSON.stringify(own)).toBeGreaterThan(200);
      expect(said(await compute(call(slug, pay, adult)))).toBe(0);
      expect(said(await compute(call(slug, pay, { ...adult, [OWN]: 100, member_voluntarily_quit_or_reduced_work_below_30_hours_without_good_cause: true })))).toBe(0);
    }, 60_000);

    it.each([CA, CO, NY])("%s: a disabled student who says that they can work isn't taken for unfit", async (slug) => {
      const [UNFIT, STUDENT, ILL, CERTIFIED] = ["member_physically_or_mentally_unfit_for_employment", "student_physically_or_mentally_unfit", "member_receives_blindness_or_disability_benefits", "member_medically_certified_physically_or_mentally_unfit_for_employment"];
      const brother: Facts = { member_age: 35, member_is_us_citizen: true };
      for (const illness of [{ [ILL]: true, snap_member_is_elderly_or_disabled: true }, { [CERTIFIED]: true }] as Facts[]) {
        const facts = { ...month(slug, 433), ...(slug === CA && { [ENERGY_AID]: false }) };
        // By hand: $433 less 20% and $209 is $137.40, and 30% of it is $42: $546 and $298 less that.
        // For one of several a disability doesn't say it, and a doctor's paper does.
        expect(said(await compute(january(slug, facts, brother, { ...student, ...illness })))).toBe(illness[CERTIFIED] ? 504 : "member_cannot_get_snap");
        expect(said(await compute(january(slug, facts, { ...student, ...illness })))).toBe(256);
        // The general rule and the students' rule have a name each for being unfit. A no to either says that the person can work.
        for (const no of [{ [UNFIT]: false }, { [STUDENT]: false }, { [UNFIT]: false, [STUDENT]: false }] as Facts[]) {
          const able = { ...student, ...illness, ...no };
          expect(said(await compute(january(slug, facts, brother, able))), JSON.stringify([illness, no])).toBe("member_cannot_get_snap");
          expect(await compute(january(slug, facts, { ...able, member_weekly_work_hours: 10 })), JSON.stringify([illness, no])).toMatchObject({ kind: "snap_not_determined", error: expect.stringContaining("students who are disabled and can work") });
        }
      }
    }, 60_000);

    it.each([CA, CO, NY])("%s: a student's hours in a job are asked for beside those in the business", async (slug) => {
      const [JOB, BUSINESS] = ["student_paid_employment_hours_per_week", "student_self_employment_hours_per_week"];
      const JOB_HOURS = "How many hours a week does this person work in a job, not counting the business of their own? If it varies, say how many hours it is in the whole month.";
      // By hand: $1,500 less 20% and $209 is $991. Rent of $1,000 over half of it is $504.50, and 30% of the rest is $146: $298 less that.
      const facts = { ...month(slug, 1500), household_shelter_costs_incurred: 1000 };
      for (const own of [{ [BUSINESS]: 20, [OWN]: 80, member_weekly_wages: 266 }, { [BUSINESS]: 20, [OWN]: 80 }, { [BUSINESS]: 5, [OWN]: 80, member_weekly_wages: 266 }, { [BUSINESS]: 5, member_weekly_wages: 266 }, { [BUSINESS]: 5 }] as Facts[]) {
        const args = (more: Facts) => january(slug, facts, { ...student, ...own, ...more });
        expect(await compute(args({})), JSON.stringify(own)).toMatchObject({ kind: "fact_missing", error: JOB_HOURS, hint: expect.stringContaining("with those in the business, as `member_abawd_monthly_work_hours`") });
        expect(said(await compute(args({ [JOB]: 20 }))), JSON.stringify(own)).toBe(152);
        for (const hours of [10, 0]) expect(said(await compute(args({ [JOB]: hours }))), JSON.stringify(own)).toBe(0);
      }
      // A business that meets the rule by itself needs no question, and neither does one that brings all the earnings.
      expect(said(await compute(january(slug, facts, { ...student, [BUSINESS]: 20, [OWN]: 145, member_weekly_wages: 201 })))).toBe(152);
      expect(said(await compute(january(slug, month(slug, 433), { ...student, [BUSINESS]: 20, [OWN]: 100 })))).toBe(0);
      expect(said(await compute(january(slug, month(slug, 400), { ...student, [BUSINESS]: 20, [OWN]: 80 })))).toBe(0);
      // A small job beside a larger business: only its weekly pay shows it.
      expect(await compute(january(slug, month(slug, 715), { ...student, [BUSINESS]: 5, [OWN]: 145, member_weekly_wages: 20 }))).toMatchObject({ kind: "fact_missing", error: JOB_HOURS });
      // Somebody who is unfit for work isn't asked for them: after a job given up the week's pay decides.
      const unfit = { ...student, member_medically_certified_physically_or_mentally_unfit_for_employment: true, [GAVE_UP]: true, [BUSINESS]: 20, [OWN]: 40 };
      expect(await compute(january(slug, month(slug, 1300), unfit))).toMatchObject({ error: WEEKS_PAY });
    }, 60_000);

    it.each([CA, CO, NY])("%s: 80 hours in the month are enough for the time limit, whatever the average week is", async (slug) => {
      const own = { ...adult, [OWN]: 100 };
      const asked = await compute(january(slug, month(slug, 433), own));
      expect(asked).toMatchObject({ kind: "fact_missing", error: HOURS_OF_WORK, hint: expect.stringContaining("`member_abawd_monthly_work_hours`") });
      expect(said(await compute(january(slug, month(slug, 433), { ...own, member_weekly_work_hours: 18, member_abawd_monthly_work_hours: 80 })))).toBe(256);
      expect(said(await compute(january(slug, month(slug, 433), { ...own, member_weekly_work_hours: 18, member_abawd_monthly_work_hours: 79 })))).toBe(0);
    }, 60_000);

    it.each([CA, CO, NY])("%s: the question stands until the visitor answers, and is the whole reply", async (slug) => {
      const tools = createTools(undefined, ASKED);
      const args = call(slug, month(slug, 900), student);
      const asked = await compute(args, tools);
      expect(asked).toMatchObject({ kind: "fact_missing", error: HOURS_OF_WORK });
      expect(said(await compute(call(slug, month(slug, 900), { ...student, member_weekly_work_hours: 25, student_paid_employment_hours_per_week: 25 }), tools))).toBe("fact_missing");
      expect(await read([{ args, result: asked }], "You'd get $0.")).toBe(HOURS_OF_WORK);
      // The time limit asks in the same words as after a job that was given up.
      expect(await compute(call(slug, month(slug, 1200), adult))).toMatchObject({ kind: "fact_missing", error: WEEKS_PAY });
      // Beside a green card whose holder came as a refugee the rules themselves leave the case open.
      expect(said(await compute(call(slug, month(slug, 1200), { ...adult, member_is_us_citizen: false, member_is_lawful_permanent_resident: true, member_is_refugee: true })))).toBe("snap_not_determined");
    }, 60_000);

    it.each([CA, CO, NY])("%s: a rule about the person that is looked up asks the same", async (slug) => {
      const asked = await lookup("snap_student_employment_exemption", call(slug, month(slug, 900), student));
      expect(asked).toMatchObject({ kind: "fact_missing", error: HOURS_OF_WORK });
      expect(asked.value).toBeUndefined();
      expect((await lookup("snap_student_employment_exemption", call(slug, month(slug, 900), { ...student, member_weekly_work_hours: 12 }))).value).toBe("not_holds");
    }, 60_000);
  });
});
