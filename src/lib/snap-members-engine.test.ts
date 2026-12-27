import { describe, expect, it } from "vitest";

import { answers, engineAvailable, numericOutput, SNAP_TEST_PERIOD } from "../../scripts/snap-scenarios";
import { getProgram } from "./catalog";
import { computeProgram, type Facts, type ShapedResult } from "./request-builder";
import { COUNTED_ELSEWHERE, IN_SHELTER, NOBODY_LEFT } from "./snap-members";
import { createTools, tools } from "./tools";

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

const call = (program: keyof typeof EARNED, members: Facts[], earned = 1000) => {
  const given = answers(program);
  return {
    program, period: SNAP_TEST_PERIOD,
    facts: { ...given.facts, household_size: members.length, [EARNED[program]]: earned },
    members: members.map((facts) => ({ facts })),
  };
};
const compute = async (...args: Parameters<typeof call>) =>
  (await tools.compute.execute!(call(...args), context)) as ShapedResult & { kind?: string };
/** The calculation without the tools' checks. */
const plain = (...args: Parameters<typeof call>) => {
  const { program, period, facts, members } = call(...args);
  return computeProgram({ program: getProgram(program)!, period, facts, members });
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

  it.each(slugs)("%s: a yes to somebody counting in another household too asks which case it is, and each answer has its result", async (slug) => {
    const TWICE = "household_contains_individual_participating_in_more_than_one_household_or_project_area";
    const [mother, father, girl] = [40, 42, 16].map((member_age) => ({ facts: { member_age } }));
    const ask = async (facts: Facts, ...members: Array<{ facts: Facts }>) => {
      const args = { program: slug, period: SNAP_TEST_PERIOD, facts: { ...answers(slug).facts, household_size: members.length, ...facts }, members };
      return [await tools.compute.execute!(args, context), await tools.lookup_value.execute!({ ...args, output: "snap_eligible" }, context)] as unknown as [ShapedResult & { kind?: string }, Record<string, unknown>];
    };
    for (const facts of [{ [TWICE]: true }, { [TWICE]: true, [IN_SHELTER]: false }, { [TWICE]: "not sure" }] as Facts[]) {
      for (const result of await ask(facts, mother, father, girl)) {
        expect(result).toMatchObject({ kind: "member_cannot_get_snap", error: COUNTED_ELSEWHERE });
        expect(result).not.toHaveProperty("outputs");
        expect(result).not.toHaveProperty("value");
      }
    }
    // Left out; moved with the case; in the shelter.
    for (const [facts, ages] of [[{ [TWICE]: false }, [40, 42]], [{ [TWICE]: false }, [40, 42, 16]], [{ [TWICE]: true, [IN_SHELTER]: true }, [40, 16]]] as const) {
      const [computed, looked] = await ask(facts, ...ages.map((member_age) => ({ facts: { member_age } })));
      const amount = numericOutput(await plain(slug, ages.map((member_age) => ({ member_age })), 0), "snap_benefit");
      expect(amount).toBeGreaterThan(0);
      expect(numericOutput(computed, "snap_benefit"), JSON.stringify(facts)).toBe(amount);
      expect(looked.value, JSON.stringify(facts)).toBe("holds");
    }
    // Everybody left out.
    const asked = createTools(undefined, [{ role: "user", text: "Food stamps? No savings, nobody is 60 or disabled, not in New York City." }, { role: "assistant", text: COUNTED_ELSEWHERE }, { role: "user", text: "All of us." }]);
    const unsized: Facts = Object.fromEntries(Object.entries(answers(slug).facts).filter(([name]) => name !== "household_size"));
    for (const [from, args] of [
      [tools, { facts: { ...unsized, [TWICE]: false }, members: [] }], [tools, { facts: { ...unsized, [TWICE]: false, household_size: 0 } }], [asked, { facts: unsized, members: [] }], [asked, { facts: unsized }],
    ] as const) {
      const call = { program: slug, period: SNAP_TEST_PERIOD, facts: args.facts, ...("members" in args && { members: [] }) };
      for (const result of [await from.compute.execute!(call, context), await from.lookup_value.execute!({ ...call, output: "snap_benefit" }, context)]) {
        expect(result, JSON.stringify(args)).toMatchObject({ kind: "member_cannot_get_snap", error: NOBODY_LEFT });
        expect(result).not.toHaveProperty("outputs");
        expect(result).not.toHaveProperty("value");
      }
    }
    // One person alone: as before, $0, and in Colorado no answer yet.
    const [alone, looked] = await ask({ [TWICE]: true }, mother);
    if (slug === "us-co-snap") expect([alone.kind, looked.kind]).toEqual(["snap_not_determined", "snap_not_determined"]);
    else expect([numericOutput(alone, "snap_benefit"), looked.value]).toEqual([0, "not_holds"]);
  }, 60_000);

  it.each(slugs)("%s: a person living alone gets the rules' own answer", async (slug) => {
    for (const facts of [{ member_age: 40, ...STATED["won't give a Social Security number"] }, { member_age: 40, ...STATED["a refugee without a green card"] }]) {
      const result = await compute(slug, [facts]);
      expect(numericOutput(result, "snap_benefit")).toBe(0);
      expect(numericOutput(await plain(slug, [facts]), "snap_benefit")).toBe(0);
    }
  }, 60_000);
});
