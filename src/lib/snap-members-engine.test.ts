import { describe, expect, it } from "vitest";

import { answers, engineAvailable, numericOutput, SNAP_TEST_PERIOD } from "../../scripts/snap-scenarios";
import { getProgram } from "./catalog";
import { computeProgram, type Facts, type ShapedResult } from "./request-builder";
import { tools } from "./tools";

// The pinned rules, with exactly the fact a visitor would state on a member
// and nothing else: the defaults beside it must not cancel it.
const STATED: Record<string, Facts> = {
  "a refugee without a green card": { member_is_refugee: true, member_is_us_citizen: false },
  "not a citizen": { member_is_us_citizen: false },
  "won't give a Social Security number": { member_refused_or_failed_to_provide_or_apply_for_ssn: true },
  "in college": { enrolled_in_college_or_university_degree_program: true },
  "in a trade school": { enrolled_in_business_technical_trade_or_vocational_school_requiring_high_school_diploma: true },
  "used up three months without work": { snap_abawd_countable_months_in_three_year_period: 3 },
  "quit a job without a good reason": { member_voluntarily_quit_or_reduced_work_below_30_hours_without_good_cause: true },
};
const EARNED = { "us-ca-snap": "snap_gross_monthly_earned_income", "us-co-snap": "snap_countable_earned_income", "us-ny-snap": "snap_gross_monthly_earned_income" } as const;
const slugs = Object.keys(EARNED) as Array<keyof typeof EARNED>;
const context = { toolCallId: "snap-members-engine-test", messages: [] };

const call = (program: keyof typeof EARNED, members: Facts[]) => {
  const given = answers(program);
  return {
    program, period: SNAP_TEST_PERIOD, household_state: given.household_state,
    facts: { ...given.facts, household_size: members.length, [EARNED[program]]: 1000 },
    members: members.map((facts) => ({ facts })),
  };
};
const compute = async (...args: Parameters<typeof call>) =>
  (await tools.compute.execute!(call(...args), context)) as ShapedResult & { kind?: string };
/** The calculation without the tools' checks. */
const plain = (...args: Parameters<typeof call>) => {
  const { program, period, facts, members } = call(...args);
  return computeProgram({ program: getProgram(program)!, period, facts: { ...facts, household_lives_in_application_state: true }, members });
};

describe.skipIf(!engineAvailable())("a member who can't get SNAP, on the real engine", () => {
  it.each(slugs)("%s: no answer for a family with one, whichever rule it is", async (slug) => {
    for (const [who, facts] of Object.entries(STATED)) {
      const result = await compute(slug, [{ member_age: 40 }, facts, { member_age: 8 }]);
      expect(result.kind, who).toBe("member_cannot_get_snap");
      expect(result, who).not.toHaveProperty("outputs");
    }
  }, 120_000);

  it.each(slugs)("%s: the same amount as before for a family in which everybody can", async (slug) => {
    for (const members of [
      [{ member_age: 40 }, { member_age: 8 }, { member_age: 5 }],
      [{}, {}],
      [{ member_age: 40 }, { member_age: 20, enrolled_in_college_or_university_degree_program: true, enrolled_at_least_half_time: false }],
      [{ member_age: 40 }, { member_age: 16, member_is_full_time_student: true }],
    ] as Facts[][]) {
      const before = numericOutput(await plain(slug, members), "snap_benefit");
      expect(before).toBeGreaterThan(0);
      expect(numericOutput(await compute(slug, members), "snap_benefit"), JSON.stringify(members)).toBe(before);
    }
  }, 120_000);

  it.each(slugs)("%s: a person living alone gets the rules' own answer", async (slug) => {
    for (const facts of [{ member_age: 40, ...STATED["won't give a Social Security number"] }, { member_age: 40, ...STATED["a refugee without a green card"] }]) {
      const result = await compute(slug, [facts]);
      expect(numericOutput(result, "snap_benefit")).toBe(0);
      expect(numericOutput(await plain(slug, [facts]), "snap_benefit")).toBe(0);
    }
  }, 60_000);
});
