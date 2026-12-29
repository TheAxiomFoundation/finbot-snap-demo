import { convertArrayToReadableStream } from "ai/test";
import { describe, expect, it } from "vitest";

import { answers, engineAvailable, SNAP_TEST_PERIOD } from "../../scripts/snap-scenarios";
import { answerStream } from "./paused-answer";
import type { Facts } from "./request-builder";
import type { Given } from "./snap-given";
import { SNAP_QUESTION, STATE_QUESTION, type ChatTurn } from "./snap-household";
import { createTools } from "./tools";

const [CA, CO, NY] = ["us-ca-snap", "us-co-snap", "us-ny-snap"];
const [RENT, COSTS, MANAGING] = ["rental_property_gross_income", "rental_property_business_costs", "average_rental_property_management_hours_per_week"];
const EARNED = "snap_countable_earned_income";
const ASKED: ChatTurn[] = [{ role: "user", text: "SNAP? I have no savings and I'm not disabled." }, { role: "assistant", text: `${SNAP_QUESTION} ${STATE_QUESTION}` }, { role: "user", text: "No." }];
const MONTHS_EARNINGS = "How much does your household earn in a month in all: from jobs before taxes and payroll deductions, and from a business after its costs (0 if it makes a loss)?";
const WEEKS_PAY = "How much does this person earn in a week, before taxes and payroll deductions?";
const GAVE_UP = "member_voluntarily_quit_or_reduced_work_below_30_hours_without_good_cause";
const RENT_IS_EARNED =
  "In Colorado, rent counts as earnings if your household manages the property 20 hours a week or more. Axiom hasn't calculated SNAP with it yet. Your county can tell you the amount.";

