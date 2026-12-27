import { describe, expect, it } from "vitest";

import { answers, engineAvailable, SNAP_TEST_PERIOD } from "../../scripts/snap-scenarios";
import { getProgram } from "./catalog";
import type { Facts, MemberSpec } from "./request-builder";
import type { Given } from "./snap-given";
import { withWeeklyWages } from "./snap-wages";
import { createTools } from "./tools";

const EARNED: Record<string, string> = {
  "us-ca-snap": "snap_gross_monthly_earned_income",
  "us-ny-snap": "snap_gross_monthly_earned_income",
  "us-co-snap": "snap_countable_earned_income",
};
const STATES = Object.keys(EARNED);
const MONTHS = "snap_abawd_countable_months_in_three_year_period";
const EXEMPT = "snap_member_general_work_requirement_exempt";
const ONE: MemberSpec[] = [{ facts: { member_age: 40 } }];

describe("the weekly wages of somebody who lives alone", () => {
  const weekly = (program: string, facts: Facts, members?: MemberSpec[]) =>
    withWeeklyWages({ program: getProgram(program)!, facts, members }).facts?.member_weekly_wages;

  it("are the month's times 12 / 52, in whole dollars", () => {
    for (const program of STATES) {
      for (const [month, week] of [[1500, 346], [943, 218], [942.5, 218], [941.5, 217], [1, 0]]) {
        expect(weekly(program, { [EARNED[program]]: month }, ONE), `${program} ${month}`).toBe(week);
        expect(weekly(program, { [EARNED[program]]: month, household_size: 1 })).toBe(week);
      }
      // 30 hours at $16.90 are $507: $506.77 a week isn't enough.
      expect(weekly(program, { [EARNED[program]]: 2196, federal_or_state_minimum_wage: 16.9 }, ONE)).toBe(506);
    }
  });

  it("aren't set for others, without monthly wages, or beside a statement of the user's", () => {
    for (const program of STATES) {
      const wages = { [EARNED[program]]: 1500 };
      const cases: Array<[Facts, MemberSpec[]?]> = [
        [wages], [{ ...wages, household_size: 2 }], [{ ...wages, household_size: 2 }, ONE], [wages, [...ONE, ...ONE]],
        [{}, ONE], [{ [EARNED[program]]: 0 }, ONE], [{ snap_total_monthly_unearned_income: 1500, other_gain_or_benefit_payments: 1500 }, ONE],
        [{ ...wages, student_self_employment_weekly_earnings: 300 }, ONE], [wages, [{ facts: { student_self_employment_hours_per_week: 20 } }]],
        [wages, [{ facts: { member_voluntarily_quit_or_reduced_work_below_30_hours_without_good_cause: true } }]],
      ];
      for (const [facts, members] of cases) expect(weekly(program, facts, members), JSON.stringify([program, facts, members])).toBeUndefined();
      expect(weekly(program, { ...wages, member_weekly_wages: 100 }, ONE)).toBe(100);
      expect(weekly(program, { ...wages, member_weekly_wages: 0 }, ONE)).toBe(0);
      expect(weekly(program, wages, [{ facts: { member_weekly_wages: 0 } }])).toBeUndefined();
    }
    for (const program of ["us-ma-snap", "us-ny-tanf"]) expect(weekly(program, { snap_gross_monthly_earned_income: 1500 }, ONE), program).toBeUndefined();
  });
});

describe.skipIf(!engineAvailable())("SNAP's work rules for somebody who lives alone and earns", () => {
  const tools = createTools();
  const context = { toolCallId: "snap-wages-test", messages: [] };
  const call = (program: string, month: number, facts: Facts = {}, person: Facts = {}) => ({
    program, period: SNAP_TEST_PERIOD,
    facts: { ...answers(program).facts, household_size: 1, household_shelter_costs_incurred: 800, [EARNED[program]]: month, ...facts },
    members: [{ facts: { member_age: 40, [MONTHS]: 5, ...person } }],
  });
  type Result = { outputs: Array<{ name: string; value: unknown }>; taken_as_given: Given };
  const benefit = async (...args: Parameters<typeof call>) => {
    const result = (await tools.compute.execute!(call(...args), context)) as Result;
    return { amount: result.outputs.find((output) => output.name === "snap_benefit")?.value, line: result.taken_as_given.facts };
  };
  const exempt = async (...args: Parameters<typeof call>) =>
    ((await tools.lookup_value.execute!({ ...call(...args), output: EXEMPT }, context)) as { value: unknown }).value;

  it("count the month's wages like the weekly ones", async () => {
    for (const program of STATES) {
      const { amount, line } = await benefit(program, 1500);
      expect(amount, program).toBeGreaterThan(0);
      expect(line).toContain("5 months already used without meeting the work rule");
      expect(line).toContain("$346 a week in wages for the work rules");
      expect(await benefit(program, 1500, {}, { member_weekly_wages: 346 })).toEqual({ amount, line });
      expect((await benefit(program, 1500, {}, { [MONTHS]: 0 })).amount).toBe(amount);
      // Sent as 0, as for earnings from self-employment.
      expect((await benefit(program, 1500, {}, { member_weekly_wages: 0 })).amount).toBe(0);
    }
  }, 60_000);

  it("begin at $942.50 a month: 30 hours a week at $7.25", async () => {
    for (const program of STATES) {
      expect(await exempt(program, 942.5), program).toBe("holds");
      expect(await exempt(program, 941.5), program).toBe("not_holds");
      expect((await benefit(program, 942.5)).amount).toBeGreaterThan(0);
      expect((await benefit(program, 941.5)).amount).toBe(0);
    }
  }, 60_000);
});