describe.skipIf(!engineAvailable())("facts that count only together with another one, on the compiled rules", () => {
  type Result = { kind?: string; error?: string; value?: unknown; hint?: string; taken_as_given?: Given; outputs?: Array<{ name: string; value: unknown }> };
  const context = { toolCallId: "snap-needs-test", messages: [] };
  const call = (program: string, facts: Facts, ...people: Facts[]) => ({
    program, period: SNAP_TEST_PERIOD, facts: { ...answers(program).facts, household_size: people.length, ...facts }, members: people.map((own) => ({ facts: own })),
  });
  const compute = async (args: ReturnType<typeof call>, tools = createTools()) => (await tools.compute.execute!(args, context)) as Result;
  const lookup = async (output: string, args: ReturnType<typeof call>, tools = createTools()) => (await tools.lookup_value.execute!({ ...args, output }, context)) as Result;
  /** The benefit, or the kind of what stands in its place. */
  const said = (result: Result) => result.kind ?? result.outputs?.find(({ name }) => name === "snap_benefit")?.value;
  /** What the visitor reads after these results if the assistant adds only this. */
  const read = async (results: Array<{ args: object; result: object }>, text = "Here is the result.") => {
    const parts = [...results.map((one) => ({ type: "tool-result", toolName: "compute", ...one })), { type: "step-finish", finishReason: "tool-calls" }, { type: "text-delta", textDelta: text }, { type: "step-finish", finishReason: "stop" }, { type: "finish" }];
    const stream = answerStream([{ role: "user", text: "How much SNAP?" }])({ tools: {}, stopStream() {} } as never) as unknown as TransformStream<object, { type: string; textDelta?: string }>;
    let all = "";
    for await (const part of convertArrayToReadableStream<object>(parts).pipeThrough(stream) as unknown as AsyncIterable<{ type: string; textDelta?: string }>) if (part.type === "text-delta") all += part.textDelta;
    return all;
  };

  describe("rent in Colorado", () => {
    const owner: Facts = { member_age: 55, member_is_us_citizen: true };
    const rent = (gross: number, costs: number, hours: number, more: Facts = {}): Facts => ({ household_shelter_costs_incurred: 700, [RENT]: gross, [COSTS]: costs, [MANAGING]: hours, ...more });

    // By hand: $1,000 of earnings less 20% and $209, and $700 of rent: $242. As other income it's $152.
    it.each([
      ["$1,000 after costs", 1500, 500, {}, 1000, 242],
      ["and wages of $400", 1500, 500, { [EARNED]: 400 }, 1400, 98],
      ["that the earnings already hold", 1500, 500, { [EARNED]: 1000 }, 1000, 242],
      ["$800 without costs", 800, 0, {}, 800, 298],
    ] as Array<[string, number, number, Facts, number, number]>)("counts as earnings from 20 hours of managing on: %s", async (_case, gross, costs, wages, earned, amount) => {
      const tools = createTools(undefined, ASKED);
      const first = await compute(call(CO, rent(gross, costs, 20, wages), owner), tools);
      expect(first).toMatchObject({ kind: "member_cannot_get_snap", error: RENT_IS_EARNED, until_corrected: true });
      expect(first.hint).toContain(`$${gross - costs} a month`);
      // No later call of the answer leaves it out or manages less.
      for (const facts of [{ household_shelter_costs_incurred: 700 }, rent(gross, costs, 10)]) expect(said(await compute(call(CO, facts, owner), tools))).toBe("member_cannot_get_snap");
      expect(said(await compute(call(CO, { household_shelter_costs_incurred: 700, [EARNED]: earned, [MANAGING]: 20 }, owner), tools))).toBe(amount);
    });

    it("is complete for the visitor if nothing else is calculated, and gone after the second call", async () => {
      const [args, right] = [call(CO, rent(1500, 500, 22), owner), call(CO, { household_shelter_costs_incurred: 700, [EARNED]: 1000, [MANAGING]: 22 }, owner)];
      const tools = createTools(undefined, ASKED);
      const [first, second] = [await compute(args, tools), await compute(right, tools)];
      expect(await read([{ args, result: first }], "You'd get $298.")).toContain(RENT_IS_EARNED);
      const after = await read([{ args, result: first }, { args: right, result: second }], "You'd get $242.");
      expect(after).toContain("$242");
      expect(after).not.toContain(RENT_IS_EARNED);
    });

    it("changes nothing under 20 hours, without a gain, for a table's value or in another State", async () => {
      expect(said(await compute(call(CO, rent(1500, 500, 19), owner)))).toBe(152);
      expect(said(await compute(call(CO, rent(500, 500, 22), owner)))).toBe(298);
      expect(said(await compute(call(CO, { household_shelter_costs_incurred: 700, [MANAGING]: 22 }, owner)))).toBe(298);
      expect((await lookup("snap_maximum_allotment", call(CO, rent(1500, 500, 22), owner))).value).toBe(298);
      expect(await lookup("snap_benefit", call(CO, rent(1500, 500, 22), owner))).toMatchObject({ error: RENT_IS_EARNED });
      for (const slug of [CA, NY]) expect(typeof said(await compute(call(slug, {}, owner)))).toBe("number");
    });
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
        expect(asked.hint).toContain("a farm that makes a loss");
        // It stands until the visitor answers.
        expect(said(await compute(call(slug, { [earned(slug)]: 1204 }, ...people), tools))).toBe("fact_missing");
        expect(await read([{ args: call(slug, {}, ...people), result: asked }], "You'd get $298.")).toBe(MONTHS_EARNINGS);
        expect(await lookup("snap_benefit", call(slug, {}, ...people))).toMatchObject({ error: MONTHS_EARNINGS });
      }
      // Stated for the household, it's the same.
      expect(said(await compute(call(slug, pay, adult)))).toBe("fact_missing");
    });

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
    });

    it("asks where earnings of any size bring New York's higher income limit", async () => {
      // 7 U.S.C. 2014(c); $1,750 of other income is over 130% of the poverty line and under 150%.
      const other = { snap_total_monthly_unearned_income: 1750 };
      for (const pay of WEEKLY) expect(await compute(call(NY, other, { ...adult, [pay]: 40 })), pay).toMatchObject({ error: MONTHS_EARNINGS });
      expect(said(await compute(call(NY, { ...other, [earned(NY)]: 173 }, { ...adult, member_weekly_wages: 40 })))).toBe(24);
      expect(said(await compute(call(NY, other, adult)))).toBe(0);
    });

    it("counts 13 / 3 weeks a month", async () => {
      // One person's $298 falls from $262 a month on: 30% of what is left after 20% and $209 rounds up to $1. $60.50 a week is $260.15 at 4.3 weeks.
      for (const slug of [CA, CO, NY]) for (const [pay, wanted] of [[60, 298], [60.5, "fact_missing"]] as Array<[number, unknown]>) expect(said(await compute(call(slug, {}, { ...adult, student_self_employment_weekly_earnings: pay }))), `${slug} ${pay}`).toBe(wanted);
    });

    it("asks nothing where they'd change nothing", async () => {
      for (const slug of [CA, CO, NY]) {
        expect(said(await compute(call(slug, {}, { ...adult, member_weekly_wages: 40 })))).toBe(298);
        expect((await lookup("snap_maximum_allotment", call(slug, {}, { ...adult, member_weekly_wages: 280 }))).value).toBe(298);
      }
    });

    it("counts a student's own business", async () => {
      const student = { ...adult, enrolled_in_college_or_university_degree_program: true, enrolled_at_least_half_time: true, student_self_employment_hours_per_week: 25, student_self_employment_weekly_earnings: 300 };
      for (const slug of [CA, CO, NY]) expect(await compute(call(slug, {}, student))).toMatchObject({ error: MONTHS_EARNINGS });
    });
  });

  describe("somebody who gave up a job", () => {
    const quit: Facts = { member_age: 40, member_is_us_citizen: true, [GAVE_UP]: true };
    const month = (slug: string, pay: number): Facts => ({ [slug === CO ? EARNED : "snap_gross_monthly_earned_income"]: pay });
    const MONTHS = "snap_abawd_countable_months_in_three_year_period";

    it.each([CA, CO, NY])("is asked for a week's pay in %s from $935.25 a month on", async (slug) => {
      for (const pay of [1200, 935.25]) for (const own of [quit, { ...quit, member_weekly_wages: "" }, { ...quit, [MONTHS]: 5 }, { ...quit, member_weekly_work_hours: 25 }] as Facts[]) {
        const tools = createTools(undefined, ASKED);
        const args = call(slug, month(slug, pay), own);
        const asked = await compute(args, tools);
        expect(asked, `${pay} ${JSON.stringify(own)}`).toMatchObject({ kind: "fact_missing", error: WEEKS_PAY });
        expect(await lookup("snap_benefit", args)).toMatchObject({ error: WEEKS_PAY });
        expect(await read([{ args, result: asked }], "You'd get $0.")).toBe(WEEKS_PAY);
      }
      // Of the one person, among the household's facts.
      const { members: _members, ...alone } = call(slug, { ...month(slug, 1200), ...quit });
      expect(said(await compute({ ...alone, facts: { ...alone.facts, household_size: 1 } } as never))).toBe("fact_missing");
      // By hand: $1,200 less 20% and $209 is $751, and 30% of it is $225.30: $298 less $226.
      expect(said(await compute(call(slug, month(slug, 1200), { ...quit, member_weekly_wages: 277 })))).toBe(72);
      expect(said(await compute(call(slug, month(slug, 1200), { ...quit, member_weekly_wages: 200 })))).toBe(0);
    });

    it.each([CA, CO, NY])("gets the rules' answer in %s where a week's pay changes nothing", async (slug) => {
      for (const [pay, own, wanted] of [
        [935, quit, 0], [0, quit, 0], [1200, { ...quit, member_weekly_work_hours: 0 }, 0], [1200, { ...quit, member_weekly_work_hours: 30 }, 72], [1200, { ...quit, member_responsible_for_dependent_child_under_six_or_incapacitated_person: true }, 72],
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
    });
  });
});
